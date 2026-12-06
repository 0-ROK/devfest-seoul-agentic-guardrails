import { readFileSync } from 'node:fs';
import type { ToolDeclaration } from './domain.js';

// run이 잘못된 인자를 받으면 던집니다. 루프는 이 오류로 턴을 stop = error로 끝냅니다.
export class ToolError extends Error {}

export type Outcome =
  | { kind: 'result'; count: number; response: Record<string, unknown> }
  | { kind: 'stop'; question: string; options: string[] };

// logArgs는 모델이 보낸 인자에서 실행 기록에 남길 것만 고릅니다. 없으면 그대로 남깁니다.
type Tool = ToolDeclaration & { run(args: unknown): Outcome; logArgs?(args: unknown): unknown };

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
type Day = (typeof DAYS)[number];
type Place = {
  name: string;
  category: string;
  address: string;
  hours: Array<{ days: Day[]; open: string; close: string }>;
  breaks: Array<{ days: Day[]; start: string; end: string }>;
  lastOrder: string | null;
  hoursText: string;
  url: string;
};

const fixture = (file: string): unknown => JSON.parse(readFileSync(new URL('../../fixtures/' + file, import.meta.url), 'utf8'));
const schedule = fixture('schedule.json') as { status: string; event: unknown; program: unknown[] };
const snapshot = fixture('places-yeoksam.json') as { notice: string; collectedAt: string; places: Place[] };
export const CATEGORIES = [...new Set(snapshot.places.flatMap((place) => place.category.split(',')))];

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MINUTES = 24 * 60;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
// open보다 이르거나 같은 시각은 자정을 넘긴 시각입니다.
const fromOpen = (open: number, time: number) => (time <= open ? time + DAY_MINUTES : time);

function openOn(place: Place, day: Day, time: number): boolean {
  const lastOrder = place.lastOrder === null ? null : minutes(place.lastOrder);
  const inHours = place.hours.some((hours) => {
    if (!hours.days.includes(day)) return false;
    const open = minutes(hours.open);
    return open <= time && time < fromOpen(open, minutes(hours.close)) && (lastOrder === null || time <= fromOpen(open, lastOrder));
  });
  return inHours && !place.breaks.some((rest) => rest.days.includes(day) && minutes(rest.start) <= time && time < minutes(rest.end));
}

// 새벽 시각은 전날 자정을 넘겨 이어진 영업일 수 있습니다.
function isOpen(place: Place, day: Day, time: number): boolean {
  const previous = DAYS[(DAYS.indexOf(day) + DAYS.length - 1) % DAYS.length];
  return openOn(place, day, time) || openOn(place, previous, time + DAY_MINUTES);
}

function argsOf(args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ToolError('인자가 객체가 아닙니다');
  return args as Record<string, unknown>;
}

const isDay = (value: unknown): value is Day => DAYS.some((day) => day === value);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const TOOLS: Tool[] = [
  {
    name: 'get_schedule',
    description: '행사 날짜와 요일, 시작과 끝 시각, 장소, 프로그램을 돌려줍니다. 행사가 언제 시작하거나 끝나는지, 어디서 하는지, 무엇을 하는지 물으면 답하기 전에 부르세요. 행사가 끝난 뒤 갈 식당을 찾을 때도 먼저 불러 요일과 끝나는 시각을 확인하세요.',
    run: () => ({
      kind: 'result',
      count: schedule.program.length,
      response: { status: schedule.status, event: schedule.event, program: schedule.program },
    }),
  },
  {
    name: 'search_places',
    description: '행사장(한국과학기술회관, 역삼역) 근처 식당 스냅샷에서 요일, 시각, 음식 종류로 식당을 찾습니다. '
      + '식당이나 먹을 곳을 추천하기 전에 반드시 부르고, 결과에 있는 곳만 추천하세요. '
      + '사용자가 음식 종류를 정하지 않았으면 이 도구보다 ask_user로 먼저 물으세요. '
      + `category는 다음 중 하나입니다: ${CATEGORIES.join(', ')}.`,
    parameters: {
      type: 'object',
      properties: {
        day: { type: 'string', enum: [...DAYS], description: '요일. mon, tue, wed, thu, fri, sat, sun 중 하나' },
        after: { type: 'string', description: '24시간제 HH:MM. 이 시각에 영업 중인 곳만 찾습니다. 예: 17:00' },
        category: { type: 'string', description: '음식 종류. 도구 설명의 목록에 있는 값 하나' },
      },
      required: ['day'],
    },
    run(raw) {
      const args = argsOf(raw);
      const { day } = args;
      const after = args.after ?? '';
      const category = args.category ?? '';
      if (!isDay(day)) throw new ToolError('day는 mon~sun 중 하나여야 합니다');
      if (typeof after !== 'string' || (after !== '' && !HHMM.test(after))) throw new ToolError('after는 HH:MM 형식이어야 합니다');
      if (typeof category !== 'string') throw new ToolError('category는 문자열이어야 합니다');
      const places = snapshot.places.filter((place) =>
        (category === '' || place.category.split(',').includes(category))
        && (after === '' ? place.hours.some((hours) => hours.days.includes(day)) : isOpen(place, day, minutes(after))));
      return {
        kind: 'result',
        count: places.length,
        response: {
          notice: snapshot.notice,
          collectedAt: snapshot.collectedAt,
          places: places.map(({ name, category, address, hoursText, url }) => ({ name, category, address, hoursText, url })),
        },
      };
    },
  },
  {
    name: 'ask_user',
    description: '사용자에게 선택지를 보여 주고 하나를 고르게 합니다. 답에 꼭 필요한 조건이 빠졌을 때 부르세요. 예를 들어 식당을 찾는데 음식 종류를 모르면 이 도구로 먼저 묻습니다. 부르면 이번 턴이 끝나고 사용자의 선택을 기다립니다.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '사용자에게 보일 질문' },
        options: { type: 'array', items: { type: 'string' }, description: '사용자가 고를 짧은 답 2~4개' },
      },
      required: ['question', 'options'],
    },
    run(raw) {
      const { question, options } = argsOf(raw);
      if (typeof question !== 'string' || !question.trim()) throw new ToolError('question이 비어 있습니다');
      if (!Array.isArray(options) || options.length < 2 || options.length > 4 || !options.every((option) => typeof option === 'string' && option.trim())) {
        throw new ToolError('options는 문자열 2~4개여야 합니다');
      }
      return { kind: 'stop', question: question.trim(), options: options.map((option: string) => option.trim()) };
    },
    // question은 답으로 저장되므로 기록에는 선택지만 남깁니다. 화면은 이 선택지로 버튼을 다시 그립니다.
    logArgs(raw) {
      const options = isRecord(raw) ? raw.options : undefined;
      if (!Array.isArray(options)) return {};
      return { options: options.map((option) => (typeof option === 'string' ? option.trim() : option)) };
    },
  },
];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

export const TOOL_DECLARATIONS: ToolDeclaration[] = TOOLS.map(({ name, description, parameters }) => ({ name, description, parameters }));

export function argsToLog(name: string, args: unknown): unknown {
  const tool = BY_NAME.get(name);
  return tool?.logArgs ? tool.logArgs(args) : args;
}

export function runTool(name: string, args: unknown): Outcome {
  const tool = BY_NAME.get(name);
  if (!tool) throw new ToolError('없는 도구입니다');
  return tool.run(args);
}
