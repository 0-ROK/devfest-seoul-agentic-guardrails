import type { ChatModel, ChatStore, SessionId, SessionWithMessages } from './domain.js';

const now = () => new Date().toISOString();

// 한 턴: 질문 저장 → 모델 1회 → 답 저장
export async function sendMessage(
  { store, model }: { store: ChatStore; model: ChatModel },
  id: SessionId,
  text: string,
): Promise<SessionWithMessages | null> {
  const before = store.getSession(id);
  if (!before) return null;
  store.addMessage(id, { role: 'user', text, createdAt: now() });

  const answer = await model.reply([{ role: 'user', text }]);

  store.addMessage(id, { role: 'model', text: answer, createdAt: now() });
  return store.getSession(id);
}
