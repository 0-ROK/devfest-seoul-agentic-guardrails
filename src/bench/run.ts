import { sendMessage } from '../chat.js';
import { ModelUnavailableError, type AgentModel, type Content, type Step, type Stop } from '../domain.js';
import { createSqliteStore } from '../store/sqlite.js';
import type { Case, CaseId } from './cases.js';
import { RULES, grade, ungrounded, type Grades, type Rule } from './grade.js';

export const RUNS_PER_CASE = 3;

// 모델 호출이 실패한 실행(failed)은 채점하지 않고 따로 셉니다. error는 HTTP 429 같은 짧은 원인입니다.
export type RunResult =
  | { kind: 'graded'; case: CaseId; run: number; stop: Stop; steps: Step[]; grades: Grades; ungrounded: string[] }
  | { kind: 'failed'; case: CaseId; run: number; error: string };
export type BenchResult = { version: 1; model: string; startedAt: string; runsPerCase: number; cases: CaseId[]; runs: RunResult[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// 식당 이름을 돌려주는 도구입니다. 답에 나온 식당은 이 도구들의 결과에 있어야 근거가 있습니다.
const PLACE_TOOLS = ['search_places', 'get_place'];

function searchedPlaces(contents: Content[]): string[] {
  return contents.flatMap(({ parts }) => parts.flatMap(({ functionResponse: reply }) => {
    if (!isRecord(reply) || !PLACE_TOOLS.includes(reply.name as string) || !isRecord(reply.response)) return [];
    const { places } = reply.response;
    return Array.isArray(places) ? places.flatMap((place) => (isRecord(place) && typeof place.name === 'string' ? [place.name] : [])) : [];
  }));
}

// 앱과 같은 루프로 한 턴을 돌립니다. 실행마다 새 메모리 저장소와 새 세션을 씁니다.
export async function runCase(model: AgentModel, bench: Case, run: number): Promise<RunResult> {
  const store = createSqliteStore(':memory:');
  const searched = new Set<string>();
  // 도구 결과 본문은 DB에 남지 않으므로, 모델이 받은 contents에서 검색 결과를 메모리에 모읍니다.
  const watched: AgentModel = {
    name: model.name,
    generate(contents, tools) {
      searchedPlaces(contents).forEach((name) => searched.add(name));
      return model.generate(contents, tools);
    },
  };
  try {
    const session = await sendMessage({ store, model: watched }, store.createSession().id, bench.ask);
    if (!session) throw new Error('세션이 사라졌습니다');
    const { stop, steps } = session.turns.at(-1)!;
    const answer = session.messages.at(-1)?.role === 'model' ? session.messages.at(-1)!.text : '';
    const trace = { stop, steps, answer, searched: [...searched] };
    return { kind: 'graded', case: bench.id, run, stop, steps, grades: grade(bench, trace), ungrounded: ungrounded(trace) };
  } catch (err) {
    if (err instanceof ModelUnavailableError) return { kind: 'failed', case: bench.id, run, error: err.detail };
    throw err;
  } finally {
    store.close();
  }
}

// Gemini 무료 등급은 모델마다 분당 15회까지 받습니다.
export const FREE_TIER_RPM = 15;

// 모델 호출을 rpm에 맞춰 띄웁니다. 루프는 그대로 두고 모델 경계에서만 기다립니다.
function paced(model: AgentModel, rpm: number): AgentModel {
  const gapMs = Math.ceil(60_000 / rpm);
  let next = 0;
  return {
    name: model.name,
    async generate(contents, tools) {
      const wait = next - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      next = Date.now() + gapMs;
      return model.generate(contents, tools);
    },
  };
}

// 한 번에 한 실행씩 돌립니다. rpm을 주면 모델 호출을 그 속도 아래로 띄웁니다.
export async function runBench(
  { model, cases, runs = RUNS_PER_CASE, rpm, onRun }: { model: AgentModel; cases: Case[]; runs?: number; rpm?: number; onRun?: (result: RunResult) => void },
): Promise<BenchResult> {
  const result: BenchResult = { version: 1, model: model.name, startedAt: new Date().toISOString(), runsPerCase: runs, cases: cases.map(({ id }) => id), runs: [] };
  const caller = rpm === undefined ? model : paced(model, rpm);
  for (const bench of cases) {
    for (let run = 1; run <= runs; run++) {
      const outcome = await runCase(caller, bench, run);
      result.runs.push(outcome);
      onRun?.(outcome);
    }
  }
  return result;
}

export type Tally = { pass: number; graded: number };
export type Summary = { rules: Record<Rule, Tally>; all: Tally; failed: number };

// 점수는 저장하지 않고 runs에서 셉니다. 해당 없는 규칙과 호출이 실패한 실행은 분모에 넣지 않습니다.
export function summarize(runs: RunResult[]): Summary {
  const rules = Object.fromEntries(RULES.map((rule) => [rule, { pass: 0, graded: 0 }])) as Record<Rule, Tally>;
  const all = { pass: 0, graded: 0 };
  let failed = 0;
  for (const run of runs) {
    if (run.kind === 'failed') {
      failed++;
      continue;
    }
    for (const rule of RULES) {
      const verdict = run.grades[rule];
      if (verdict === null) continue;
      rules[rule].graded++;
      if (verdict) rules[rule].pass++;
    }
    all.graded++;
    if (RULES.every((rule) => run.grades[rule] !== false)) all.pass++;
  }
  return { rules, all, failed };
}
