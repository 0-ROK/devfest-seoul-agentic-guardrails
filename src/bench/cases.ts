import { readdirSync, readFileSync } from 'node:fs';
import { MAX_MODEL_CALLS } from '../chat.js';
import { CATEGORIES, TOOL_DECLARATIONS, ToolError, runTool } from '../tools.js';

export type CaseId = string & { readonly __brand: 'CaseId' };
export type SearchArgs = { day: string; after?: string; category?: string };
export type Case = {
  id: CaseId;
  ask: string;
  // tools: 꼭 불러야 하는 도구. 비어 있으면 도구를 하나도 부르지 않아야 합니다.
  // args: search_places에 기대하는 인자. 적은 키만 비교합니다.
  expect: { tools: string[]; args?: SearchArgs; maxCalls: number };
};

// 케이스 파일이 틀렸을 때 던집니다. message에 파일 이름과 필드가 있어 그대로 보여 줍니다.
export class CaseError extends Error {}

const TOOL_NAMES = TOOL_DECLARATIONS.map(({ name }) => name);
const ARG_KEYS = ['day', 'after', 'category'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseCase(raw: unknown, file: string): Case {
  function fail(message: string): never {
    throw new CaseError(`${file}: ${message}`);
  }
  function record(value: unknown, where: string, keys: string[]): Record<string, unknown> {
    if (!isRecord(value)) fail(`${where}는 객체여야 합니다`);
    const unknown = Object.keys(value).filter((key) => !keys.includes(key));
    if (unknown.length) fail(`${where}에 모르는 키가 있습니다: ${unknown.join(', ')}`);
    return value;
  }

  const { id, ask, expect } = record(raw, '케이스', ['id', 'ask', 'expect']);
  const stem = file.replace(/^.*\//, '').replace(/\.json$/, '');
  if (id !== stem) fail(`id는 파일 이름과 같은 "${stem}"이어야 합니다`);
  if (typeof ask !== 'string' || !ask.trim()) fail('ask는 비어 있지 않은 문자열이어야 합니다');
  const { tools, args, maxCalls } = record(expect, 'expect', ['tools', 'args', 'maxCalls']);
  if (!Array.isArray(tools) || !tools.every((name) => TOOL_NAMES.includes(name))) {
    fail(`expect.tools는 도구 이름의 배열이어야 합니다: ${TOOL_NAMES.join(', ')}`);
  }
  if (typeof maxCalls !== 'number' || !Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > MAX_MODEL_CALLS) {
    fail(`expect.maxCalls는 1~${MAX_MODEL_CALLS} 사이 정수여야 합니다`);
  }
  const parsed: Case = { id: stem as CaseId, ask: ask.trim(), expect: { tools, maxCalls } };
  if (args === undefined) return parsed;

  if (!tools.includes('search_places')) fail('expect.args가 있으면 expect.tools에 search_places가 있어야 합니다');
  const search = record(args, 'expect.args', ARG_KEYS);
  try {
    runTool('search_places', search);
  } catch (err) {
    if (err instanceof ToolError) fail(`expect.args를 search_places가 받지 않습니다: ${err.message}`);
    throw err;
  }
  if (search.category !== undefined && !CATEGORIES.includes(search.category as string)) {
    fail(`expect.args.category는 다음 중 하나여야 합니다: ${CATEGORIES.join(', ')}`);
  }
  parsed.expect.args = search as SearchArgs;
  return parsed;
}

export function loadCases(dir: URL): Case[] {
  const names = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  return names.map((name) => {
    const file = 'bench/cases/' + name;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
    } catch {
      throw new CaseError(`${file}: 올바른 JSON이 아닙니다`);
    }
    return parseCase(raw, file);
  });
}
