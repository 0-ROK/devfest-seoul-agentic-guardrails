import { titleFrom, type ChatModel, type ChatStore, type SessionId, type SessionWithMessages } from './domain.js';

const now = () => new Date().toISOString();

// 한 턴: 질문 저장 → 이력 읽기 → 모델 1회 → 답 저장
export async function sendMessage(
  { store, model }: { store: ChatStore; model: ChatModel },
  id: SessionId,
  text: string,
): Promise<SessionWithMessages | null> {
  const before = store.getSession(id);
  if (!before) return null;
  store.addMessage(id, { role: 'user', text, createdAt: now() });
  if (before.messages.length === 0) store.setTitle(id, titleFrom(text));

  const history = store.getSession(id)!.messages;
  const answer = await model.reply(history);

  store.addMessage(id, { role: 'model', text: answer, createdAt: now() });
  return store.getSession(id);
}
