import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeminiModel } from '../dist/server/gemini.js';
import { SYSTEM_INSTRUCTION } from '../dist/server/prompt.js';

const KEY = 'test-key-not-real';
// 도구는 아직 없습니다. 모델 경계가 받은 선언을 그대로 보내는지만 확인합니다.
const DECLARATIONS = [{ name: 'ping', description: '테스트용 도구', parameters: { type: 'object', properties: {} } }];
const ok = (parts, { finishReason = 'STOP', usageMetadata } = {}) =>
  new Response(JSON.stringify({ candidates: [{ finishReason, content: { role: 'model', parts } }], usageMetadata }), { status: 200 });
const question = (text) => [{ role: 'user', parts: [{ text }] }];

test('시스템 지시, 이력, 받은 도구 선언을 generateContent로 보낸다', async () => {
  const requests = [];
  const model = createGeminiModel({
    apiKey: KEY,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return ok([{ text: '17시에 끝납니다.' }], { usageMetadata: { promptTokenCount: 812, candidatesTokenCount: 9 } });
    },
  });
  const contents = [...question('안녕'), { role: 'model', parts: [{ text: '안녕하세요' }] }, ...question('언제 끝나?')];
  const reply = await model.generate(contents, DECLARATIONS);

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
  assert.deepEqual(body.tools, [{ functionDeclarations: DECLARATIONS }]);
  assert.ok(!init.body.includes(KEY));
});

test('functionCall 파트를 순서대로 읽고, 토큰 정보가 없으면 null로 둔다', async () => {
  const parts = [
    { functionCall: { name: 'get_schedule' }, thoughtSignature: 'c2lnLTE=' },
    { functionCall: { name: 'search_places', args: { day: 'sun' } } },
  ];
  const model = createGeminiModel({ apiKey: KEY, fetchImpl: async () => ok(parts) });
  const reply = await model.generate(question('질문'), DECLARATIONS);
  assert.deepEqual(reply.calls, [{ id: null, name: 'get_schedule', args: {} }, { id: null, name: 'search_places', args: { day: 'sun' } }]);
  assert.equal(reply.text, '');
  assert.deepEqual(reply.content, { role: 'model', parts });
  assert.equal(reply.tokensIn, null);
  assert.equal(reply.tokensOut, null);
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
    await assert.rejects(model.generate(question('질문'), []), (err) => {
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
