import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { TOOL_DECLARATIONS, ToolError, runTool } from '../dist/server/tools.js';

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

test('잘못된 인자나 없는 도구는 ToolError를 던진다', () => {
  const cases = [
    ['search_places', {}],
    ['search_places', { day: 'sunday' }],
    ['search_places', { day: 'sun', after: '5pm' }],
    ['search_places', { day: 'sun', category: 3 }],
    ['ask_user', { question: '어디로?', options: ['한 곳'] }],
    ['ask_user', { question: '어디로?', options: ['a', 'b', 'c', 'd', 'e'] }],
    ['ask_user', { question: ' ', options: ['a', 'b'] }],
    ['book_table', {}],
  ];
  for (const [name, args] of cases) assert.throws(() => runTool(name, args), ToolError, JSON.stringify([name, args]));
});
