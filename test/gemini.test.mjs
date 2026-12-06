import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeminiModel } from '../dist/server/gemini.js';
import { SYSTEM_INSTRUCTION } from '../dist/server/prompt.js';

const KEY = 'test-key-not-real';
const ok = (parts, finishReason = 'STOP') => new Response(JSON.stringify({ candidates: [{ finishReason, content: { role: 'model', parts } }] }), { status: 200 });

test('시스템 지시와 이력 전체를 generateContent로 보낸다', async () => {
  const requests = [];
  const model = createGeminiModel({
    apiKey: KEY,
    fetchImpl: async (url, init) => { requests.push({ url, init }); return ok([{ text: '17시에 끝납니다.' }]); },
  });
  const answer = await model.reply([{ role: 'user', text: '안녕' }, { role: 'model', text: '안녕하세요' }, { role: 'user', text: '언제 끝나?' }]);

  assert.equal(answer, '17시에 끝납니다.');
  assert.equal(model.name, 'gemini-3.5-flash-lite');
  assert.equal(requests.length, 1);
  const { url, init } = requests[0];
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(init.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(init.body);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: SYSTEM_INSTRUCTION }] });
  assert.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: '안녕' }] },
    { role: 'model', parts: [{ text: '안녕하세요' }] },
    { role: 'user', parts: [{ text: '언제 끝나?' }] },
  ]);
  assert.ok(!init.body.includes(KEY));
});

test('생각 파트는 답에서 뺀다', async () => {
  const model = createGeminiModel({ apiKey: KEY, fetchImpl: async () => ok([{ text: '속으로 생각', thought: true }, { text: '답입니다' }]) });
  assert.equal(await model.reply([{ role: 'user', text: '질문' }]), '답입니다');
});

test('토큰 한도에서 잘린 답도 돌려준다', async () => {
  const model = createGeminiModel({ apiKey: KEY, fetchImpl: async () => ok([{ text: '긴 답의 앞부분' }], 'MAX_TOKENS') });
  assert.equal(await model.reply([{ role: 'user', text: '질문' }]), '긴 답의 앞부분');
});

test('실패하면 MODEL_UNAVAILABLE을 던지고, 원인은 detail에 키 없이 담는다', async () => {
  const cases = [
    [async () => new Response('{"error":{}}', { status: 400 }), 'HTTP 400'],
    [async () => new Response('{"error":{}}', { status: 429 }), 'HTTP 429'],
    [async () => ok([{ text: '막힌 답' }], 'SAFETY'), 'finishReason SAFETY'],
    [async () => ok([]), 'empty answer'],
    [async () => { throw new TypeError('fetch failed'); }, 'network'],
  ];
  for (const [fetchImpl, detail] of cases) {
    const model = createGeminiModel({ apiKey: KEY, fetchImpl });
    await assert.rejects(model.reply([{ role: 'user', text: '질문' }]), (err) => {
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
