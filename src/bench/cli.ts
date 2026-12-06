import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelFromEnv } from '../server.js';
import type { AgentModel } from '../domain.js';
import { CaseError, loadCases } from './cases.js';
import { expectedTools } from './grade.js';
import { compareHtml } from './html.js';
import { ANSI, PLAIN, ResultError, formatCompare, formatProgress, formatReport, parseResult } from './report.js';
import { FREE_TIER_RPM, RUNS_PER_CASE, runBench } from './run.js';

const root = new URL('../../../', import.meta.url);
const casesDir = new URL('bench/cases/', root);
const resultsDir = new URL('bench/results/', root);
const paint = process.stdout.isTTY && !process.env.NO_COLOR ? ANSI : PLAIN;

function exitWith(message: string): never {
  console.error(message);
  process.exit(1);
}

function readResult(file: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(new URL(file, root), 'utf8'));
  } catch {
    exitWith(`${file}을 읽지 못했습니다.`);
  }
  return { file, result: parseResult(raw, file) };
}

function compare(files: string[]) {
  let picked = files;
  if (picked.length === 0) {
    const saved = (() => {
      try { return readdirSync(resultsDir).filter((name) => name.endsWith('.json')).sort(); } catch { return []; }
    })();
    if (saved.length < 2) exitWith('비교할 결과가 두 개 이상 필요합니다. npm run bench를 두 번 돌려 주세요.');
    picked = saved.slice(-2).map((name) => 'bench/results/' + name);
  }
  if (picked.length !== 2) exitWith('결과 파일을 두 개 주세요. 예: npm run bench:compare -- bench/results/a.json bench/results/b.json');
  const [before, after] = [readResult(picked[0]), readResult(picked[1])];
  // 찾은 라운드는 저장한 기록과 지금 케이스 정의로 셉니다. 그래서 도구 검색 전의 결과와도 비교할 수 있습니다.
  const expected = expectedTools(loadCases(casesDir));
  console.log(formatCompare(before, after, expected, paint));
  // 그림은 개선 후 결과 옆에 씁니다. 기본으로는 bench/results/compare.html입니다.
  const page = new URL('compare.html', new URL(picked[1], root));
  writeFileSync(page, compareHtml(before, after, expected));
  const shown = relative(fileURLToPath(root), fileURLToPath(page));
  console.log(`\n그림: ${shown.startsWith('..') ? fileURLToPath(page) : shown} (브라우저로 엽니다)`);
}

async function bench(argv: string[]) {
  const ids: string[] = [];
  let runs = RUNS_PER_CASE;
  let rpm = FREE_TIER_RPM;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--runs') {
      runs = Number(argv[++i]);
      if (!Number.isInteger(runs) || runs < 1) exitWith('--runs 뒤에는 1 이상의 정수를 적어 주세요.');
    } else if (argv[i] === '--rpm') {
      rpm = Number(argv[++i]);
      if (!Number.isInteger(rpm) || rpm < 1) exitWith('--rpm 뒤에는 1 이상의 정수를 적어 주세요.');
    } else {
      ids.push(argv[i]);
    }
  }
  const all = loadCases(casesDir);
  const unknown = ids.filter((id) => !all.some((known) => known.id === id));
  if (unknown.length) exitWith(`없는 케이스입니다: ${unknown.join(', ')}\n있는 케이스: ${all.map(({ id }) => id).join(', ')}`);
  const cases = ids.length ? all.filter(({ id }) => ids.includes(id)) : all;

  let model: AgentModel;
  try {
    model = modelFromEnv();
  } catch (err) {
    exitWith(err instanceof Error && err.message === 'GEMINI_KEY_REQUIRED'
      ? 'GEMINI_API_KEY가 없습니다. 벤치마크는 실제 Gemini로 돕니다. .env의 GEMINI_API_KEY= 뒤에 키를 붙인 뒤 다시 실행해 주세요.'
      : 'GEMINI_MODEL 값이 올바르지 않습니다. 예: gemini-3.5-flash-lite');
  }

  const idWidth = Math.max(...cases.map(({ id }) => id.length));
  console.log(`${model.name} · 케이스 ${cases.length}개 × ${runs}회 · 한 번에 하나씩 · 모델 호출 분당 ${rpm}회까지`);
  const result = await runBench({ model, cases, runs, rpm, onRun: (run) => console.log(formatProgress(run, runs, idWidth)) });

  let saved: string | null = null;
  if (ids.length === 0 && runs === RUNS_PER_CASE) {
    mkdirSync(resultsDir, { recursive: true });
    saved = `bench/results/${result.startedAt.replace(/[:.]/g, '-')}.json`;
    writeFileSync(new URL(saved, root), JSON.stringify(result, null, 2) + '\n');
  }
  console.log('\n' + formatReport(result, saved, expectedTools(cases), paint));
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'compare') compare(rest);
  else await bench(process.argv.slice(2));
} catch (err) {
  if (err instanceof CaseError || err instanceof ResultError) exitWith(err.message);
  throw err;
}
