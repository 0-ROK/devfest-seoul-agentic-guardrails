import assert from 'node:assert/strict';
import test from 'node:test';
import { sendMessage } from '../dist/server/chat.js';
import { ModelUnavailableError } from '../dist/server/domain.js';
import { createSqliteStore } from '../dist/server/store/sqlite.js';

// 대본대로 답하는 가짜 모델. 대본의 항목은 { calls, text } 또는 던질 오류입니다.
function scriptedModel(script) {
  const requests = [];
  const model = {
    name: 'fake',
    async generate(contents, tools) {
      requests.push({ contents: structuredClone(contents), tools: tools.map((tool) => tool.name) });
      const next = script[Math.min(requests.length, script.length) - 1];
      if (next instanceof Error) throw next;
      const { calls = [], text = '' } = next;
      const parts = [...calls.map((call) => ({ functionCall: call })), ...(text ? [{ text }] : [])];
      return { content: { role: 'model', parts }, calls: calls.map((call) => ({ id: null, ...call })), text, tokensIn: 100 + requests.length, tokensOut: 10 };
    },
  };
  return { requests, model };
}

const rows = (session) => session.messages.map(({ role, text }) => [role, text]);
const kinds = (turn) => turn.steps.map((step) => step.kind + (step.name ? ':' + step.name : ''));

function setup() {
  const store = createSqliteStore(':memory:');
  return { store, session: store.createSession() };
}

test('한 턴에 모델을 한 번 부르고 stop은 answer이며 모델 호출 하나를 남긴다', async () => {
  const { store, session } = setup();
  const { requests, model } = scriptedModel([{ text: '안녕하세요, 무엇을 도와드릴까요?' }]);

  const after = await sendMessage({ store, model }, session.id, '안녕');

  assert.equal(requests.length, 1);
  assert.deepEqual(rows(after), [['user', '안녕'], ['model', '안녕하세요, 무엇을 도와드릴까요?']]);
  assert.equal(after.turns.length, 1);
  const [turn] = after.turns;
  assert.equal(turn.stop, 'answer');
  assert.equal(turn.steps.length, 1);
  assert.deepEqual({ ...turn.steps[0], ms: 0 }, { kind: 'model', name: null, ms: 0, ok: true, tokensIn: 101, tokensOut: 10, error: null });
  assert.equal(after.title, '안녕');
  store.close();
});

test('저장된 이력 전체를 글 파트로 보낸다', async () => {
  const { store, session } = setup();
  const { requests, model } = scriptedModel([{ text: '답 1' }, { text: '답 2' }]);

  await sendMessage({ store, model }, session.id, '안녕하세요');
  await sendMessage({ store, model }, session.id, '이 행사 언제 끝나?');

  assert.deepEqual(requests[1].contents, [
    { role: 'user', parts: [{ text: '안녕하세요' }] },
    { role: 'model', parts: [{ text: '답 1' }] },
    { role: 'user', parts: [{ text: '이 행사 언제 끝나?' }] },
  ]);
  store.close();
});

test('모델이 실패하면 질문과 stop이 error인 턴만 남기고 오류를 다시 던진다', async () => {
  const { store, session } = setup();
  const { model } = scriptedModel([new ModelUnavailableError('HTTP 503')]);

  await assert.rejects(sendMessage({ store, model }, session.id, '행사장 어디야?'), ModelUnavailableError);

  const after = store.getSession(session.id);
  assert.deepEqual(rows(after), [['user', '행사장 어디야?']]);
  const [turn] = after.turns;
  assert.equal(turn.stop, 'error');
  assert.deepEqual(kinds(turn), ['model']);
  assert.deepEqual({ ...turn.steps[0], ms: 0 }, { kind: 'model', name: null, ms: 0, ok: false, tokensIn: null, tokensOut: null, error: 'HTTP 503' });
  store.close();
});

test('없는 세션이면 모델을 부르지 않는다', async () => {
  const store = createSqliteStore(':memory:');
  const { requests, model } = scriptedModel([{ text: '답' }]);
  assert.equal(await sendMessage({ store, model }, '00000000-0000-4000-8000-000000000000', '안녕'), null);
  assert.equal(requests.length, 0);
  store.close();
});

test('긴 첫 질문은 30자로 줄여 제목으로 쓴다', async () => {
  const { store, session } = setup();
  const { model } = scriptedModel([{ text: '답' }]);
  const after = await sendMessage({ store, model }, session.id, '가'.repeat(40));
  assert.equal(after.title, '가'.repeat(30) + '…');
  store.close();
});
