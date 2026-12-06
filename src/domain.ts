import { randomUUID } from 'node:crypto';

export type Role = 'user' | 'model';
export type SessionId = string & { readonly __brand: 'SessionId' };
export type Message = { role: Role; text: string; createdAt: string };
export type Session = { id: SessionId; title: string; createdAt: string; updatedAt: string };
export type SessionWithMessages = Session & { messages: Message[] };
export type SessionSummary = Session & { messageCount: number };

export type ChatModel = {
  name: string;
  reply(history: ReadonlyArray<Pick<Message, 'role' | 'text'>>): Promise<string>;
};

// 모델을 부르지 못했을 때 던집니다. detail은 서버 로그에만 남기고 화면에는 보내지 않습니다.
export class ModelUnavailableError extends Error {
  constructor(readonly detail: string) {
    super('MODEL_UNAVAILABLE');
  }
}

export interface ChatStore {
  createSession(): Session;
  listSessions(limit?: number): SessionSummary[];
  getSession(id: SessionId): SessionWithMessages | null;
  addMessage(id: SessionId, message: Message): void;
  setTitle(id: SessionId, title: string): void;
  close(): void;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TITLE_LIMIT = 30;
export const NEW_TITLE = '새 대화';

export function parseSessionId(raw: string): SessionId | null {
  return UUID_V4.test(raw) ? raw as SessionId : null;
}

export function newSessionId(): SessionId {
  return randomUUID() as SessionId;
}

export function titleFrom(text: string): string {
  const chars = Array.from(text.trim().replace(/\s+/g, ' '));
  return chars.length > TITLE_LIMIT ? chars.slice(0, TITLE_LIMIT).join('').trimEnd() + '…' : chars.join('');
}
