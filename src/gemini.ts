import { ModelUnavailableError, type ChatModel } from './domain.js';
import { SYSTEM_INSTRUCTION } from './prompt.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

type GeminiOptions = { apiKey: string; model?: string; timeoutMs?: number; fetchImpl?: typeof fetch };
type Part = { text?: unknown; thought?: boolean };
type GeminiResponse = { candidates?: Array<{ finishReason?: string; content?: { parts?: Part[] } }> };

const ANSWER_ENDS = new Set(['STOP', 'MAX_TOKENS']);

export function createGeminiModel({ apiKey, model: requested = DEFAULT_GEMINI_MODEL, timeoutMs = 20_000, fetchImpl = fetch }: GeminiOptions): ChatModel {
  const model = requested.replace(/^models\//, '');
  if (!/^[a-z0-9][a-z0-9.-]{0,80}$/.test(model)) throw new Error('GEMINI_INVALID_MODEL');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  return {
    name: model,
    async reply(history) {
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
            contents: history.map(({ role, text }) => ({ role, parts: [{ text }] })),
            generationConfig: { maxOutputTokens: 1024 },
          }),
        });
      } catch (err) {
        throw new ModelUnavailableError(err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network');
      }
      if (!res.ok) throw new ModelUnavailableError(`HTTP ${res.status}`);
      const candidate = ((await res.json().catch(() => ({}))) as GeminiResponse).candidates?.[0];
      const finishReason = candidate?.finishReason ?? 'none';
      if (!ANSWER_ENDS.has(finishReason)) throw new ModelUnavailableError(`finishReason ${finishReason}`);
      const answer = (candidate?.content?.parts ?? [])
        .filter((part) => !part.thought && typeof part.text === 'string')
        .map((part) => part.text)
        .join('')
        .trim();
      if (!answer) throw new ModelUnavailableError('empty answer');
      return answer;
    },
  };
}
