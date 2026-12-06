import assert from 'node:assert/strict';
import test from 'node:test';
import { sendMessage } from '../dist/server/chat.js';
import { createSqliteStore } from '../dist/server/store/sqlite.js';

function recordingModel(answer) {
  const calls = [];
  return { calls, model: { name: 'fake', reply: async (history) => { calls.push(history.map(({ role, text }) => [role, text])); return answer(calls.length); } } };
}

test('한 턴에 모델을 한 번 부르고, 저장된 이력 전체를 보낸다', async () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  const { calls, model } = recordingModel((n) => '답 ' + n);

  await sendMessage({ store, model }, session.id, '안녕하세요');
  assert.equal(calls.length, 1);
  const after = await sendMessage({ store, model }, session.id, '이 행사 언제 끝나?');
  assert.equal(calls.length, 2);

  assert.deepEqual(calls[1], [['user', '안녕하세요'], ['model', '답 1'], ['user', '이 행사 언제 끝나?']]);
  assert.deepEqual(after.messages.map(({ role, text }) => [role, text]), [
    ['user', '안녕하세요'], ['model', '답 1'], ['user', '이 행사 언제 끝나?'], ['model', '답 2'],
  ]);
  assert.equal(after.title, '안녕하세요');
  store.close();
});

test('모델이 실패하면 질문은 남고 답은 저장하지 않는다', async () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  const model = { name: 'down', reply: async () => { throw new Error('MODEL_UNAVAILABLE'); } };

  await assert.rejects(sendMessage({ store, model }, session.id, '행사장 어디야?'), /MODEL_UNAVAILABLE/);
  assert.deepEqual(store.getSession(session.id).messages.map(({ role, text }) => [role, text]), [['user', '행사장 어디야?']]);
  store.close();
});

test('없는 세션이면 모델을 부르지 않는다', async () => {
  const store = createSqliteStore(':memory:');
  const { calls, model } = recordingModel(() => '답');
  assert.equal(await sendMessage({ store, model }, '00000000-0000-4000-8000-000000000000', '안녕'), null);
  assert.equal(calls.length, 0);
  store.close();
});

test('긴 첫 질문은 30자로 줄여 제목으로 쓴다', async () => {
  const store = createSqliteStore(':memory:');
  const session = store.createSession();
  const { model } = recordingModel(() => '답');
  const after = await sendMessage({ store, model }, session.id, '가'.repeat(40));
  assert.equal(after.title, '가'.repeat(30) + '…');
  store.close();
});
