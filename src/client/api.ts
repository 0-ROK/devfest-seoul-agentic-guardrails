import type { SessionSummary, SessionWithMessages } from '../domain.js';

export type Config = { model: string };
type ApiError = { error: { code: string; message: string } };

export class RequestError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (init?.signal?.aborted) throw err;
    throw new RequestError('서버에 연결하지 못했어요. 서버가 켜져 있는지 확인해 주세요.');
  }
  const payload: unknown = await res.json().catch(() => null);
  if (res.ok && payload) return payload as T;
  const message = (payload as ApiError | null)?.error?.message;
  throw new RequestError(typeof message === 'string' ? message : '일시적인 오류가 발생했습니다.', res.status);
}

const JSON_POST = { method: 'POST', headers: { 'content-type': 'application/json' } } as const;

export const api = {
  config: (signal?: AbortSignal) => call<Config>('/api/config', { signal }),
  sessions: (signal?: AbortSignal) => call<{ sessions: SessionSummary[] }>('/api/sessions', { signal }).then((r) => r.sessions),
  // 없는 대화(404)는 null로 돌려주고, 다른 오류는 그대로 던집니다.
  session: (id: string, signal?: AbortSignal) => call<{ session: SessionWithMessages }>('/api/sessions/' + id, { signal }).then(
    (r) => r.session,
    (err) => {
      if (err instanceof RequestError && err.status === 404) return null;
      throw err;
    },
  ),
  create: (signal?: AbortSignal) => call<{ session: SessionWithMessages }>('/api/sessions', { ...JSON_POST, body: '{}', signal }).then((r) => r.session),
  send: (id: string, message: string) => call<{ session: SessionWithMessages }>(`/api/sessions/${id}/messages`, { ...JSON_POST, body: JSON.stringify({ message }) }).then((r) => r.session),
};
