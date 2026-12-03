import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server.mjs';

async function withApp(run, options) {
  const server = createApp(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try { await run(base); }
  finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  }
}
function ask(base, body) {
  return fetch(base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
}

test('브라우저 입구와 기본 챗봇이 동작한다', async () => {
  await withApp(async (base) => {
    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /FAQ 챗봇 실습/);
    const script = await fetch(base + '/app.js');
    assert.equal(script.status, 200);
    const chat = await ask(base, JSON.stringify({ message: '시간' }));
    assert.equal(chat.status, 200);
    assert.match((await chat.json()).answer, /오후 2시/);
  });
});

test('수용 기준: 공개 FAQ 응답 문구와 JSON 계약을 고정한다', async () => {
  await withApp(async (base) => {
    const result = await ask(base, JSON.stringify({ message: '장소' }));
    assert.equal(result.status, 200);
    assert.match(result.headers.get('content-type'), /^application\/json/);
    assert.equal((await result.json()).answer, '가상 워크숍 장소는 오로라홀입니다.');
  });
});
test('수용 기준: 깨진 JSON과 빈 질문을 구별한다', async () => {
  await withApp(async (base) => {
    const malformed = await ask(base, '{');
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, 'INVALID_JSON');
    const empty = await ask(base, JSON.stringify({ message: ' ' }));
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error.code, 'INVALID_MESSAGE');
  });
});
