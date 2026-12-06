import { STOPS, type Step } from '../domain.js';
import type { CaseId } from './cases.js';
import { RULES, RULE_LABELS } from './grade.js';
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

export function formatProgress(run: RunResult, runsPerCase: number, idWidth: number): string {
  const head = `${pad(run.case, idWidth)}  ${run.run}/${runsPerCase}`;
  if (run.kind === 'failed') return `${head}  호출 실패 (${run.error})`;
  const wrong = failedRules(run);
  return `${head}  ${wrong.length ? wrong.map((rule) => RULE_LABELS[rule] + ' ✗').join('  ') : '통과'}`;
}

export function formatReport(result: BenchResult, saved: string | null, paint: Paint = PLAIN): string {
  const header = ['케이스', ...RULES.map((rule) => RULE_LABELS[rule]), '통과'];
  const rowOf = (label: string, runs: RunResult[]) => {
    const { rules, all } = summarize(runs);
    return [label, ...RULES.map((rule) => cell(rules[rule], paint)), cell(all, paint)];
  };
  const lines = [
    `${result.model} · 케이스 ${result.cases.length}개 × ${result.runsPerCase}회`,
    '',
    ...table([header, ...result.cases.map((id) => rowOf(id, result.runs.filter((run) => run.case === id))), rowOf('합계', result.runs)]),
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
  return lines.join('\n');
}
