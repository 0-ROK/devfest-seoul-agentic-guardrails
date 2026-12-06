import { ModelUnavailableError, type AgentModel, type Content } from './domain.js';
import { SYSTEM_INSTRUCTION } from './prompt.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

type GeminiOptions = { apiKey: string; model?: string; timeoutMs?: number; fetchImpl?: typeof fetch };
type GeminiResponse = {
  candidates?: Array<{ finishReason?: string; content?: { role?: unknown; parts?: unknown } }>;
  usageMetadata?: { promptTokenCount?: unknown; candidatesTokenCount?: unknown };
};

const ANSWER_ENDS = new Set(['STOP', 'MAX_TOKENS']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const tokens = (value: unknown) => (typeof value === 'number' ? value : null);

function toContent(raw: { role?: unknown; parts?: unknown } | undefined): Content | null {
  if (!raw || raw.role !== 'model' || !Array.isArray(raw.parts) || !raw.parts.every(isRecord)) return null;
  return raw as Content;
}

export function createGeminiModel({ apiKey, model: requested = DEFAULT_GEMINI_MODEL, timeoutMs = 20_000, fetchImpl = fetch }: GeminiOptions): AgentModel {
  const model = requested.replace(/^models\//, '');
  if (!/^[a-z0-9][a-z0-9.-]{0,80}$/.test(model)) throw new Error('GEMINI_INVALID_MODEL');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  return {
    name: model,
    async generate(contents, tools) {
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
            contents,
            tools: [{ functionDeclarations: tools }],
            generationConfig: { maxOutputTokens: 1024 },
          }),
        });
      } catch (err) {
        throw new ModelUnavailableError(err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network');
      }
      if (!res.ok) throw new ModelUnavailableError(`HTTP ${res.status}`);
      const body = (await res.json().catch(() => ({}))) as GeminiResponse;
      const candidate = body.candidates?.[0];
      const finishReason = candidate?.finishReason ?? 'none';
      if (!ANSWER_ENDS.has(finishReason)) throw new ModelUnavailableError(`finishReason ${finishReason}`);
      // 받은 content를 다시 만들지 않고 그대로 돌려줍니다. Gemini 3는 thoughtSignature가 빠지면 다음 요청을 거절합니다.
      const content = toContent(candidate?.content) ?? { role: 'model', parts: [] };
      const calls = content.parts.flatMap(({ functionCall: call }) =>
        isRecord(call) && typeof call.name === 'string'
          ? [{ id: typeof call.id === 'string' ? call.id : null, name: call.name, args: call.args ?? {} }]
          : []);
      const text = content.parts
        .filter((part) => part.thought !== true && typeof part.text === 'string')
        .map((part) => part.text)
        .join('')
        .trim();
      if (calls.length === 0 && !text) throw new ModelUnavailableError('empty answer');
      return {
        content,
        calls,
        text,
        tokensIn: tokens(body.usageMetadata?.promptTokenCount),
        tokensOut: tokens(body.usageMetadata?.candidatesTokenCount),
      };
    },
  };
}
