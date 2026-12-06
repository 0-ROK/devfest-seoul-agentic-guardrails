import { readFileSync } from 'node:fs';
import type { ToolDeclaration } from './domain.js';

// run이 잘못된 인자를 받으면 던집니다. 루프는 이 오류로 턴을 stop = error로 끝냅니다.
export class ToolError extends Error {}

export type Outcome =
  | { kind: 'result'; count: number; response: Record<string, unknown> }
  | { kind: 'stop'; question: string; options: string[] }
  | { kind: 'found'; names: string[]; response: Record<string, unknown> };

// logArgs는 모델이 보낸 인자에서 실행 기록에 남길 것만 고릅니다. 없으면 그대로 남깁니다.
// deferred인 도구는 처음에 모델에게 보이지 않고 search_tools로 찾아야 부를 수 있습니다.
type Tool = ToolDeclaration & { deferred: boolean; run(args: unknown): Outcome; logArgs?(args: unknown): unknown };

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
type ProgramItem = { start: string; end: string | null; title: string; speaker?: string; tracks: string[] };
const schedule = fixture('schedule.json') as { status: string; event: unknown; program: ProgramItem[] };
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

function requiredText(args: Record<string, unknown>, key: string, empty: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(empty);
  return value.trim();
}

// 글자 두 개씩 끊은 조각입니다. 한국어는 띄어쓰기와 조사가 제각각이라 단어보다 조각으로 비교합니다.
function bigrams(text: string): Set<string> {
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return new Set(words.flatMap((word) => {
    const chars = Array.from(word);
    return chars.slice(1).map((char, i) => chars[i] + char);
  }));
}

const firstWord = (name: string) => name.split(' ')[0];

const TOOLS: Tool[] = [
  {
    name: 'search_tools',
    deferred: false,
    description: '부를 수 있는 도구를 찾습니다. 처음에는 search_tools와 ask_user만 보입니다. '
      + '행사 일정, 세션, 식당처럼 답에 필요한 정보를 가져올 도구가 보이지 않으면 먼저 이 도구로 찾으세요. 찾은 도구는 다음 호출부터 부를 수 있습니다.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: '찾을 도구가 하는 일을 짧게. 예: 식당 찾기, 행사 일정, 세션 발표자' } },
      required: ['query'],
    },
    run(raw) {
      const query = bigrams(requiredText(argsOf(raw), 'query', 'query가 비어 있습니다'));
      // 점수는 질의 조각 가운데 도구 이름과 설명에 있는 조각 수입니다. 같으면 목록 순서를 따릅니다.
      const found = TOOLS
        .filter((tool) => tool.deferred)
        .map((tool) => {
          const text = bigrams(tool.name + ' ' + tool.description);
          return { tool, score: [...query].filter((gram) => text.has(gram)).length };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map(({ tool }) => tool);
      return {
        kind: 'found',
        names: found.map(({ name }) => name),
        response: { tools: found.map(({ name, description }) => ({ name, description })) },
      };
    },
  },
  {
    name: 'get_schedule',
    deferred: true,
    description: '행사 날짜와 요일, 시작과 끝 시각, 장소, 프로그램을 돌려줍니다. 행사가 언제 시작하거나 끝나는지, 어디서 하는지, 무엇을 하는지 물으면 답하기 전에 부르세요. 행사가 끝난 뒤 갈 식당을 찾을 때도 먼저 불러 요일과 끝나는 시각을 확인하세요.',
    run: () => ({
      kind: 'result',
      count: schedule.program.length,
      response: { status: schedule.status, event: schedule.event, program: schedule.program },
    }),
  },
  {
    name: 'search_places',
    deferred: true,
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
    name: 'find_session',
    deferred: true,
    description: '행사 프로그램에서 제목, 발표자, 트랙에 keyword가 들어간 세션을 찾아 시작과 끝 시각을 돌려줍니다. 특정 발표나 발표자가 언제 하는지 물으면 부르세요.',
    parameters: {
      type: 'object',
      properties: { keyword: { type: 'string', description: '세션 제목, 발표자 이름, 트랙 이름의 일부' } },
      required: ['keyword'],
    },
    run(raw) {
      const keyword = requiredText(argsOf(raw), 'keyword', 'keyword가 비어 있습니다').toLowerCase();
      const sessions = schedule.program
        .filter(({ title, speaker, tracks }) => [title, speaker ?? '', ...tracks].some((text) => text.toLowerCase().includes(keyword)))
        .map(({ start, end, title, speaker, tracks }) => ({ start, end, title, ...(speaker === undefined ? {} : { speaker }), tracks }));
      return { kind: 'result', count: sessions.length, response: { sessions } };
    },
  },
  {
    name: 'get_place',
    deferred: true,
    description: '식당 스냅샷에서 이름으로 식당을 찾아 주소, 영업시간 안내, 지도 링크를 돌려줍니다. 사용자가 이름을 말한 식당의 주소나 영업시간을 물으면 부르세요.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '식당 이름. 지점 이름은 빼도 됩니다. 예: 멘노아지' } },
      required: ['name'],
    },
    run(raw) {
      const name = requiredText(argsOf(raw), 'name', 'name이 비어 있습니다');
      // 모델은 지점 이름을 줄여 말하므로 식당 이름의 첫 단어가 들어 있어도 같은 곳으로 봅니다.
      const places = snapshot.places
        .filter((place) => place.name.includes(name) || name.includes(firstWord(place.name)))
        .map(({ name, category, address, hoursText, url }) => ({ name, category, address, hoursText, url }));
      return { kind: 'result', count: places.length, response: { notice: snapshot.notice, collectedAt: snapshot.collectedAt, places } };
    },
  },
  {
    name: 'list_categories',
    deferred: true,
    description: '식당 스냅샷에 있는 음식 종류 목록을 돌려줍니다. 근처에 어떤 음식이 있는지 물으면 부르세요.',
    run: () => ({ kind: 'result', count: CATEGORIES.length, response: { categories: CATEGORIES } }),
  },
  {
    name: 'ask_user',
    deferred: false,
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
export const ALWAYS_LOADED: readonly string[] = TOOLS.filter(({ deferred }) => !deferred).map(({ name }) => name);

// 이번 턴에 모델에게 보일 도구입니다. 목록 순서를 지킵니다.
export function declarationsFor(loaded: ReadonlySet<string>): ToolDeclaration[] {
  return TOOL_DECLARATIONS.filter(({ name }) => loaded.has(name));
}

export function argsToLog(name: string, args: unknown): unknown {
  const tool = BY_NAME.get(name);
  return tool?.logArgs ? tool.logArgs(args) : args;
}

export function runTool(name: string, args: unknown): Outcome {
  const tool = BY_NAME.get(name);
  if (!tool) throw new ToolError('없는 도구입니다');
  return tool.run(args);
}
