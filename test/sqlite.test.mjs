import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { sendMessage } from '../dist/server/chat.js';
import { createGeminiModel } from '../dist/server/gemini.js';
import { createSqliteStore } from '../dist/server/store/sqlite.js';

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);

// phase-1 브랜치의 스키마 v1 그대로입니다.
const STEP_1_SCHEMA = `
  CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'model')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX messages_by_session ON messages(session_id, id);
  CREATE INDEX sessions_by_updated_at ON sessions(updated_at);
  PRAGMA user_version = 1;
`;

async function withDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-v2-'));
  try { return await run(join(dir, 'chat.sqlite')); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

const TURN = {
  startedAt: '2026-12-06T08:00:00.000Z',
  ms: 2140,
  stop: 'answer',
  steps: [
    { kind: 'model', name: 'search_places', ms: 820, ok: true, tokensIn: 1204, tokensOut: 36, error: null },
    { kind: 'tool', name: 'search_places', args: { day: 'sun', after: '17:00', category: '한식' }, ms: 12, ok: true, count: 3, error: null },
    { kind: 'model', name: null, ms: 1310, ok: true, tokensIn: 1520, tokensOut: 188, error: null },
  ],
};

test('스키마 v2는 turns와 steps를 더하고 user_version은 2다', () => withDir((path) => {
  createSqliteStore(path).close();
  const db = new DatabaseSync(path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  assert.deepEqual(tables.map((row) => row.name), ['messages', 'sessions', 'steps', 'turns']);
  assert.deepEqual(columns(db, 'sessions'), ['id', 'title', 'created_at', 'updated_at']);
  assert.deepEqual(columns(db, 'messages'), ['id', 'session_id', 'role', 'text', 'created_at']);
  assert.deepEqual(columns(db, 'turns'), ['id', 'session_id', 'started_at', 'ms', 'stop']);
  assert.deepEqual(columns(db, 'steps'), ['turn_id', 'i', 'kind', 'name', 'args', 'ms', 'ok', 'count', 'tokens_in', 'tokens_out', 'error']);
  db.close();
}));

test('v1 데이터베이스를 열면 그 자리에서 v2로 올리고 대화는 그대로 둔다', () => withDir((path) => {
  const v1 = new DatabaseSync(path);
  v1.exec(STEP_1_SCHEMA);
  const id = '11111111-1111-4111-8111-111111111111';
  v1.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(id, '이 행사 언제 끝나?', '2026-12-06T06:00:00.000Z', '2026-12-06T06:00:01.000Z');
  v1.prepare('INSERT INTO messages (session_id, role, text, created_at) VALUES (?, ?, ?, ?)').run(id, 'user', '이 행사 언제 끝나?', '2026-12-06T06:00:00.000Z');
  v1.prepare('INSERT INTO messages (session_id, role, text, created_at) VALUES (?, ?, ?, ?)').run(id, 'model', '모릅니다.', '2026-12-06T06:00:01.000Z');
  v1.close();

  const store = createSqliteStore(path);
  const session = store.getSession(id);
  assert.equal(session.title, '이 행사 언제 끝나?');
  assert.deepEqual(session.messages.map(({ role, text }) => [role, text]), [['user', '이 행사 언제 끝나?'], ['model', '모릅니다.']]);
  assert.deepEqual(session.turns, []);
  store.addTurn(id, TURN);
  store.close();

  const db = new DatabaseSync(path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  db.close();
}));

test('턴과 호출을 저장하고 다시 열면 순서대로 돌려준다', () => withDir((path) => {
  const first = createSqliteStore(path);
  const session = first.createSession();
  first.addTurn(session.id, TURN);
  first.addTurn(session.id, { startedAt: '2026-12-06T08:01:00.000Z', ms: 900, stop: 'error', steps: [
    { kind: 'model', name: null, ms: 900, ok: false, tokensIn: null, tokensOut: null, error: 'HTTP 503' },
  ] });
  first.close();

  const second = createSqliteStore(path);
  const { turns } = second.getSession(session.id);
  assert.deepEqual(turns.map(({ id, ...turn }) => turn), [TURN, {
    startedAt: '2026-12-06T08:01:00.000Z', ms: 900, stop: 'error',
    steps: [{ kind: 'model', name: null, ms: 900, ok: false, tokensIn: null, tokensOut: null, error: 'HTTP 503' }],
  }]);
  assert.ok(turns[0].id < turns[1].id);
  second.close();
}));

test('턴은 저장한 순서가 아니라 시작한 순서로 돌려준다', () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  const failed = { kind: 'model', name: null, ms: 900, ok: false, tokensIn: null, tokensOut: null, error: 'HTTP 503' };
  store.addTurn(session.id, { startedAt: '2026-12-06T08:00:05.000Z', ms: 900, stop: 'error', steps: [failed] });
  store.addTurn(session.id, TURN);
  const { turns } = store.getSession(session.id);
  assert.deepEqual(turns.map(({ startedAt, steps }) => [startedAt, steps.length]), [
    [TURN.startedAt, TURN.steps.length],
    ['2026-12-06T08:00:05.000Z', 1],
  ]);
  store.close();
});

test('턴은 한 트랜잭션으로 저장한다. 호출 하나가 잘못되면 턴도 남지 않는다', () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  assert.throws(() => store.addTurn(session.id, { ...TURN, steps: [TURN.steps[0], { ...TURN.steps[1], kind: 'thought' }] }));
  assert.throws(() => store.addTurn(session.id, { ...TURN, stop: 'done' }));
  assert.throws(() => store.addTurn('00000000-0000-4000-8000-000000000000', TURN));
  assert.deepEqual(store.getSession(session.id).turns, []);
  store.close();
});

test('실행 기록에는 질문과 답 본문, ask_user 질문, 도구 결과 본문, 키가 남지 않는다', async () => {
  const KEY = 'test-key-not-real-9c41';
  const QUESTION = '끝나고 저녁 먹을 곳 찾아줘. 비밀 메모 7f3a';
  const ASKED = `${QUESTION} 하셨는데 어떤 음식이 좋으세요?`;
  const OPTIONS = ['한식', '일식'];
  const ANSWER = '타닥타닥 솥밥 강남 역삼역점을 추천합니다.';
  const replies = [
    { functionCall: { name: 'ask_user', args: { question: ASKED, options: OPTIONS } }, thoughtSignature: 'c2ln' },
    { functionCall: { name: 'search_tools', args: { query: '식당 찾기' } }, thoughtSignature: 'c2ln' },
    { functionCall: { name: 'search_places', args: { day: 'sun', after: '17:00', category: '한식' } }, thoughtSignature: 'c2ln' },
    { text: ANSWER },
  ];
  let calls = 0;
  const model = createGeminiModel({
    apiKey: KEY,
    fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [replies[calls++]] } }] })),
  });
  const places = JSON.parse(readFileSync(new URL('../fixtures/places-yeoksam.json', import.meta.url), 'utf8')).places;

  await withDir(async (path) => {
    const store = createSqliteStore(path);
    const session = store.createSession();
    const asked = await sendMessage({ store, model }, session.id, QUESTION);
    assert.equal(asked.messages.at(-1).text, ASKED);
    const after = await sendMessage({ store, model }, session.id, OPTIONS[0]);
    assert.deepEqual(after.turns.map((turn) => turn.stop), ['ask_user', 'answer']);
    assert.equal(after.turns[1].steps[3].name, 'search_places');
    assert.equal(after.turns[1].steps[3].count, 3);
    store.close();

    const db = new DatabaseSync(path);
    const rows = [...db.prepare('SELECT * FROM turns').all(), ...db.prepare('SELECT * FROM steps').all()];
    const askArgs = db.prepare("SELECT args FROM steps WHERE kind = 'tool' AND name = 'ask_user'").get().args;
    db.close();
    const logged = rows.flatMap((row) => Object.values(row)).join('\n');
    assert.ok(logged.includes('search_places'));
    assert.deepEqual(JSON.parse(askArgs), { options: OPTIONS });
    for (const secret of [QUESTION, '비밀 메모', ASKED, '하셨는데', ANSWER, KEY, ...places.map((place) => place.name), ...places.map((place) => place.address)]) {
      assert.ok(!logged.includes(secret), secret);
    }
  });
});

test('서버를 다시 열어도 대화가 남아 있다', () => withDir((path) => {
  const first = createSqliteStore(path);
  const session = first.createSession();
  first.addMessage(session.id, { role: 'user', text: '안녕하세요', createdAt: '2026-12-06T06:00:00.000Z' });
  first.addMessage(session.id, { role: 'model', text: '반가워요', createdAt: '2026-12-06T06:00:01.000Z' });
  first.close();

  const second = createSqliteStore(path);
  const reopened = second.getSession(session.id);
  assert.deepEqual(reopened.messages.map(({ role, text }) => [role, text]), [['user', '안녕하세요'], ['model', '반가워요']]);
  assert.equal(reopened.updatedAt, '2026-12-06T06:00:01.000Z');
  second.close();
}));

test('없는 세션이나 user, model이 아닌 role의 메시지는 넣을 수 없다', () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  assert.throws(() => store.addMessage('00000000-0000-4000-8000-000000000000', { role: 'user', text: 'x', createdAt: 'now' }));
  assert.throws(() => store.addMessage(session.id, { role: 'system', text: 'x', createdAt: 'now' }));
  assert.deepEqual(store.getSession(session.id).messages, []);
  store.close();
});
