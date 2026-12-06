import {
  ModelUnavailableError, titleFrom,
  type AgentModel, type ChatStore, type Content, type ModelReply, type SessionId, type SessionWithMessages, type Step, type Stop,
} from './domain.js';

const now = () => new Date().toISOString();
const since = (start: number) => Math.round(performance.now() - start);

// 한 턴: 질문 저장 → 모델 호출 1회 → 답 저장 → 실행 기록 저장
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
  const finish = (stop: Stop, answer: string | null) => {
    if (answer !== null) store.addMessage(id, { role: 'model', text: answer, createdAt: now() });
    store.addTurn(id, { startedAt, ms: since(turnStart), stop, steps });
    return store.getSession(id);
  };

  const callStart = performance.now();
  let reply: ModelReply;
  try {
    // 아직 도구가 없어 선언을 빈 목록으로 보냅니다.
    reply = await model.generate(contents, []);
  } catch (err) {
    const error = err instanceof ModelUnavailableError ? err.detail : 'internal error';
    steps.push({ kind: 'model', name: null, ms: since(callStart), ok: false, tokensIn: null, tokensOut: null, error });
    finish('error', null);
    throw err;
  }
  steps.push({ kind: 'model', name: null, ms: since(callStart), ok: true, tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, error: null });
  return finish('answer', reply.text);
}
