import { createServer, type IncomingMessage } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { sendMessage } from './chat.js';
import { ModelUnavailableError, parseSessionId, type AgentModel, type ChatStore } from './domain.js';
import { createGeminiModel } from './gemini.js';
import { createSqliteStore } from './store/sqlite.js';

type AppOptions = { store: ChatStore; model: AgentModel };

const ERRORS = {
  INVALID_ORIGIN: { status: 403, message: '이 페이지에서 질문을 보내 주세요.' },
  INVALID_CONTENT_TYPE: { status: 415, message: 'JSON 요청만 받을 수 있습니다.' },
  BODY_TOO_LARGE: { status: 413, message: '질문이 너무 깁니다.' },
  INVALID_JSON: { status: 400, message: '올바른 JSON이 필요합니다.' },
  INVALID_MESSAGE: { status: 400, message: '질문을 입력해 주세요.' },
  SESSION_NOT_FOUND: { status: 404, message: '대화를 찾을 수 없습니다.' },
  NOT_FOUND: { status: 404, message: '찾을 수 없습니다.' },
  MODEL_UNAVAILABLE: { status: 502, message: '모델 응답을 받지 못했어요. 키와 모델 설정을 확인하거나 잠시 후 다시 시도해 주세요.' },
  INTERNAL_ERROR: { status: 500, message: '일시적인 오류가 발생했습니다.' },
} as const;
type ErrorCode = keyof typeof ERRORS;

const MAX_BODY_BYTES = 8192;
const clientRoot = new URL('../client/', import.meta.url);
const sessionRoute = /^\/api\/sessions\/([^/?#]+)$/;
const messagesRoute = /^\/api\/sessions\/([^/?#]+)\/messages$/;
const assetRoute = /^\/assets\/[\w.-]+\.(js|css|svg)$/;
const ASSET_TYPES = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' } as const;

async function readJson(req: IncomingMessage): Promise<{ body: unknown } | { error: ErrorCode }> {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return { error: 'INVALID_ORIGIN' };
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return { error: 'INVALID_CONTENT_TYPE' };
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) return { error: 'BODY_TOO_LARGE' };
    chunks.push(chunk);
  }
  try { return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
  catch { return { error: 'INVALID_JSON' }; }
}

function messageOf(body: unknown): string | null {
  const message = typeof body === 'object' && body !== null && 'message' in body ? body.message : null;
  return typeof message === 'string' && message.trim() ? message.trim() : null;
}

export function modelFromEnv(env: NodeJS.ProcessEnv = process.env): AgentModel {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GEMINI_KEY_REQUIRED');
  return createGeminiModel({ apiKey, model: env.GEMINI_MODEL?.trim() || undefined });
}

export function createApp({ store, model }: AppOptions) {
  return createServer(async (req, res) => {
    const json = (status: number, payload: unknown) => res
      .writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      .end(JSON.stringify(payload));
    const fail = (code: ErrorCode) => json(ERRORS[code].status, { error: { code, message: ERRORS[code].message } });
    try {
      const url = req.url ?? '';
      if (req.method === 'GET' && url === '/api/config') return json(200, { model: model.name });
      if (req.method === 'GET' && url === '/api/sessions') return json(200, { sessions: store.listSessions() });
      if (req.method === 'POST' && url === '/api/sessions') {
        const request = await readJson(req);
        if ('error' in request) return fail(request.error);
        return json(201, { session: { ...store.createSession(), messages: [], turns: [] } });
      }
      const sessionUrl = sessionRoute.exec(url);
      if (req.method === 'GET' && sessionUrl) {
        const id = parseSessionId(sessionUrl[1]);
        const session = id && store.getSession(id);
        return session ? json(200, { session }) : fail('SESSION_NOT_FOUND');
      }
      const messagesUrl = messagesRoute.exec(url);
      if (req.method === 'POST' && messagesUrl) {
        const id = parseSessionId(messagesUrl[1]);
        if (!id) return fail('SESSION_NOT_FOUND');
        const request = await readJson(req);
        if ('error' in request) return fail(request.error);
        const message = messageOf(request.body);
        if (!message) return fail('INVALID_MESSAGE');
        const session = await sendMessage({ store, model }, id, message);
        return session ? json(200, { session }) : fail('SESSION_NOT_FOUND');
      }
      if (req.method === 'GET' && (url === '/' || assetRoute.test(url))) {
        const file = url === '/' ? 'index.html' : url.slice(1);
        const type = url === '/' ? 'text/html' : ASSET_TYPES[assetRoute.exec(url)![1] as keyof typeof ASSET_TYPES];
        const bytes = await readFile(new URL(file, clientRoot)).catch(() => null);
        if (!bytes) return fail('NOT_FOUND');
        return res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'x-content-type-options': 'nosniff' }).end(bytes);
      }
      return fail('NOT_FOUND');
    } catch (err) {
      if (err instanceof ModelUnavailableError) {
        console.error(`모델 호출 실패 (${model.name}): ${err.detail}`);
        return fail('MODEL_UNAVAILABLE');
      }
      console.error('요청 처리 실패:', err);
      return fail('INTERNAL_ERROR');
    }
  });
}

function exitWith(message: string): never {
  console.error(message);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  let model: AgentModel;
  try {
    model = modelFromEnv();
  } catch (err) {
    exitWith(err instanceof Error && err.message === 'GEMINI_KEY_REQUIRED'
      ? 'GEMINI_API_KEY가 없습니다. cp .env.example .env 로 복사하고, .env의 GEMINI_API_KEY= 뒤에 키를 붙인 뒤 다시 실행해 주세요.'
      : 'GEMINI_MODEL 값이 올바르지 않습니다. 예: gemini-3.5-flash-lite');
  }
  let store: ChatStore;
  try {
    store = createSqliteStore(process.env.SQLITE_PATH?.trim() || 'data/chat.sqlite');
  } catch {
    exitWith('대화 저장소를 열지 못했습니다. SQLITE_PATH 경로와 쓰기 권한을 확인해 주세요.');
  }
  const server = createApp({ store, model });
  server.once('error', (err: NodeJS.ErrnoException) => {
    exitWith(err.code === 'EADDRINUSE' ? `${port}번 포트를 이미 쓰고 있습니다. 다른 서버를 끄거나 PORT를 바꿔 주세요.` : `서버를 켜지 못했습니다: ${err.message}`);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`${model.name}로 실행합니다: http://localhost:${port}`);
  });
  const shutdown = () => {
    server.close();
    store.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
