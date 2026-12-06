import {
  ModelUnavailableError, titleFrom,
  type AgentModel, type ChatStore, type Content, type ModelReply, type SessionId, type SessionWithMessages, type Step, type Stop,
} from './domain.js';
import { ALWAYS_LOADED, ToolError, argsToLog, declarationsFor, runTool, type Outcome } from './tools.js';

export const MAX_MODEL_CALLS = 5;
export const LIMIT_TEXT = `모델을 ${MAX_MODEL_CALLS}번 불러도 답을 정하지 못해 여기서 멈췄어요. 질문을 조금 더 구체적으로 다시 해 주세요.`;
export const TOOL_ERROR_TEXT = '필요한 정보를 가져오지 못해 답을 드릴 수 없어요. 잠시 후 다시 물어봐 주세요.';

const now = () => new Date().toISOString();
const since = (start: number) => Math.round(performance.now() - start);

// 한 턴: 질문 저장 → 모델 호출(최대 5번)과 도구 실행 반복 → 답 저장 → 실행 기록 저장
// 모델은 처음에 search_tools와 ask_user만 보고, search_tools로 찾은 도구는 다음 모델 호출부터 봅니다.
export async function sendMessage(
  { store, model }: { store: ChatStore; model: AgentModel },
  id: SessionId,
  text: string,
): Promise<SessionWithMessages | null> {
  const before = store.getSession(id);
  if (!before) return null;
  const startedAt = now();
  const turnStart = performance.now();
  store.addMessage(id, { role: 'user', text, createdAt: startedAt });
  if (before.messages.length === 0) store.setTitle(id, titleFrom(text));

  const contents: Content[] = before.messages.map((message) => ({ role: message.role, parts: [{ text: message.text }] }));
  contents.push({ role: 'user', parts: [{ text }] });
  const steps: Step[] = [];
  const loaded = new Set(ALWAYS_LOADED);
  const finish = (stop: Stop, answer: string | null) => {
    if (answer !== null) store.addMessage(id, { role: 'model', text: answer, createdAt: now() });
    store.addTurn(id, { startedAt, ms: since(turnStart), stop, steps });
    return store.getSession(id);
  };

  for (let call = 1; ; call++) {
    const callStart = performance.now();
    let reply: ModelReply;
    try {
      reply = await model.generate(contents, declarationsFor(loaded));
    } catch (err) {
      const error = err instanceof ModelUnavailableError ? err.detail : 'internal error';
      steps.push({ kind: 'model', name: null, ms: since(callStart), ok: false, tokensIn: null, tokensOut: null, error });
      finish('error', null);
      throw err;
    }
    const requested = reply.calls.map(({ name }) => name).join(',');
    steps.push({ kind: 'model', name: requested || null, ms: since(callStart), ok: true, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, error: null });
    if (reply.calls.length === 0) return finish('answer', reply.text);
    if (call === MAX_MODEL_CALLS) return finish('limit', LIMIT_TEXT);

    contents.push(reply.content);
    const responses: Content['parts'] = [];
    const found: string[] = [];
    for (const { id, name, args } of reply.calls) {
      const toolStart = performance.now();
      const logged = argsToLog(name, args);
      let outcome: Outcome;
      try {
        if (!loaded.has(name)) throw new ToolError('찾지 않은 도구입니다');
        outcome = runTool(name, args);
      } catch (err) {
        const error = err instanceof ToolError ? err.message : 'internal error';
        steps.push({ kind: 'tool', name, args: logged, ms: since(toolStart), ok: false, count: null, error });
        return finish('error', TOOL_ERROR_TEXT);
      }
      const count = outcome.kind === 'stop' ? outcome.options.length : outcome.kind === 'found' ? outcome.names.length : outcome.count;
      steps.push({ kind: 'tool', name, args: logged, ms: since(toolStart), ok: true, count, error: null });
      if (outcome.kind === 'stop') return finish('ask_user', outcome.question);
      if (outcome.kind === 'found') found.push(...outcome.names);
      // Gemini가 functionCall에 id를 붙였으면 같은 id로 답합니다.
      responses.push({ functionResponse: { ...(id === null ? {} : { id }), name, response: outcome.response } });
    }
    contents.push({ role: 'user', parts: responses });
    found.forEach((name) => loaded.add(name));
  }
}
