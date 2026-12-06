import { STOPS, type Step } from '../domain.js';
import type { CaseId } from './cases.js';
import { RULES, RULE_LABELS, foundRound, type ExpectedTools } from './grade.js';
import { summarize, type BenchResult, type RunResult, type Tally } from './run.js';

export type Paint = { ok(text: string): string; bad(text: string): string; dim(text: string): string };
export const PLAIN: Paint = { ok: (text) => text, bad: (text) => text, dim: (text) => text };
export const ANSI: Paint = {
  ok: (text) => `\x1b[32m${text}\x1b[0m`,
  bad: (text) => `\x1b[31m${text}\x1b[0m`,
  dim: (text) => `\x1b[2m${text}\x1b[0m`,
};

// 한글과 한자는 터미널에서 두 칸을 차지합니다. 색 코드는 너비가 없습니다.
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/;
const width = (text: string) => Array.from(text.replace(/\x1b\[\d+m/g, '')).reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0);
const pad = (text: string, size: number) => text + ' '.repeat(Math.max(0, size - width(text)));
const padStart = (text: string, size: number) => ' '.repeat(Math.max(0, size - width(text))) + text;

function table(rows: string[][]): string[] {
  const sizes = rows[0].map((_, column) => Math.max(...rows.map((row) => width(row[column]))));
  return rows.map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : pad(cell, sizes[column]))).join('  ').trimEnd());
}

const ratio = ({ pass, graded }: Tally) => `${pass}/${graded}`;
const percent = ({ pass, graded }: Tally) => Math.round((pass / graded) * 100);

function cell(tally: Tally, paint: Paint): string {
  if (tally.graded === 0) return paint.dim('-');
  return (tally.pass === tally.graded ? paint.ok : paint.bad)(ratio(tally));
}

const failedRules = (run: Extract<RunResult, { kind: 'graded' }>) => RULES.filter((rule) => run.grades[rule] === false);

export function describeSteps(steps: Step[]): string {
  const tools = steps.flatMap((step) => (step.kind === 'tool' ? [step.name + (step.name === 'search_places' ? ' ' + JSON.stringify(step.args) : '')] : []));
  return tools.length ? tools.join(' → ') : '도구 없음';
}

// 찾은 라운드를 세는 실행입니다. 지금 케이스 정의에서 기대 도구가 있는 케이스의 채점한 실행만 셉니다.
export type RoundRun = { case: CaseId; run: number; round: number | null };
export function roundsOf(result: BenchResult, expected: ExpectedTools): RoundRun[] {
  return result.runs.flatMap((run) => {
    const tools = expected.get(run.case);
    if (run.kind !== 'graded' || !tools?.length) return [];
    return [{ case: run.case, run: run.run, round: foundRound(tools, run.steps) }];
  });
}

export const ROUND_LABELS = ['1라운드', '2라운드', '3라운드', '4라운드 이상', '못 찾음'] as const;
// counts는 ROUND_LABELS 순서의 실행 수이고, average는 찾은 실행만의 평균입니다.
export type RoundStats = { counts: number[]; runs: number; average: number | null };
export function roundStats(rounds: Array<number | null>): RoundStats {
  const counts = ROUND_LABELS.map(() => 0);
  for (const round of rounds) counts[round === null ? 4 : Math.min(round, 4) - 1]++;
  const found = rounds.filter((round) => round !== null);
  return { counts, runs: rounds.length, average: found.length ? found.reduce((sum, round) => sum + round, 0) / found.length : null };
}
export const caseRounds = (rounds: RoundRun[], id: CaseId) => roundStats(rounds.filter((run) => run.case === id).map(({ round }) => round));

// 입력 토큰 평균입니다. 성공한 모델 호출 가운데 값이 있는 것만 더하고, 실행당은 채점한 실행 수로 나눕니다.
export function inputTokens(result: BenchResult): { perCall: number | null; perRun: number | null } {
  const graded = result.runs.flatMap((run) => (run.kind === 'graded' ? [run] : []));
  const tokens = graded.flatMap((run) => run.steps.flatMap((step) => (step.kind === 'model' && step.ok && step.tokensIn !== null ? [step.tokensIn] : [])));
  const total = tokens.reduce((sum, value) => sum + value, 0);
  return { perCall: tokens.length ? total / tokens.length : null, perRun: graded.length ? total / graded.length : null };
}

export const roundText = (average: number | null) => (average === null ? '-' : average.toFixed(1));
const tokenText = (value: number | null) => (value === null ? '-' : String(Math.round(value)));

function roundReport(result: BenchResult, expected: ExpectedTools, paint: Paint): string[] {
  const rounds = roundsOf(result, expected);
  if (rounds.length === 0) return [];
  const ids = result.cases.filter((id) => rounds.some((run) => run.case === id));
  const runNumbers = Array.from({ length: result.runsPerCase }, (_, i) => i + 1);
  const rows = ids.map((id) => [
    id,
    ...runNumbers.map((number) => {
      const run = rounds.find((item) => item.case === id && item.run === number);
      return run === undefined ? paint.dim('!') : run.round === null ? paint.bad('-') : String(run.round);
    }),
    roundText(caseRounds(rounds, id).average),
  ]);
  const { counts, average } = roundStats(rounds.map(({ round }) => round));
  const tokens = inputTokens(result);
  return [
    '',
    '찾은 라운드',
    ...table([['케이스', ...runNumbers.map((number) => `#${number}`), '평균'], ...rows]),
    `${ROUND_LABELS.map((label, i) => `${label} ${counts[i]}`).join(' · ')} · 평균 ${roundText(average)} (찾은 실행만)`,
    `입력 토큰 평균: 모델 호출당 ${tokenText(tokens.perCall)} · 실행당 ${tokenText(tokens.perRun)}`,
  ];
}

function roundCompare(before: BenchResult, after: BenchResult, expected: ExpectedTools, paint: Paint): string[] {
  const [ra, rb] = [roundsOf(before, expected), roundsOf(after, expected)];
  const [a, b] = [roundStats(ra.map(({ round }) => round)), roundStats(rb.map(({ round }) => round))];
  const lines = ['', ...table([
    ['찾은 라운드', '기준선', '개선 후'],
    ...ROUND_LABELS.map((label, i) => [label, `${a.counts[i]}회`, `${b.counts[i]}회`]),
    ['평균', roundText(a.average), roundText(b.average)],
  ])];
  const ids = [...new Set([...before.cases, ...after.cases])].filter((id) => [...ra, ...rb].some((run) => run.case === id));
  if (ids.length) lines.push('', '케이스별 평균 라운드');
  const idWidth = Math.max(0, ...ids.map((id) => width(id)));
  for (const id of ids) {
    const [x, y] = [caseRounds(ra, id), caseRounds(rb, id)];
    const tone = roundChange(x, y);
    const mark = tone === 'up' ? '  ' + paint.ok('나아짐') : tone === 'down' ? '  ' + paint.bad('나빠짐') : '';
    lines.push(`  ${pad(id, idWidth)}  ${roundText(x.average)} → ${roundText(y.average)}${mark}`);
  }
  const [ta, tb] = [inputTokens(before), inputTokens(after)];
  lines.push('', `입력 토큰 평균: 모델 호출당 ${tokenText(ta.perCall)} → ${tokenText(tb.perCall)} · 실행당 ${tokenText(ta.perRun)} → ${tokenText(tb.perRun)}`);
  return lines;
}

// 라운드는 적을수록 좋습니다. 한쪽에 실행이 없으면 비교하지 않고, 못 찾은 쪽(평균 없음)은 찾은 쪽보다 나쁩니다.
export function roundChange(before: RoundStats, after: RoundStats): 'up' | 'down' | 'same' {
  if (before.runs === 0 || after.runs === 0) return 'same';
  const [x, y] = [before.average ?? Infinity, after.average ?? Infinity];
  return y < x ? 'up' : y > x ? 'down' : 'same';
}

export function formatProgress(run: RunResult, runsPerCase: number, idWidth: number): string {
  const head = `${pad(run.case, idWidth)}  ${run.run}/${runsPerCase}`;
  if (run.kind === 'failed') return `${head}  호출 실패 (${run.error})`;
  const wrong = failedRules(run);
  return `${head}  ${wrong.length ? wrong.map((rule) => RULE_LABELS[rule] + ' ✗').join('  ') : '통과'}`;
}

export function formatReport(result: BenchResult, saved: string | null, expected: ExpectedTools, paint: Paint = PLAIN): string {
  const header = ['케이스', ...RULES.map((rule) => RULE_LABELS[rule]), '통과'];
  const rowOf = (label: string, runs: RunResult[]) => {
    const { rules, all } = summarize(runs);
    return [label, ...RULES.map((rule) => cell(rules[rule], paint)), cell(all, paint)];
  };
  const lines = [
    `${result.model} · 케이스 ${result.cases.length}개 × ${result.runsPerCase}회`,
    '',
    ...table([header, ...result.cases.map((id) => rowOf(id, result.runs.filter((run) => run.case === id))), rowOf('합계', result.runs)]),
    ...roundReport(result, expected, paint),
  ];

  const failed = result.runs.filter((run) => run.kind === 'failed');
  if (failed.length) {
    lines.push('', `호출 실패 ${failed.length}회. 점수에서 뺐습니다.`);
    failed.forEach((run) => lines.push(`  ${run.case} #${run.run}  ${run.error}`));
  }

  const wrong = result.runs.flatMap((run) => (run.kind === 'graded' && failedRules(run).length ? [run] : []));
  if (wrong.length) {
    lines.push('', '틀린 실행');
    for (const run of wrong) {
      const modelCalls = run.steps.filter((step) => step.kind === 'model').length;
      const parts = [
        failedRules(run).map((rule) => RULE_LABELS[rule]).join(', '),
        `stop ${run.stop}`,
        `모델 ${modelCalls}회`,
        describeSteps(run.steps),
        ...(run.ungrounded.length ? [`근거 없는 식당: ${run.ungrounded.join(', ')}`] : []),
      ];
      lines.push(`  ${run.case} #${run.run}  ${parts.join(' · ')}`);
    }
  }

  lines.push('', saved ? `결과: ${saved}` : '케이스를 고르거나 --runs를 바꾼 실행은 결과 파일을 남기지 않습니다.');
  return lines.join('\n');
}

export class ResultError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// bench:compare가 읽는 결과 파일의 경계입니다. 점수를 다시 세는 데 필요한 모양만 확인합니다.
export function parseResult(raw: unknown, file: string): BenchResult {
  const fail = (): never => {
    throw new ResultError(`${file}: npm run bench가 쓴 결과 파일이 아닙니다`);
  };
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.model !== 'string' || typeof raw.startedAt !== 'string') return fail();
  if (typeof raw.runsPerCase !== 'number' || !Array.isArray(raw.cases) || !Array.isArray(raw.runs)) return fail();
  const runOk = (run: unknown) => isRecord(run) && typeof run.case === 'string' && typeof run.run === 'number' && (
    (run.kind === 'failed' && typeof run.error === 'string')
    || (run.kind === 'graded' && STOPS.includes(run.stop as never) && Array.isArray(run.steps) && Array.isArray(run.ungrounded)
      && isRecord(run.grades) && RULES.every((rule) => [true, false, null].includes((run.grades as Record<string, unknown>)[rule] as never))));
  if (!raw.cases.every((id) => typeof id === 'string') || !raw.runs.every(runOk)) return fail();
  return raw as BenchResult;
}

function change(before: Tally, after: Tally, paint: Paint): string {
  if (before.graded === 0 || after.graded === 0) return paint.dim('-');
  const diff = percent(after) - percent(before);
  const text = `${diff > 0 ? '+' : ''}${diff}%p`;
  return diff > 0 ? paint.ok(text) : diff < 0 ? paint.bad(text) : text;
}

const score = (tally: Tally) => (tally.graded === 0 ? '-' : `${ratio(tally)} ${padStart(String(percent(tally)), 3)}%`);

export function formatCompare(
  before: { file: string; result: BenchResult },
  after: { file: string; result: BenchResult },
  expected: ExpectedTools,
  paint: Paint = PLAIN,
): string {
  const lines = table([
    ['기준선', before.file, before.result.model],
    ['개선 후', after.file, after.result.model],
  ]);
  const sameCases = before.result.cases.join() === after.result.cases.join();
  if (!sameCases) lines.push(paint.bad('두 결과의 케이스 목록이 다릅니다. 같은 케이스로 잰 결과끼리 비교하세요.'));
  if (before.result.model !== after.result.model) lines.push(paint.bad('두 결과의 모델이 다릅니다.'));

  const a = summarize(before.result.runs);
  const b = summarize(after.result.runs);
  lines.push('', ...table([
    ['항목', '기준선', '개선 후', '차이'],
    ...RULES.map((rule) => [RULE_LABELS[rule], score(a.rules[rule]), score(b.rules[rule]), change(a.rules[rule], b.rules[rule], paint)]),
    ['호출 실패', `${a.failed}회`, `${b.failed}회`, ''],
  ]));

  const ids = [...new Set([...before.result.cases, ...after.result.cases])];
  const passed = (result: BenchResult, id: CaseId) => summarize(result.runs.filter((run) => run.case === id)).all;
  const changed = ids.flatMap((id) => {
    const [x, y] = [passed(before.result, id), passed(after.result, id)];
    return x.pass === y.pass && x.graded === y.graded ? [] : [{ id, x, y }];
  });
  lines.push('', changed.length ? '바뀐 케이스 (통과한 실행)' : '통과한 실행 수가 바뀐 케이스가 없습니다.');
  const idWidth = Math.max(0, ...changed.map(({ id }) => width(id)));
  for (const { id, x, y } of changed) {
    const worse = x.graded > 0 && y.graded > 0 && y.pass / y.graded < x.pass / x.graded;
    lines.push(`  ${pad(id, idWidth)}  ${ratio(x)} → ${ratio(y)}${worse ? '  ' + paint.bad('나빠짐') : ''}`);
  }
  lines.push(...roundCompare(before.result, after.result, expected, paint));
  return lines.join('\n');
}
