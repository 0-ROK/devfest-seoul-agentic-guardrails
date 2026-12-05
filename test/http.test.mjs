import assert from 'node:assert/strict';
import test from 'node:test';
import { ModelUnavailableError } from '../dist/server/domain.js';
import { createApp, modelFromEnv } from '../dist/server/server.js';
import { createSqliteStore } from '../dist/server/store/sqlite.js';

const answer = (text) => ({ content: { role: 'model', parts: [{ text }] }, calls: [], text, tokensIn: 50, tokensOut: 5 });
const echoModel = { name: 'gemini-3.5-flash-lite', generate: async (contents) => answer('받은 질문: ' + contents.at(-1).parts[0].text) };

async function withApp(run, { model = echoModel } = {}) {
  const store = createSqliteStore(':memory:');
  const server = createApp({ store, model });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try { await run(base); }
  finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}
const post = (base, path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
const ask = (base, id, message) => post(base, `/api/sessions/${id}/messages`, JSON.stringify({ message }));
async function newSession(base) {
  const res = await post(base, '/api/sessions', '{}');
  assert.equal(res.status, 201);
  return (await res.json()).session;
}

test('화면과 빌드한 스크립트, 모델 이름을 제공한다', async () => {
  await withApp(async (base) => {
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /<title>DevFest 안내<\/title>/);
    const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(script);
    const res = await fetch(base + script);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.deepEqual(await (await fetch(base + '/api/config')).json(), { model: 'gemini-3.5-flash-lite' });
    assert.equal((await fetch(base + '/src/server.ts')).status, 404);
  });
});

test('키가 없으면 서버를 켜지 않고, 있으면 GEMINI_MODEL의 모델을 쓴다', () => {
  assert.throws(() => modelFromEnv({}), /GEMINI_KEY_REQUIRED/);
  assert.throws(() => modelFromEnv({ GEMINI_API_KEY: '  ' }), /GEMINI_KEY_REQUIRED/);
  assert.equal(modelFromEnv({ GEMINI_API_KEY: 'test-key-not-real' }).name, 'gemini-3.5-flash-lite');
  assert.equal(modelFromEnv({ GEMINI_API_KEY: 'test-key-not-real', GEMINI_MODEL: 'gemini-3.5-flash' }).name, 'gemini-3.5-flash');
});

test('새 대화에서 두 턴을 주고받고 다시 열 수 있다', async () => {
  await withApp(async (base) => {
    const created = await newSession(base);
    assert.equal(created.title, '새 대화');
    assert.deepEqual(created.messages, []);
    assert.deepEqual(created.turns, []);

    assert.equal((await ask(base, created.id, '안녕하세요')).status, 200);
    const second = await ask(base, created.id, '이 행사 언제 끝나?');
    assert.equal(second.status, 200);
    const { session } = await second.json();
    assert.equal(session.title, '안녕하세요');
    assert.deepEqual(session.messages.map(({ role, text }) => [role, text]), [
      ['user', '안녕하세요'], ['model', '받은 질문: 안녕하세요'], ['user', '이 행사 언제 끝나?'], ['model', '받은 질문: 이 행사 언제 끝나?'],
    ]);
    assert.deepEqual(session.turns.map(({ stop, steps }) => [stop, steps.map(({ kind, tokensIn }) => [kind, tokensIn])]), [
      ['answer', [['model', 50]]], ['answer', [['model', 50]]],
    ]);

    const reopened = await (await fetch(base + '/api/sessions/' + created.id)).json();
    assert.deepEqual(reopened.session, session);
  });
});

test('대화 목록은 방금 쓴 대화를 맨 앞에 둔다', async () => {
  await withApp(async (base) => {
    const first = await newSession(base);
    const second = await newSession(base);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ask(base, first.id, '행사장 어디야?');
    const { sessions } = await (await fetch(base + '/api/sessions')).json();
    assert.deepEqual(sessions.map(({ id, title, messageCount }) => [id, title, messageCount]), [
      [first.id, '행사장 어디야?', 2], [second.id, '새 대화', 0],
    ]);
  });
});

test('잘못된 요청은 이유가 담긴 오류로 거절한다', async () => {
  await withApp(async (base) => {
    const { id } = await newSession(base);
    const cases = [
      [post(base, `/api/sessions/${id}/messages`, '{"message":"hi"}', { 'sec-fetch-site': 'cross-site' }), 403, 'INVALID_ORIGIN'],
      [fetch(base + `/api/sessions/${id}/messages`, { method: 'POST', body: 'hi' }), 415, 'INVALID_CONTENT_TYPE'],
      [post(base, `/api/sessions/${id}/messages`, '{'), 400, 'INVALID_JSON'],
      [ask(base, id, '   '), 400, 'INVALID_MESSAGE'],
      [ask(base, id, '가'.repeat(9000)), 413, 'BODY_TOO_LARGE'],
      [ask(base, '00000000-0000-4000-8000-000000000000', '안녕'), 404, 'SESSION_NOT_FOUND'],
      [fetch(base + '/api/sessions/not-a-uuid'), 404, 'SESSION_NOT_FOUND'],
    ];
    for (const [request, status, code] of cases) {
      const res = await request;
      assert.equal(res.status, status, code);
      assert.equal((await res.json()).error.code, code);
    }
  });
});

test('모델이 응답하지 않으면 502와 안내 문구를 돌려주고, 질문과 stop이 error인 턴을 남긴다', async () => {
  const model = { name: 'down', generate: async () => { throw new ModelUnavailableError('HTTP 503'); } };
  await withApp(async (base) => {
    const { id } = await newSession(base);
    const res = await ask(base, id, '안녕하세요');
    assert.equal(res.status, 502);
    assert.match((await res.json()).error.message, /모델 응답을 받지 못했어요/);
    const { session } = await (await fetch(base + '/api/sessions/' + id)).json();
    assert.deepEqual(session.messages.map(({ role, text }) => [role, text]), [['user', '안녕하세요']]);
    assert.deepEqual(session.turns.map(({ stop, steps }) => [stop, steps.map(({ kind, ok, error }) => [kind, ok, error])]), [
      ['error', [['model', false, 'HTTP 503']]],
    ]);
  }, { model });
});

test('공백이 붙은 ask_user 선택지를 골라 보내도 기록된 선택지와 저장된 답이 같다', async () => {
  const askUser = { id: null, name: 'ask_user', args: { question: '어떤 음식이 좋으세요?', options: [' 한식 ', '일식\n'] } };
  let calls = 0;
  const model = {
    name: 'fake',
    generate: async () => (calls++ === 0
      ? { content: { role: 'model', parts: [{ functionCall: askUser }] }, calls: [askUser], text: '', tokensIn: 50, tokensOut: 5 }
      : answer('좋아요')),
  };
  await withApp(async (base) => {
    const { id } = await newSession(base);
    const first = (await (await ask(base, id, '저녁 먹을 곳 찾아줘')).json()).session;
    const { options } = first.turns[0].steps.at(-1).args;
    assert.deepEqual(options, ['한식', '일식']);
    const second = (await (await ask(base, id, options[0])).json()).session;
    assert.equal(second.messages.at(-2).text, options[0]);
  }, { model });
});
