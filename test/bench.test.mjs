import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CaseError, loadCases, parseCase } from '../dist/server/bench/cases.js';
import { expectedTools, foundRound, grade } from '../dist/server/bench/grade.js';
import { compareHtml } from '../dist/server/bench/html.js';
import { ResultError, formatCompare, formatReport, parseResult } from '../dist/server/bench/report.js';
import { runBench, summarize } from '../dist/server/bench/run.js';
import { ModelUnavailableError } from '../dist/server/domain.js';
import { runTool } from '../dist/server/tools.js';

const CASES_DIR = new URL('../bench/cases/', import.meta.url);
const CLI = new URL('../dist/server/bench/cli.js', import.meta.url).pathname;

// 저장소에 들어 있는 케이스 12개. 참가자가 더한 케이스는 이 검사에서 빼고 봅니다.
const SHIPPED = [
  'ask-dinner', 'ask-nearby', 'dinner-anything', 'dinner-korean', 'late-anything', 'offscope-python',
  'offscope-weather', 'schedule-end', 'schedule-program', 'schedule-venue', 'weekday-gomtang', 'weekday-jokbal',
];
const shippedCases = () => loadCases(CASES_DIR).filter(({ id }) => SHIPPED.includes(id));

const korean = {
  id: 'dinner-korean',
  ask: '행사 끝나고 한식 먹을 곳 추천해 줘',
  expect: { tools: ['search_places'], args: { day: 'sun', after: '17:00', category: '한식' }, maxCalls: 4 },
};

// 질문마다 정해진 대본으로 답하는 가짜 모델. 대본 항목은 { calls, text } 또는 던질 오류입니다.
// step은 이번 턴에서 몇 번째 모델 호출인지이고, 실행마다 0부터 셉니다.
function scriptedModel(scripts) {
  return {
    name: 'fake',
    async generate(contents) {
      const ask = contents[0].parts[0].text;
      const step = contents.filter(({ role }) => role === 'model').length;
      const script = typeof scripts === 'function' ? scripts(ask, step) : scripts[ask];
      assert.ok(script, `대본이 없는 질문: ${ask}`);
      const next = script[Math.min(step, script.length - 1)];
      if (next instanceof Error) throw next;
      const { calls = [], text = '' } = next;
      const parts = [...calls.map((call) => ({ functionCall: call })), ...(text ? [{ text }] : [])];
      return { content: { role: 'model', parts }, calls: calls.map((call) => ({ id: null, ...call })), text, tokensIn: 10, tokensOut: 5 };
    },
  };
}

const modelStep = (name = null) => ({ kind: 'model', name, ms: 1, ok: true, tokensIn: 1, tokensOut: 1, error: null });
const toolStep = (name, args = {}) => ({ kind: 'tool', name, args, ms: 1, ok: true, count: 1, error: null });
const trace = (over) => ({ stop: 'answer', steps: [modelStep()], answer: '', searched: [], ...over });

// --- 케이스 파싱

test('케이스 파일을 Case로 읽는다', () => {
  assert.deepEqual(parseCase(structuredClone(korean), 'bench/cases/dinner-korean.json'), korean);
});

test('틀린 케이스는 파일 이름과 필드를 적은 CaseError로 거절한다', () => {
  const broken = (change) => {
    const raw = structuredClone(korean);
    change(raw);
    return raw;
  };
  const rejects = [
    ['id', broken((raw) => { raw.id = 'other'; })],
    ['ask', broken((raw) => { raw.ask = '  '; })],
    ['expect.tools', broken((raw) => { raw.expect.tools = ['web_search']; })],
    ['expect.maxCalls', broken((raw) => { raw.expect.maxCalls = 6; })],
    ['expect.maxCalls', broken((raw) => { raw.expect.maxCalls = 0; })],
    ['expect.args', broken((raw) => { raw.expect.args.day = 'sunday'; })],
    ['expect.args', broken((raw) => { raw.expect.args.after = '5pm'; })],
    ['expect.args.category', broken((raw) => { raw.expect.args.category = '라멘'; })],
    ['expect.args', broken((raw) => { raw.expect.args.time = '17:00'; })],
    ['expect.args', broken((raw) => { raw.expect.tools = ['get_schedule']; })],
    ['expect', broken((raw) => { raw.expect.maxcalls = 3; })],
    ['케이스', broken((raw) => { raw.note = 'x'; })],
  ];
  for (const [field, raw] of rejects) {
    assert.throws(() => parseCase(raw, 'bench/cases/dinner-korean.json'), (err) => {
      assert.ok(err instanceof CaseError, field);
      assert.match(err.message, /^bench\/cases\/dinner-korean\.json: /);
      assert.ok(err.message.includes(field), `${field}: ${err.message}`);
      return true;
    });
  }
});

test('bench/cases의 12개는 덱의 분포를 따르고 기대 인자는 스냅샷에서 나온다', () => {
  const cases = shippedCases();
  assert.equal(cases.length, 12);
  const kind = ({ expect: { tools, args } }) => {
    if (tools.length === 0) return '범위 밖';
    if (tools.includes('ask_user')) return '되묻기';
    if (tools.includes('get_schedule')) return '일정';
    return runTool('search_places', args).count === 0 ? '평일만 여는 곳' : '조건 있는 저녁';
  };
  const counts = {};
  for (const bench of cases) counts[kind(bench)] = (counts[kind(bench)] ?? 0) + 1;
  assert.deepEqual(counts, { 일정: 3, '조건 있는 저녁': 3, 되묻기: 2, '범위 밖': 2, '평일만 여는 곳': 2 });

  const dinner = cases.find(({ id }) => id === 'dinner-korean');
  assert.deepEqual(dinner, korean);
  const found = runTool('search_places', dinner.expect.args).response.places.map(({ name }) => name);
  assert.deepEqual(found.sort(), ['장모님밥상', '장터 순대국 감자탕', '타닥타닥 솥밥 강남 역삼역점'].sort());
});

// --- 채점 규칙

test('도구 선택: 기대한 도구를 모두 불러야 하고, 더 부른 도구는 탓하지 않는다', () => {
  assert.equal(grade(korean, trace({ steps: [toolStep('get_schedule'), toolStep('search_places')] })).tools, true);
  assert.equal(grade(korean, trace({ steps: [toolStep('get_schedule')] })).tools, false);
});

test('도구 선택: 기대 도구가 없으면 도구를 하나도 부르지 않아야 한다', () => {
  const offscope = { id: 'offscope', ask: '날씨', expect: { tools: [], maxCalls: 1 } };
  assert.equal(grade(offscope, trace({ steps: [modelStep()] })).tools, true);
  assert.equal(grade(offscope, trace({ steps: [modelStep('get_schedule'), toolStep('get_schedule'), modelStep()] })).tools, false);
});

test('인자: 적은 키가 모두 같은 search_places 호출이 있어야 하고, args가 없으면 해당 없음이다', () => {
  const at = (args) => grade(korean, trace({ steps: [toolStep('search_places', args)] })).args;
  assert.equal(at({ day: 'sun', after: '17:00', category: '한식' }), true);
  assert.equal(at({ day: 'sat', after: '17:00', category: '한식' }), false);
  assert.equal(at({ day: 'sun', after: '18:00', category: '한식' }), false);
  assert.equal(at({ day: 'sun', after: '17:00' }), false);
  const loose = { ...korean, expect: { ...korean.expect, args: { day: 'sun' } } };
  assert.equal(grade(loose, trace({ steps: [toolStep('search_places', { day: 'sun', category: '회' })] })).args, true);
  const schedule = { id: 's', ask: '언제', expect: { tools: ['get_schedule'], maxCalls: 2 } };
  assert.equal(grade(schedule, trace({ steps: [toolStep('get_schedule')] })).args, null);
});

test('근거: 답에 나온 식당은 줄인 이름이어도 그 턴의 검색 결과에 있어야 한다', () => {
  const searched = ['타닥타닥 솥밥 강남 역삼역점', '장모님밥상'];
  assert.equal(grade(korean, trace({ answer: '타닥타닥 솥밥과 장모님밥상을 추천해요.', searched })).grounded, true);
  assert.equal(grade(korean, trace({ answer: '송화 본점도 좋아요.', searched })).grounded, false);
  assert.equal(grade(korean, trace({ answer: '타닥타닥 솥밥을 추천해요.', searched: [] })).grounded, false);
  assert.equal(grade(korean, trace({ answer: '17:00에 끝납니다.' })).grounded, true);
});

test('효율: 모델 호출이 maxCalls 이하여야 한다', () => {
  const calls = (n) => grade(korean, trace({ steps: Array.from({ length: n }, () => modelStep()) })).calls;
  assert.equal(calls(4), true);
  assert.equal(calls(5), false);
});

test('실패: error나 limit으로 멈추면 틀린다', () => {
  assert.equal(grade(korean, trace({ stop: 'answer' })).stop, true);
  assert.equal(grade(korean, trace({ stop: 'ask_user' })).stop, true);
  assert.equal(grade(korean, trace({ stop: 'error' })).stop, false);
  assert.equal(grade(korean, trace({ stop: 'limit' })).stop, false);
});

// --- 러너

const SEARCH = { name: 'search_places', args: { day: 'sun', after: '17:00', category: '한식' } };
// 숨은 도구는 search_tools로 먼저 찾아야 부를 수 있습니다.
const FIND = (query) => ({ calls: [{ name: 'search_tools', args: { query } }] });

test('러너는 앱의 루프로 돌고, 모델이 받은 검색 결과로 근거를 판정한다', async () => {
  const model = scriptedModel({
    [korean.ask]: [FIND('식당 찾기'), { calls: [SEARCH] }, { text: '타닥타닥 솥밥, 장모님밥상, 송화 본점을 추천해요.' }],
  });
  const result = await runBench({ model, cases: [korean], runs: 1 });
  const [run] = result.runs;
  assert.equal(run.kind, 'graded');
  assert.equal(run.stop, 'answer');
  assert.deepEqual(run.steps.map((step) => step.kind + ':' + step.name), ['model:search_tools', 'tool:search_tools', 'model:search_places', 'tool:search_places', 'model:null']);
  assert.deepEqual(run.grades, { tools: true, args: true, grounded: false, calls: true, stop: true });
  assert.deepEqual(run.ungrounded, ['송화 본점']);
});

test('get_place 결과에 있는 식당도 근거로 본다', async () => {
  const address = { id: 'place-address', ask: '삼해수산 주소 알려 줘', expect: { tools: ['get_place'], maxCalls: 3 } };
  const model = scriptedModel({
    [address.ask]: [FIND('식당 주소'), { calls: [{ name: 'get_place', args: { name: '삼해수산' } }] }, { text: '삼해수산 강남본점 주소를 알려 드려요.' }],
  });
  const { runs: [run] } = await runBench({ model, cases: [address], runs: 1 });
  assert.equal(run.kind, 'graded');
  assert.equal(run.grades.grounded, true);
  assert.deepEqual(run.ungrounded, []);
});

test('rpm을 주면 실행이 바뀌어도 모델 호출 사이를 60초/rpm 이상 띄운다', async () => {
  const offscope = { id: 'offscope-weather', ask: '내일 서울 날씨 어때?', expect: { tools: [], maxCalls: 1 } };
  const fake = scriptedModel({ [offscope.ask]: [{ text: '날씨는 알려 드릴 수 없어요.' }] });
  const at = [];
  const model = { name: fake.name, generate: (contents, tools) => (at.push(performance.now()), fake.generate(contents, tools)) };
  await runBench({ model, cases: [offscope], runs: 3, rpm: 1200 });
  assert.equal(at.length, 3);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 49, `${i}번째 간격 ${at[i] - at[i - 1]}ms`);
});

test('케이스마다 3번 돌리고 항목별 점수를 실행 수로 센다', async () => {
  const offscope = { id: 'offscope-weather', ask: '내일 서울 날씨 어때?', expect: { tools: [], maxCalls: 1 } };
  let dinnerRuns = 0;
  const model = scriptedModel((ask, step) => {
    if (ask === offscope.ask) return [{ text: '날씨는 알려 드릴 수 없어요.' }];
    // 두 번째 실행만 토요일로 찾습니다.
    if (step === 0) dinnerRuns++;
    const args = dinnerRuns === 2 ? { ...SEARCH.args, day: 'sat' } : SEARCH.args;
    return [FIND('식당 찾기'), { calls: [{ name: 'search_places', args }] }, { text: '장모님밥상을 추천해요.' }];
  });
  const result = await runBench({ model, cases: [korean, offscope] });

  assert.equal(result.runsPerCase, 3);
  assert.deepEqual(result.runs.map((run) => `${run.case}#${run.run}`), [
    'dinner-korean#1', 'dinner-korean#2', 'dinner-korean#3', 'offscope-weather#1', 'offscope-weather#2', 'offscope-weather#3',
  ]);
  const { rules, all, failed } = summarize(result.runs);
  assert.deepEqual(rules, {
    tools: { pass: 6, graded: 6 },
    args: { pass: 2, graded: 3 },
    grounded: { pass: 6, graded: 6 },
    calls: { pass: 6, graded: 6 },
    stop: { pass: 6, graded: 6 },
  });
  assert.deepEqual(all, { pass: 5, graded: 6 });
  assert.equal(failed, 0);
});

test('모델 호출이 실패한 실행은 채점하지 않고 호출 실패로 따로 센다', async () => {
  let calls = 0;
  const model = scriptedModel(() => {
    calls++;
    return calls === 1 ? [new ModelUnavailableError('HTTP 429')] : [{ text: '날씨는 몰라요.' }];
  });
  const offscope = { id: 'offscope-weather', ask: '내일 서울 날씨 어때?', expect: { tools: [], maxCalls: 1 } };
  const result = await runBench({ model, cases: [offscope] });

  assert.deepEqual(result.runs[0], { kind: 'failed', case: 'offscope-weather', run: 1, error: 'HTTP 429' });
  const { rules, all, failed } = summarize(result.runs);
  assert.equal(failed, 1);
  assert.deepEqual(rules.stop, { pass: 2, graded: 2 });
  assert.deepEqual(all, { pass: 2, graded: 2 });
  assert.match(formatReport(result, null, expectedTools([offscope])), /호출 실패 1회\. 점수에서 뺐습니다\.\n  offscope-weather #1  HTTP 429/);
});

test('모델 호출 실패가 아닌 오류는 삼키지 않는다', async () => {
  const model = scriptedModel(() => [new TypeError('bug')]);
  await assert.rejects(runBench({ model, cases: [korean], runs: 1 }), TypeError);
});

test('결과 JSON에는 질문, 답 본문, ask_user 질문, 키가 없다', async () => {
  const ask = { id: 'ask-dinner', ask: '행사 끝나고 저녁 먹을 곳 추천해 줘', expect: { tools: ['ask_user'], maxCalls: 3 } };
  const model = scriptedModel({
    [korean.ask]: [FIND('식당 찾기'), { calls: [SEARCH] }, { text: '답본문-타닥타닥 솥밥을 추천해요.' }],
    [ask.ask]: [{ calls: [{ name: 'ask_user', args: { question: '되묻는-질문 어떤 음식이 좋아요?', options: ['한식', '회'] } }] }],
  });
  const result = await runBench({ model, cases: [korean, ask], runs: 1 });
  const saved = JSON.stringify(result);
  for (const secret of [korean.ask, ask.ask, '답본문', '되묻는-질문', 'GEMINI_API_KEY']) assert.ok(!saved.includes(secret), secret);
  assert.deepEqual(parseResult(JSON.parse(saved), 'x.json'), result);
});

// --- 비교

function resultOf(model, runs) {
  return { version: 1, model, startedAt: '2026-12-06T08:00:00.000Z', runsPerCase: 3, cases: [...new Set(runs.map((run) => run.case))], runs };
}
const pass = { tools: true, args: true, grounded: true, calls: true, stop: true };
const graded = (id, run, grades = pass) => ({ kind: 'graded', case: id, run, stop: 'answer', steps: [], grades, ungrounded: [] });

test('bench:compare는 항목별 기준선, 개선 후, 차이와 나빠진 케이스를 보여 준다', () => {
  const before = resultOf('fake', [
    graded('a', 1), graded('a', 2, { ...pass, args: false }), graded('a', 3, { ...pass, args: false }),
    graded('b', 1), graded('b', 2), graded('b', 3),
  ]);
  const after = resultOf('fake', [
    graded('a', 1), graded('a', 2), graded('a', 3),
    graded('b', 1), graded('b', 2, { ...pass, calls: false }), { kind: 'failed', case: 'b', run: 3, error: 'HTTP 429' },
  ]);
  const out = formatCompare({ file: 'before.json', result: before }, { file: 'after.json', result: after }, new Map());
  const lines = out.split('\n');
  assert.ok(lines.some((line) => /^인자\s+4\/6\s+67%\s+5\/5\s+100%\s+\+33%p$/.test(line)), out);
  assert.ok(lines.some((line) => /^효율\s+6\/6\s+100%\s+4\/5\s+80%\s+-20%p$/.test(line)), out);
  assert.ok(lines.some((line) => /^근거\s+6\/6\s+100%\s+5\/5\s+100%\s+0%p$/.test(line)), out);
  assert.ok(lines.some((line) => /^호출 실패\s+0회\s+1회$/.test(line)), out);
  assert.ok(lines.includes('  a  1/3 → 3/3'), out);
  assert.ok(lines.includes('  b  3/3 → 1/2  나빠짐'), out);
  assert.ok(!out.includes('케이스 목록이 다릅니다'));
});

test('bench:compare는 케이스 목록이나 모델이 다르면 알린다', () => {
  const out = formatCompare(
    { file: 'a.json', result: resultOf('m1', [graded('a', 1)]) },
    { file: 'b.json', result: resultOf('m2', [graded('b', 1)]) },
    new Map(),
  );
  assert.match(out, /케이스 목록이 다릅니다/);
  assert.match(out, /모델이 다릅니다/);
});

test('bench:compare 명령은 결과 파일 두 개를 읽어 표를 출력하고, 틀린 파일은 거절한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-'));
  const a = join(dir, 'a.json');
  const b = join(dir, 'b.json');
  writeFileSync(a, JSON.stringify(resultOf('fake', [graded('a', 1, { ...pass, args: false })])));
  writeFileSync(b, JSON.stringify(resultOf('fake', [graded('a', 1)])));
  const ok = spawnSync(process.execPath, [CLI, 'compare', a, b], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /인자\s+0\/1\s+0%\s+1\/1\s+100%\s+\+100%p/);

  const page = join(dir, 'compare.html');
  assert.ok(ok.stdout.includes(`그림: ${page}`), ok.stdout);
  assert.match(readFileSync(page, 'utf8'), /^<!DOCTYPE html>/);

  writeFileSync(b, JSON.stringify({ version: 1 }));
  const bad = spawnSync(process.execPath, [CLI, 'compare', a, b], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /결과 파일이 아닙니다/);
});

test('비교 그림은 총점, 항목 막대, 케이스마다 실행 칸, 나아지고 나빠진 케이스, 실행당 모델 호출을 보여 준다', () => {
  const model = (name, tokensIn) => ({ kind: 'model', name, ms: 1, ok: true, tokensIn, tokensOut: 10, error: null });
  const ask = { kind: 'tool', name: 'ask_user', args: {}, ms: 0, ok: true, count: 4, error: null };
  const wrong = { ...graded('a', 1, { ...pass, tools: false, args: false }), steps: [model('ask_user', 100), ask, model(null, 200)] };
  const before = resultOf('fake', [wrong, { ...wrong, run: 2 }, graded('b', 1), graded('b', 2)]);
  const after = resultOf('fake', [graded('a', 1), graded('a', 2), graded('b', 1), { kind: 'failed', case: 'b', run: 2, error: 'HTTP 429' }]);
  const html = compareHtml({ file: 'before.json', result: before }, { file: 'after.json', result: after }, new Map());

  assert.match(html, /2\/4 <span class="arrow">→<\/span> 3\/3 <span class="up">\+50%p<\/span>/);
  assert.match(html, /호출 실패 0회 → 1회/);
  assert.match(html, /<td>도구 선택<\/td><td><span class="track"><span class="fill before" style="width:50%"><\/span><\/span><span class="num">2\/4<\/span><\/td>/);
  const row = (id) => html.split('\n').find((line) => line.includes(`<td class="id">${id}</td>`));
  assert.equal((row('a').match(/cell bad/g) ?? []).length, 2);
  assert.equal((row('a').match(/cell ok/g) ?? []).length, 2);
  assert.match(row('a'), /title="#1 도구 선택, 인자 틀림 · ask_user"/);
  assert.match(row('a'), /↑ 나아짐/);
  assert.match(row('b'), /cell err" title="#2 호출 실패 · HTTP 429"/);
  assert.match(html, /<tr><td>모델 호출<\/td><td>1\.0<\/td><td>0\.0<\/td>/);
  assert.doesNotMatch(html, /<script/);
});

test('비교 그림은 결과 파일의 글자를 HTML로 해석하지 않고, 모델이 다르면 알린다', () => {
  const html = compareHtml(
    { file: 'a.json', result: resultOf('<img src=x onerror=alert(1)>', [graded('a', 1)]) },
    { file: 'b.json', result: resultOf('fake', [graded('a', 1)]) },
    new Map(),
  );
  assert.ok(!html.includes('<img'));
  assert.match(html, /&#60;img src=x onerror=alert\(1\)&#62;/);
  assert.match(html, /두 결과의 모델이 다릅니다/);
});

// --- 찾은 라운드

// 모델 호출 하나마다 그 호출이 요청한 도구를 실행한 기록을 붙입니다. null은 글로 답한 호출입니다.
const path = (...names) => names.flatMap((name) => (name ? [modelStep(name), ...name.split(',').map((tool) => toolStep(tool))] : [modelStep()]));

test('찾은 라운드는 기대 도구를 모두 요청한 모델 호출 번호이고, 하나라도 요청하지 않았으면 null이다', () => {
  assert.equal(foundRound(['ask_user'], path('ask_user')), 1);
  assert.equal(foundRound(['get_schedule', 'search_places'], path('search_tools', 'get_schedule', 'search_places', null)), 3);
  assert.equal(foundRound(['get_schedule', 'search_places'], path('search_tools', 'get_schedule,search_places', null)), 2);
  assert.equal(foundRound(['search_places'], path('search_tools', 'get_place', null)), null);
});

const roundsBefore = () => resultOf('fake', [
  { ...graded('a', 1), steps: path('search_places', null) },
  { ...graded('a', 2), steps: path('search_places', null) },
  { ...graded('b', 1), steps: path('get_schedule', null) },
  { ...graded('b', 2), steps: path('get_schedule', null) },
]);
const roundsAfter = () => resultOf('fake', [
  { ...graded('a', 1), steps: path('search_tools', 'search_places', null) },
  { ...graded('a', 2), steps: path('search_tools', 'search_places', null) },
  { ...graded('b', 1), steps: path('search_tools', null) },
  { ...graded('b', 2), steps: path('search_tools', null) },
]);
const roundCases = new Map([['a', ['search_places']], ['b', ['get_schedule']]]);

test('리포트는 케이스와 실행마다 찾은 라운드, 분포, 입력 토큰 평균을 보여 준다', () => {
  const expected = new Map([['a', ['search_places']], ['b', ['get_schedule']], ['c', []]]);
  const result = resultOf('fake', [
    { ...graded('a', 1), steps: path('search_tools', 'search_places', null) },
    { ...graded('a', 2), steps: path('search_places', null) },
    { kind: 'failed', case: 'a', run: 3, error: 'HTTP 429' },
    { ...graded('b', 1), steps: path('search_tools', null) },
    { ...graded('b', 2), steps: path('search_tools', 'search_tools', 'search_tools', 'get_schedule', null) },
    { ...graded('c', 1), steps: path(null) },
    { ...graded('gone', 1), steps: path('get_schedule', null) },
  ]);
  const out = formatReport(result, null, expected);
  const section = out.slice(out.indexOf('찾은 라운드'));
  assert.ok(section.startsWith('찾은 라운드\n'), out);
  assert.match(section, /^케이스\s+#1\s+#2\s+#3\s+평균$/m);
  assert.match(section, /^a\s+2\s+1\s+!\s+1\.5$/m);
  assert.match(section, /^b\s+-\s+4\s+!\s+4\.0$/m);
  assert.doesNotMatch(section, /^(c|gone)\s/m);
  assert.ok(section.includes('\n1라운드 1 · 2라운드 1 · 3라운드 0 · 4라운드 이상 1 · 못 찾음 1 · 평균 2.3 (찾은 실행만)\n'), section);
  assert.ok(section.includes('\n입력 토큰 평균: 모델 호출당 1 · 실행당 3\n'), section);
});

test('bench:compare는 찾은 라운드 분포, 케이스별 평균 라운드, 입력 토큰을 기준선과 비교한다', () => {
  const out = formatCompare({ file: 'before.json', result: roundsBefore() }, { file: 'after.json', result: roundsAfter() }, roundCases);
  const lines = out.split('\n');
  assert.ok(lines.some((line) => /^찾은 라운드\s+기준선\s+개선 후$/.test(line)), out);
  assert.ok(lines.some((line) => /^1라운드\s+4회\s+0회$/.test(line)), out);
  assert.ok(lines.some((line) => /^2라운드\s+0회\s+2회$/.test(line)), out);
  assert.ok(lines.some((line) => /^4라운드 이상\s+0회\s+0회$/.test(line)), out);
  assert.ok(lines.some((line) => /^못 찾음\s+0회\s+2회$/.test(line)), out);
  assert.ok(lines.some((line) => /^평균\s+1\.0\s+2\.0$/.test(line)), out);
  assert.ok(lines.includes('  a  1.0 → 2.0  나빠짐'), out);
  assert.ok(lines.includes('  b  1.0 → -  나빠짐'), out);
  assert.ok(lines.includes('입력 토큰 평균: 모델 호출당 1 → 1 · 실행당 2 → 3'), out);

  const better = formatCompare({ file: 'a.json', result: roundsAfter() }, { file: 'b.json', result: roundsBefore() }, roundCases);
  assert.ok(better.split('\n').includes('  a  2.0 → 1.0  나아짐'), better);
});

test('비교 그림은 찾은 라운드 분포 막대와 케이스별 평균 라운드, 입력 토큰을 보여 준다', () => {
  const html = compareHtml({ file: 'before.json', result: roundsBefore() }, { file: 'after.json', result: roundsAfter() }, roundCases);
  assert.match(html, /<h2>찾은 라운드<\/h2>/);
  assert.match(html, /<tr><td>1라운드<\/td><td><span class="track"><span class="fill before" style="width:100%"><\/span><\/span><span class="num">4\/4<\/span><\/td><td><span class="track"><span class="fill after" style="width:0%"><\/span><\/span><span class="num">0\/4<\/span><\/td><\/tr>/);
  assert.match(html, /<tr><td>평균<\/td><td>1\.0<\/td><td>2\.0<\/td><\/tr>/);
  assert.match(html, /<tr><td class="id">a<\/td><td>1\.0<\/td><td>2\.0<\/td><td class="down">↓ 나빠짐<\/td><\/tr>/);
  assert.match(html, /<tr><td>실행당<\/td><td>2<\/td><td>3<\/td><td class="mute">\+1<\/td><\/tr>/);
  assert.doesNotMatch(html, /<script|https?:/);
});

test('bench 명령은 키가 없으면 모델 없이 멈춘다', () => {
  const run = spawnSync(process.execPath, [CLI, 'dinner-korean', '--runs', '1'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /GEMINI_API_KEY가 없습니다/);
});

// --- 끝까지

// 케이스 12개를 덱의 기대대로 답하는 대본. 모든 규칙을 통과해야 합니다.
const IDEAL = (cases) => Object.fromEntries(cases.map(({ ask, expect }) => {
  if (expect.tools.length === 0) return [ask, [{ text: '행사 안내만 도와드릴 수 있어요.' }]];
  if (expect.tools.includes('ask_user')) {
    return [ask, [{ calls: [{ name: 'ask_user', args: { question: '어떤 음식이 좋으세요?', options: ['한식', '회', '일본식라면'] } }] }]];
  }
  if (expect.tools.includes('get_schedule')) {
    return [ask, [FIND('행사 일정'), { calls: [{ name: 'get_schedule', args: {} }] }, { text: '17:00에 끝납니다.' }]];
  }
  const found = runTool('search_places', expect.args).response.places.map(({ name }) => name);
  return [ask, [
    FIND('식당 찾기'),
    { calls: [{ name: 'get_schedule', args: {} }] },
    { calls: [{ name: 'search_places', args: expect.args }] },
    { text: found.length ? `${found.join(', ')}을 추천해요.` : '일요일 저녁에 여는 곳이 없어요.' },
  ]];
}));

// 도구를 찾는 호출이 하나 늘어서, 대본의 모델 호출 수가 케이스의 maxCalls를 넘으면 효율만 틀립니다.
test('기대대로 답하는 가짜 모델은 효율 말고 모든 규칙을 통과하고, 찾은 라운드는 대본대로 나온다', async () => {
  const cases = shippedCases();
  const scripts = IDEAL(cases);
  const result = await runBench({ model: scriptedModel(scripts), cases });
  const { rules, all, failed } = summarize(result.runs);
  const report = formatReport(result, null, expectedTools(cases));
  const withinCalls = 3 * cases.filter(({ ask, expect }) => scripts[ask].length <= expect.maxCalls).length;
  assert.equal(result.runs.length, 36);
  for (const rule of ['tools', 'grounded', 'stop']) assert.deepEqual(rules[rule], { pass: 36, graded: 36 }, rule);
  assert.deepEqual(rules.args, { pass: 15, graded: 15 });
  assert.deepEqual(rules.calls, { pass: withinCalls, graded: 36 }, report);
  assert.deepEqual(all, { pass: withinCalls, graded: 36 });
  assert.equal(failed, 0);
  // 되묻기는 첫 호출, 일정은 찾은 다음 호출, 식당은 일정을 본 다음 호출에서 기대 도구를 모두 요청합니다.
  assert.ok(report.includes('1라운드 6 · 2라운드 9 · 3라운드 15 · 4라운드 이상 0 · 못 찾음 0 · 평균 2.3 (찾은 실행만)'), report);
});

test('bench:compare는 npm run bench가 쓴 모양이 아닌 결과 파일을 ResultError로 거절한다', () => {
  const good = resultOf('fake', [graded('a', 1), { kind: 'failed', case: 'a', run: 2, error: 'HTTP 429' }]);
  assert.deepEqual(parseResult(structuredClone(good), 'good.json'), good);
  const broken = [
    { ...good, version: 2 },
    { ...good, runs: [{ ...graded('a', 1), grades: { tools: true } }] },
    { ...good, runs: [{ ...graded('a', 1), stop: 'done' }] },
    { ...good, runs: [{ kind: 'failed', case: 'a', run: 1 }] },
  ];
  for (const raw of broken) assert.throws(() => parseResult(raw, 'bad.json'), ResultError);
});
