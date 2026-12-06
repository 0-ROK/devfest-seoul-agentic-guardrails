import { readFileSync } from 'node:fs';
import type { Step, Stop } from '../domain.js';
import type { Case, CaseId } from './cases.js';

// 채점 입력. 마지막 턴의 기록과 답, 그 턴에 모델이 받은 search_places, get_place 결과의 식당 이름입니다.
export type Trace = { stop: Stop; steps: Step[]; answer: string; searched: string[] };

export const RULES = ['tools', 'args', 'grounded', 'calls', 'stop'] as const;
export type Rule = (typeof RULES)[number];
export const RULE_LABELS: Record<Rule, string> = { tools: '도구 선택', args: '인자', grounded: '근거', calls: '효율', stop: '실패' };
// null은 이 케이스에 해당하지 않는 규칙입니다.
export type Grades = Record<Rule, boolean | null>;

const snapshot = JSON.parse(readFileSync(new URL('../../../fixtures/places-yeoksam.json', import.meta.url), 'utf8')) as { places: Array<{ name: string }> };
// 모델은 지점 이름을 줄여 말하므로 이름의 첫 단어가 답에 있으면 그 식당을 말한 것으로 봅니다.
const PLACES = snapshot.places.map(({ name }) => ({ name, brand: name.split(' ')[0] }));

const toolCalls = (steps: Step[]) => steps.filter((step) => step.kind === 'tool');

// 답에 나왔지만 그 턴의 검색 결과에 없는 식당입니다.
export function ungrounded({ answer, searched }: Trace): string[] {
  return PLACES.filter(({ name, brand }) => answer.includes(brand) && !searched.includes(name)).map(({ name }) => name);
}

function argsMatch(expected: Record<string, unknown>, actual: unknown): boolean {
  if (typeof actual !== 'object' || actual === null) return false;
  return Object.entries(expected).every(([key, value]) => (actual as Record<string, unknown>)[key] === value);
}

export function grade({ expect }: Case, trace: Trace): Grades {
  const called = toolCalls(trace.steps).map((step) => step.name);
  const { args } = expect;
  return {
    tools: expect.tools.length === 0 ? called.length === 0 : expect.tools.every((name) => called.includes(name)),
    args: args === undefined
      ? null
      : toolCalls(trace.steps).some((step) => step.name === 'search_places' && argsMatch(args, step.args)),
    grounded: ungrounded(trace).length === 0,
    calls: trace.steps.filter((step) => step.kind === 'model').length <= expect.maxCalls,
    stop: trace.stop !== 'error' && trace.stop !== 'limit',
  };
}

// 찾은 라운드: 기대한 도구를 모두 요청한 모델 호출이 이번 턴의 몇 번째인지입니다. 하나라도 요청하지 않았으면 null입니다.
// 채점 규칙이 아니라 비교용 숫자라서 RULES에 넣지 않고, 결과 파일에 저장하지 않고 보고할 때 셉니다.
export function foundRound(tools: string[], steps: Step[]): number | null {
  const requested = steps.flatMap((step) => (step.kind === 'model' ? [step.name?.split(',') ?? []] : []));
  let round = 0;
  for (const tool of tools) {
    const at = requested.findIndex((names) => names.includes(tool));
    if (at === -1) return null;
    round = Math.max(round, at + 1);
  }
  return round;
}

// 케이스마다 기대하는 도구입니다. 옛 결과 파일도 지금 케이스 정의로 라운드를 셉니다.
export type ExpectedTools = ReadonlyMap<CaseId, string[]>;
export const expectedTools = (cases: Case[]): ExpectedTools => new Map(cases.map(({ id, expect }) => [id, expect.tools]));
