import { randomUUID } from 'node:crypto';

export type Role = 'user' | 'model';
export type SessionId = string & { readonly __brand: 'SessionId' };
export type Message = { role: Role; text: string; createdAt: string };
export type Session = { id: SessionId; title: string; createdAt: string; updatedAt: string };
export type SessionSummary = Session & { messageCount: number };

export const STOPS = ['answer', 'ask_user', 'limit', 'error'] as const;
export type Stop = (typeof STOPS)[number];

// 한 턴 안의 호출 하나. 저장소가 steps 테이블의 한 줄로 펼칩니다.
// model: name은 요청한 도구 이름을 ','로 이은 값이고, 글로 답했으면 null입니다.
// tool: count는 찾은 곳 수, 프로그램 수, ask_user 선택지 수입니다. 실패하면 null입니다.
export type Step =
  | { kind: 'model'; name: string | null; ms: number; ok: boolean; tokensIn: number | null; tokensOut: number | null; error: string | null }
  | { kind: 'tool'; name: string; args: unknown; ms: number; ok: boolean; count: number | null; error: string | null };

export type Turn = { id: number; startedAt: string; ms: number; stop: Stop; steps: Step[] };
export type SessionWithMessages = Session & { messages: Message[]; turns: Turn[] };

// Gemini의 content. thoughtSignature를 포함한 모든 파트를 그대로 돌려보내려고 안을 해석하지 않습니다.
export type Content = { role: Role; parts: Array<Record<string, unknown>> };
export type ToolDeclaration = { name: string; description: string; parameters?: Record<string, unknown> };
export type ModelReply = {
  content: Content;
  calls: Array<{ id: string | null; name: string; args: unknown }>;
  text: string;
  tokensIn: number | null;
  tokensOut: number | null;
};
export type AgentModel = { name: string; generate(contents: Content[], tools: ToolDeclaration[]): Promise<ModelReply> };

// 모델을 부르지 못했을 때 던집니다. detail은 HTTP 503, timeout 같은 짧은 원인이고 실행 기록과 서버 로그에 남습니다.
// 오류 응답 본문과 키는 담지 않습니다.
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
  addTurn(id: SessionId, turn: Omit<Turn, 'id'>): void;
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
