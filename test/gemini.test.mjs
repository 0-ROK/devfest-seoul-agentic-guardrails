import assert from 'node:assert/strict';
import test from 'node:test';
import { sendMessage } from '../dist/server/chat.js';
import { createGeminiModel } from '../dist/server/gemini.js';
import { SYSTEM_INSTRUCTION } from '../dist/server/prompt.js';
import { createSqliteStore } from '../dist/server/store/sqlite.js';
import { TOOL_DECLARATIONS } from '../dist/server/tools.js';

const KEY = 'test-key-not-real';
const ok = (parts, { finishReason = 'STOP', usageMetadata } = {}) =>
  new Response(JSON.stringify({ candidates: [{ finishReason, content: { role: 'model', parts } }], usageMetadata }), { status: 200 });
const question = (text) => [{ role: 'user', parts: [{ text }] }];

test('시스템 지시, 이력, 도구 선언을 generateContent로 보낸다', async () => {
  const requests = [];
  const model = createGeminiModel({
    apiKey: KEY,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return ok([{ text: '17시에 끝납니다.' }], { usageMetadata: { promptTokenCount: 812, candidatesTokenCount: 9 } });
    },
  });
  const contents = [...question('안녕'), { role: 'model', parts: [{ text: '안녕하세요' }] }, ...question('언제 끝나?')];
  const reply = await model.generate(contents, TOOL_DECLARATIONS);

  assert.deepEqual(reply, {
    content: { role: 'model', parts: [{ text: '17시에 끝납니다.' }] },
    calls: [],
    text: '17시에 끝납니다.',
    tokensIn: 812,
    tokensOut: 9,
  });
  assert.equal(model.name, 'gemini-3.5-flash-lite');
  assert.equal(requests.length, 1);
  const { url, init } = requests[0];
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(init.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(init.body);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: SYSTEM_INSTRUCTION }] });
  assert.deepEqual(body.contents, contents);
  assert.deepEqual(body.tools, [{ functionDeclarations: JSON.parse(JSON.stringify(TOOL_DECLARATIONS)) }]);
  assert.deepEqual(body.tools[0].functionDeclarations.map((tool) => tool.name), [
    'search_tools', 'get_schedule', 'search_places', 'find_session', 'get_place', 'list_categories', 'ask_user',
  ]);
  assert.ok(!init.body.includes(KEY));
});

test('functionCall 파트를 순서대로 읽고, 토큰 정보가 없으면 null로 둔다', async () => {
  const parts = [
    { functionCall: { name: 'get_schedule' }, thoughtSignature: 'c2lnLTE=' },
    { functionCall: { name: 'search_places', args: { day: 'sun' } } },
  ];
  const model = createGeminiModel({ apiKey: KEY, fetchImpl: async () => ok(parts) });
  const reply = await model.generate(question('질문'), TOOL_DECLARATIONS);
  assert.deepEqual(reply.calls, [{ id: null, name: 'get_schedule', args: {} }, { id: null, name: 'search_places', args: { day: 'sun' } }]);
  assert.equal(reply.text, '');
  assert.deepEqual(reply.content, { role: 'model', parts });
  assert.equal(reply.tokensIn, null);
  assert.equal(reply.tokensOut, null);
});

test('도구를 부른 응답의 content를 thoughtSignature까지 그대로 다음 요청에 넣는다', async () => {
  const first = {
    role: 'model',
    parts: [
      { text: '일정 도구를 찾아야겠다.', thought: true },
      { functionCall: { name: 'search_tools', args: { query: '행사 일정' } }, thoughtSignature: 'CiQBVKhc7xyz/opaque+signature==' },
    ],
  };
  const bodies = [];
  const model = createGeminiModel({
    apiKey: KEY,
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return bodies.length === 1 ? ok(first.parts) : ok([{ text: '17:00에 끝납니다.' }]);
    },
  });
  const store = createSqliteStore(':memory:');
  const session = store.createSession();

  const after = await sendMessage({ store, model }, session.id, '이 행사 언제 끝나?');

  assert.equal(bodies.length, 2);
  const [asked, echoed, results] = bodies[1].contents;
  assert.deepEqual(asked, { role: 'user', parts: [{ text: '이 행사 언제 끝나?' }] });
  assert.deepEqual(echoed, first);
  assert.equal(echoed.parts[1].thoughtSignature, 'CiQBVKhc7xyz/opaque+signature==');
  assert.equal(results.role, 'user');
  assert.deepEqual(results.parts.map((part) => Object.keys(part)), [['functionResponse']]);
  assert.equal(results.parts[0].functionResponse.name, 'search_tools');
  assert.ok(results.parts[0].functionResponse.response.tools.some(({ name }) => name === 'get_schedule'));
  assert.equal(after.messages.at(-1).text, '17:00에 끝납니다.');
  store.close();
});

test('functionCall에 id가 있으면 그 id를 functionResponse에 담아 돌려보내고, 없으면 id를 넣지 않는다', async () => {
  const bodies = [];
  const model = createGeminiModel({
    apiKey: KEY,
    fetchImpl: async (url, init) => {
      bodies.push(JSON.parse(init.body));
      return bodies.length === 1
        ? ok([
          { functionCall: { id: 'call-7f3a', name: 'search_tools', args: { query: '행사 일정' } } },
          { functionCall: { name: 'search_tools', args: { query: '식당 찾기' } } },
        ])
        : ok([{ text: '17:00에 끝나고 근처에 한식집이 있습니다.' }]);
    },
  });
  const store = createSqliteStore(':memory:');
  const session = store.createSession();

  await sendMessage({ store, model }, session.id, '끝나고 한식 먹을 곳 찾아줘');

  assert.equal(bodies.length, 2);
  const [first, second] = bodies[1].contents.at(-1).parts.map((part) => part.functionResponse);
  assert.deepEqual(Object.keys(first), ['id', 'name', 'response']);
  assert.equal(first.id, 'call-7f3a');
  assert.equal(first.name, 'search_tools');
  assert.deepEqual(Object.keys(second), ['name', 'response']);
  assert.equal(second.name, 'search_tools');
  store.close();
});

test('생각 파트는 답에서 뺀다', async () => {
  const model = createGeminiModel({ apiKey: KEY, fetchImpl: async () => ok([{ text: '속으로 생각', thought: true }, { text: '답입니다' }]) });
  assert.equal((await model.generate(question('질문'), [])).text, '답입니다');
});

test('토큰 한도에서 잘린 답도 돌려준다', async () => {
  const model = createGeminiModel({ apiKey: KEY, fetchImpl: async () => ok([{ text: '긴 답의 앞부분' }], { finishReason: 'MAX_TOKENS' }) });
  assert.equal((await model.generate(question('질문'), [])).text, '긴 답의 앞부분');
});

test('실패하면 MODEL_UNAVAILABLE을 던지고, 원인은 detail에 키 없이 담는다', async () => {
  const cases = [
    [async () => new Response('{"error":{}}', { status: 400 }), 'HTTP 400'],
    [async () => new Response('{"error":{}}', { status: 429 }), 'HTTP 429'],
    [async () => ok([{ text: '막힌 답' }], { finishReason: 'SAFETY' }), 'finishReason SAFETY'],
    [async () => ok([]), 'empty answer'],
    [async () => ok([{ text: '생각만 함', thought: true }]), 'empty answer'],
    [async () => { throw new TypeError('fetch failed'); }, 'network'],
    [async () => { throw new DOMException('timed out', 'TimeoutError'); }, 'timeout'],
  ];
  for (const [fetchImpl, detail] of cases) {
    const model = createGeminiModel({ apiKey: KEY, fetchImpl });
    await assert.rejects(model.generate(question('질문'), TOOL_DECLARATIONS), (err) => {
      assert.equal(err.message, 'MODEL_UNAVAILABLE');
      assert.equal(err.detail, detail);
      assert.ok(!err.detail.includes(KEY));
      return true;
    });
  }
});

test('GEMINI_MODEL로 모델을 바꿀 수 있고, models/ 접두어는 떼고, 이상한 이름은 거절한다', () => {
  assert.equal(createGeminiModel({ apiKey: KEY, model: 'gemini-3.5-flash' }).name, 'gemini-3.5-flash');
  assert.equal(createGeminiModel({ apiKey: KEY, model: 'models/gemini-3.5-flash-lite' }).name, 'gemini-3.5-flash-lite');
  assert.throws(() => createGeminiModel({ apiKey: KEY, model: '../../x' }), /GEMINI_INVALID_MODEL/);
});
