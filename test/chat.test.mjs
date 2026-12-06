import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { LIMIT_TEXT, TOOL_ERROR_TEXT, sendMessage } from '../dist/server/chat.js';
import { ModelUnavailableError } from '../dist/server/domain.js';
import { createSqliteStore } from '../dist/server/store/sqlite.js';

const PLACE_NAMES = JSON.parse(readFileSync(new URL('../fixtures/places-yeoksam.json', import.meta.url), 'utf8')).places.map((place) => place.name);
const PROGRAM_COUNT = JSON.parse(readFileSync(new URL('../fixtures/schedule.json', import.meta.url), 'utf8')).program.length;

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

// 숨은 도구는 search_tools로 찾은 다음 모델 호출부터 부를 수 있습니다.
const FIND_SCHEDULE = { calls: [{ name: 'search_tools', args: { query: '행사 일정' } }] };
const FIND_PLACES = { calls: [{ name: 'search_tools', args: { query: '식당 찾기' } }] };

const rows = (session) => session.messages.map(({ role, text }) => [role, text]);
const kinds = (turn) => turn.steps.map((step) => step.kind + (step.name ? ':' + step.name : ''));

function setup() {
  const store = createSqliteStore(':memory:');
  return { store, session: store.createSession() };
}

test('도구 없이 답하면 stop은 answer이고 모델 호출 하나를 남긴다', async () => {
  const { store, session } = setup();
  const { requests, model } = scriptedModel([{ text: '안녕하세요, 무엇을 도와드릴까요?' }]);

  const after = await sendMessage({ store, model }, session.id, '안녕');

  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].tools, ['search_tools', 'ask_user']);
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

test('search_tools가 찾은 도구는 다음 모델 호출부터 보이고, 건수는 찾은 도구 수다', async () => {
  const { store, session } = setup();
  const { requests, model } = scriptedModel([FIND_PLACES, { text: '어떤 음식이 좋으세요?' }]);

  const after = await sendMessage({ store, model }, session.id, '저녁 먹을 곳 찾아줘');

  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].tools, ['search_tools', 'ask_user']);
  const reply = requests[1].contents.at(-1).parts[0].functionResponse;
  assert.equal(reply.name, 'search_tools');
  const foundNames = reply.response.tools.map(({ name }) => name);
  assert.ok(foundNames.includes('search_places'), foundNames.join());
  assert.deepEqual(new Set(requests[1].tools), new Set(['search_tools', 'ask_user', ...foundNames]));
  const [turn] = after.turns;
  assert.deepEqual(kinds(turn), ['model:search_tools', 'tool:search_tools', 'model']);
  assert.equal(turn.steps[1].count, foundNames.length);
  store.close();
});

test('찾지 않은 도구를 부르면 같은 응답에서 찾았더라도 실행하지 않고 error로 멈춘다', async () => {
  const replies = [
    [{ calls: [{ name: 'get_schedule', args: {} }] }],
    [{ calls: [{ name: 'search_tools', args: { query: '행사 일정' } }, { name: 'get_schedule', args: {} }] }],
  ];
  for (const script of replies) {
    const { store, session } = setup();
    const { requests, model } = scriptedModel([...script, { text: '17:00에 끝납니다.' }]);

    const after = await sendMessage({ store, model }, session.id, '이 행사 언제 끝나?');

    assert.equal(requests.length, 1);
    const [turn] = after.turns;
    assert.equal(turn.stop, 'error');
    assert.deepEqual({ ...turn.steps.at(-1), ms: 0 }, { kind: 'tool', name: 'get_schedule', args: {}, ms: 0, ok: false, count: null, error: '찾지 않은 도구입니다' });
    assert.deepEqual(rows(after).at(-1), ['model', TOOL_ERROR_TEXT]);
    store.close();
  }
});

test('get_schedule을 부른 뒤 답하면 모델, 도구, 모델 순서로 남고 결과를 붙여 다시 부른다', async () => {
  const { store, session } = setup();
  const { requests, model } = scriptedModel([FIND_SCHEDULE, { calls: [{ name: 'get_schedule', args: {} }] }, { text: '17:00에 끝납니다.' }]);

  const after = await sendMessage({ store, model }, session.id, '이 행사 언제 끝나?');

  assert.equal(requests.length, 3);
  const [, , , modelTurn, toolResults] = requests[2].contents;
  assert.deepEqual(modelTurn, { role: 'model', parts: [{ functionCall: { name: 'get_schedule', args: {} } }] });
  assert.equal(toolResults.role, 'user');
  assert.equal(toolResults.parts.length, 1);
  assert.equal(toolResults.parts[0].functionResponse.name, 'get_schedule');
  assert.equal(toolResults.parts[0].functionResponse.response.event.end, '17:00');

  const [turn] = after.turns;
  assert.equal(turn.stop, 'answer');
  assert.deepEqual(kinds(turn), ['model:search_tools', 'tool:search_tools', 'model:get_schedule', 'tool:get_schedule', 'model']);
  assert.deepEqual({ ...turn.steps[3], ms: 0 }, { kind: 'tool', name: 'get_schedule', args: {}, ms: 0, ok: true, count: PROGRAM_COUNT, error: null });
  assert.deepEqual(rows(after).at(-1), ['model', '17:00에 끝납니다.']);
  store.close();
});

test('ask_user를 부르면 질문을 답으로 저장하고 기록에는 선택지만 남긴 채 멈춘다', async () => {
  const { store, session } = setup();
  const ask = { name: 'ask_user', args: { question: '어떤 음식이 좋으세요?', options: ['한식', '일식', '중식', '상관없음'] } };
  const { requests, model } = scriptedModel([{ calls: [ask, { name: 'get_schedule', args: {} }] }, { text: '부르면 안 되는 답' }]);

  const after = await sendMessage({ store, model }, session.id, '끝나고 저녁 먹을 곳 찾아줘');

  assert.equal(requests.length, 1);
  assert.deepEqual(rows(after), [['user', '끝나고 저녁 먹을 곳 찾아줘'], ['model', '어떤 음식이 좋으세요?']]);
  const [turn] = after.turns;
  assert.equal(turn.stop, 'ask_user');
  assert.deepEqual(kinds(turn), ['model:ask_user,get_schedule', 'tool:ask_user']);
  assert.deepEqual(turn.steps[1].args, { options: ['한식', '일식', '중식', '상관없음'] });
  assert.equal(turn.steps[1].count, 4);
  store.close();
});

test('ask_user가 실패해도 기록에는 질문 없이 선택지만 남는다', async () => {
  const { store, session } = setup();
  const { model } = scriptedModel([{ calls: [{ name: 'ask_user', args: { question: '어떤 음식이 좋으세요?', options: ['한식'] } }] }]);

  const after = await sendMessage({ store, model }, session.id, '저녁 먹을 곳 찾아줘');

  const [turn] = after.turns;
  assert.equal(turn.stop, 'error');
  assert.equal(turn.steps[1].ok, false);
  assert.deepEqual(turn.steps[1].args, { options: ['한식'] });
  store.close();
});

test('도구가 실패하면 정해진 문구로 멈추고 모델을 다시 부르지 않는다', async () => {
  const cases = [
    [[FIND_PLACES], { name: 'search_places', args: { day: 'someday', category: '한식' } }, 'search_places'],
    [[], { name: 'book_table', args: {} }, 'book_table'],
  ];
  for (const [before, call, name] of cases) {
    const { store, session } = setup();
    const { requests, model } = scriptedModel([...before, { calls: [call] }, { text: '장모님밥상에 가 보세요.' }]);

    const after = await sendMessage({ store, model }, session.id, '저녁 먹을 곳 찾아줘');

    assert.equal(requests.length, before.length + 1, name);
    assert.deepEqual(rows(after).at(-1), ['model', TOOL_ERROR_TEXT]);
    for (const place of PLACE_NAMES) assert.ok(!TOOL_ERROR_TEXT.includes(place));
    const [turn] = after.turns;
    assert.equal(turn.stop, 'error');
    assert.deepEqual(kinds(turn).slice(-2), ['model:' + name, 'tool:' + name]);
    assert.equal(turn.steps.at(-1).ok, false);
    assert.equal(turn.steps.at(-1).count, null);
    assert.ok(turn.steps.at(-1).error);
    store.close();
  }
});

test('다섯 번째 모델 호출도 도구를 요청하면 도구를 실행하지 않고 limit으로 멈춘다', async () => {
  const { store, session } = setup();
  const { requests, model } = scriptedModel([FIND_SCHEDULE, { calls: [{ name: 'get_schedule', args: {} }] }]);

  const after = await sendMessage({ store, model }, session.id, '계속 일정만 확인해 줘');

  assert.equal(requests.length, 5);
  const [turn] = after.turns;
  assert.equal(turn.stop, 'limit');
  assert.equal(turn.steps.filter((step) => step.kind === 'model').length, 5);
  assert.equal(turn.steps.filter((step) => step.kind === 'tool').length, 4);
  assert.equal(turn.steps.at(-1).kind, 'model');
  assert.deepEqual(rows(after).at(-1), ['model', LIMIT_TEXT]);
  store.close();
});

test('모델이 실패하면 질문과 stop이 error인 턴만 남기고 오류를 다시 던진다', async () => {
  const { store, session } = setup();
  const { model } = scriptedModel([FIND_SCHEDULE, new ModelUnavailableError('HTTP 503')]);

  await assert.rejects(sendMessage({ store, model }, session.id, '행사장 어디야?'), ModelUnavailableError);

  const after = store.getSession(session.id);
  assert.deepEqual(rows(after), [['user', '행사장 어디야?']]);
  const [turn] = after.turns;
  assert.equal(turn.stop, 'error');
  assert.deepEqual(kinds(turn), ['model:search_tools', 'tool:search_tools', 'model']);
  assert.deepEqual({ ...turn.steps[2], ms: 0 }, { kind: 'model', name: null, ms: 0, ok: false, tokensIn: null, tokensOut: null, error: 'HTTP 503' });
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
