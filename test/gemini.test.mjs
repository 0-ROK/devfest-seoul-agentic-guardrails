import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeminiModel } from '../gemini.mjs';
import { FAQ, modelFromEnv } from '../server.mjs';

const apiKey = 'fake-key-for-tests';
const factory = (fetchImpl, options = {}) => createGeminiModel({ apiKey, faq: FAQ, fetchImpl, ...options });
test('키 없이는 네트워크 없이 모의 챗봇을 쓴다', async () => {
  const { mode, model } = modelFromEnv({});
  assert.equal(mode, 'mock');
  assert.equal(await model('시간'), FAQ.시간);
});
test('Gemini 고정 호스트와 서버 헤더만 쓰고, 검증된 텍스트만 돌려준다', async () => {
  const answer = await factory(async (url, opts) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers['x-goog-api-key'], apiKey);
    assert.equal(JSON.parse(opts.body).contents[0].parts[0].text, '시간');
    assert.ok(!opts.body.includes(apiKey));
    return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: '숨김' }, { text: FAQ.시간 }] } }] }) };
  })('시간');
  assert.equal(answer, FAQ.시간);
});
test('Gemini 비정상 응답과 시간 초과는 비밀 없는 공통 오류로 바꾼다', async () => {
  const check = (err) => err.message === 'MODEL_UNAVAILABLE' && !String(err).includes(apiKey);
  await assert.rejects(factory(async () => ({ ok: true, json: async () => ({}) }))('시간'), check);
  await assert.rejects(factory(async () => { throw new Error(apiKey); })('시간'), check);
  const keepAlive = setTimeout(() => {}, 500);
  try {
    await assert.rejects(factory((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }), { timeoutMs: 10 })('시간'), check);
  } finally { clearTimeout(keepAlive); }
});
