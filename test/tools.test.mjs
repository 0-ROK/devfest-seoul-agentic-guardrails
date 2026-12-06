import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ALWAYS_LOADED, TOOL_DECLARATIONS, ToolError, declarationsFor, runTool } from '../dist/server/tools.js';

const fixture = (file) => JSON.parse(readFileSync(new URL('../fixtures/' + file, import.meta.url), 'utf8'));
const names = (outcome) => outcome.response.places.map((place) => place.name);

test('get_schedule은 행사 정보와 프로그램을 돌려주고 건수는 프로그램 수다', () => {
  const schedule = fixture('schedule.json');
  const outcome = runTool('get_schedule', {});
  assert.equal(outcome.kind, 'result');
  assert.equal(outcome.count, schedule.program.length);
  assert.deepEqual(outcome.response, { status: schedule.status, event: schedule.event, program: schedule.program });
});

test('search_places: 일요일 17:00에 여는 한식집은 세 곳이고 평일만 여는 송화 본점은 빠진다', () => {
  const outcome = runTool('search_places', { day: 'sun', after: '17:00', category: '한식' });
  assert.equal(outcome.kind, 'result');
  assert.deepEqual(names(outcome), ['타닥타닥 솥밥 강남 역삼역점', '장모님밥상', '장터 순대국 감자탕']);
  assert.equal(outcome.count, 3);
  const { notice, collectedAt } = fixture('places-yeoksam.json');
  assert.equal(outcome.response.notice, notice);
  assert.equal(outcome.response.collectedAt, collectedAt);
  assert.deepEqual(Object.keys(outcome.response.places[0]), ['name', 'category', 'address', 'hoursText', 'url']);
});

test('search_places: 쉬는 시간, 라스트오더, 자정을 넘긴 영업시간을 따진다', () => {
  const at = (day, after) => names(runTool('search_places', { day, after }));
  assert.ok(!at('mon', '16:00').includes('카츠왕 강남직영점'), '평일 15:30~16:30은 쉬는 시간');
  assert.ok(at('sun', '16:00').includes('카츠왕 강남직영점'), '주말에는 쉬는 시간이 없음');
  assert.ok(at('mon', '20:30').includes('멘노아지'), '라스트오더 시각까지는 주문 가능');
  assert.ok(!at('mon', '20:45').includes('멘노아지'), '라스트오더 20:30 이후');
  assert.ok(at('tue', '00:30').includes('맥주창고'), '월요일 11:00~01:00 영업이 화요일 새벽까지 이어짐');
  assert.ok(!at('mon', '00:30').includes('맥주창고'), '일요일은 쉬므로 월요일 새벽에는 닫힘');
  assert.ok(at('mon', '02:00').includes('삼해수산 강남본점'), '매일 11:30~05:00');
});

test('search_places: 시각과 종류를 빼면 그 요일에 영업하는 곳을 모두 찾는다', () => {
  assert.deepEqual(names(runTool('search_places', { day: 'sun' })), [
    '멘노아지',
    '카츠왕 강남직영점',
    '전설의우대갈비 강남직영점',
    '최가네샤브샤브버섯칼국수 강남직영점',
    '타닥타닥 솥밥 강남 역삼역점',
    '삼해수산 강남본점',
    '장모님밥상',
    '갓즈포케 강남',
    '장터 순대국 감자탕',
  ]);
});

test('search_places 설명의 음식 종류 목록은 스냅샷에 있는 종류와 같다', () => {
  const { description } = TOOL_DECLARATIONS.find((tool) => tool.name === 'search_places');
  const listed = description.split('category는 다음 중 하나입니다:')[1].trim().replace(/\.$/, '').split(', ');
  const snapshot = fixture('places-yeoksam.json').places.flatMap((place) => place.category.split(','));
  assert.deepEqual(new Set(listed), new Set(snapshot));
});

test('ask_user는 앞뒤 공백을 뗀 질문과 선택지를 돌려주며 턴을 멈춘다', () => {
  assert.deepEqual(runTool('ask_user', { question: ' 어떤 음식이 좋으세요? ', options: [' 한식 ', '일식\n'] }), {
    kind: 'stop', question: '어떤 음식이 좋으세요?', options: ['한식', '일식'],
  });
});

test('처음에는 search_tools와 ask_user만 보이고, 보이는 도구는 목록 순서를 따른다', () => {
  assert.deepEqual(TOOL_DECLARATIONS.map(({ name }) => name), [
    'search_tools', 'get_schedule', 'search_places', 'find_session', 'get_place', 'list_categories', 'ask_user',
  ]);
  assert.deepEqual(ALWAYS_LOADED, ['search_tools', 'ask_user']);
  assert.deepEqual(declarationsFor(new Set(['ask_user', 'get_place', 'search_tools'])).map(({ name }) => name), ['search_tools', 'get_place', 'ask_user']);
  for (const tool of TOOL_DECLARATIONS) assert.ok(!('deferred' in tool) && !('run' in tool), tool.name);
});

const search = (query) => runTool('search_tools', { query });

test('search_tools는 하는 일로 숨은 도구를 찾고, 찾은 이름과 설명을 돌려준다', () => {
  assert.ok(search('식당 찾기').names.includes('search_places'));
  assert.equal(search('세션 발표자').names[0], 'find_session');
  const outcome = search('세션 발표자');
  assert.equal(outcome.kind, 'found');
  assert.deepEqual(outcome.response.tools, outcome.names.map((name) => {
    const { description } = TOOL_DECLARATIONS.find((tool) => tool.name === name);
    return { name, description };
  }));
});

test('search_tools는 많아야 세 개를 찾고, 항상 보이는 도구는 찾지 않으며, 맞는 게 없으면 빈 목록이다', () => {
  assert.equal(search('행사 식당 세션 음식 종류 이름').names.length, 3);
  assert.deepEqual(search('도구 찾기 사용자 선택지').names.filter((name) => ALWAYS_LOADED.includes(name)), []);
  assert.deepEqual(search('zzqx 🙂'), { kind: 'found', names: [], response: { tools: [] } });
  assert.deepEqual(search('get_place').names[0], 'get_place');
});

test('find_session은 제목, 발표자, 트랙에서 대소문자 없이 찾고 발표자가 없으면 빼고 돌려준다', () => {
  const { program } = fixture('schedule.json');
  const byKeyword = (keyword) => runTool('find_session', { keyword });
  const speaker = byKeyword('송영숙');
  assert.equal(speaker.count, 1);
  assert.deepEqual(speaker.response.sessions, program.filter((item) => item.speaker?.includes('송영숙')).map(({ start, end, title, speaker, tracks }) => ({ start, end, title, speaker, tracks })));
  const opening = byKeyword(' 오프닝 ').response.sessions[0];
  assert.deepEqual(opening, { start: '13:00', end: null, title: '오프닝', tracks: program[0].tracks });
  assert.equal(byKeyword('HANDS-ON').count, program.filter((item) => item.tracks.some((track) => track.startsWith('Hands-on'))).length);
  assert.deepEqual(byKeyword('없는발표').response.sessions, []);
});

test('get_place는 이름 일부나 지점을 붙인 이름으로 식당 하나를 찾는다', () => {
  const at = (name) => runTool('get_place', { name });
  assert.deepEqual(names(at('카츠왕')), ['카츠왕 강남직영점']);
  assert.deepEqual(names(at('카츠왕 역삼점')), ['카츠왕 강남직영점']);
  assert.deepEqual(names(at('멘노아지')), ['멘노아지']);
  const outcome = at('멘노아지');
  assert.equal(outcome.count, 1);
  const { notice, collectedAt } = fixture('places-yeoksam.json');
  assert.equal(outcome.response.notice, notice);
  assert.equal(outcome.response.collectedAt, collectedAt);
  assert.deepEqual(Object.keys(outcome.response.places[0]), ['name', 'category', 'address', 'hoursText', 'url']);
  assert.equal(at('없는식당').count, 0);
});

test('list_categories는 스냅샷의 음식 종류를 돌려준다', () => {
  const outcome = runTool('list_categories', {});
  const snapshot = fixture('places-yeoksam.json').places.flatMap((place) => place.category.split(','));
  assert.deepEqual(new Set(outcome.response.categories), new Set(snapshot));
  assert.equal(outcome.count, outcome.response.categories.length);
});

test('잘못된 인자나 없는 도구는 ToolError를 던진다', () => {
  const cases = [
    ['search_places', {}],
    ['search_places', { day: 'sunday' }],
    ['search_places', { day: 'sun', after: '5pm' }],
    ['search_places', { day: 'sun', category: 3 }],
    ['ask_user', { question: '어디로?', options: ['한 곳'] }],
    ['ask_user', { question: '어디로?', options: ['a', 'b', 'c', 'd', 'e'] }],
    ['ask_user', { question: ' ', options: ['a', 'b'] }],
    ['search_tools', { query: '  ' }],
    ['search_tools', {}],
    ['find_session', { keyword: '' }],
    ['get_place', {}],
    ['book_table', {}],
  ];
  for (const [name, args] of cases) assert.throws(() => runTool(name, args), ToolError, JSON.stringify([name, args]));
});
