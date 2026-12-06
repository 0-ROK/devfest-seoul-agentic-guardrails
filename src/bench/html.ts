import { RULES, RULE_LABELS, type ExpectedTools } from './grade.js';
import { ROUND_LABELS, caseRounds, describeSteps, inputTokens, roundChange, roundStats, roundText, roundsOf } from './report.js';
import { summarize, type BenchResult, type RunResult, type Tally } from './run.js';

type Side = { file: string; result: BenchResult };

const esc = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const rate = ({ pass, graded }: Tally) => (graded === 0 ? null : pass / graded);
const ratio = ({ pass, graded }: Tally) => (graded === 0 ? '-' : `${pass}/${graded}`);

function diff(before: Tally, after: Tally): { text: string; tone: 'up' | 'down' | 'same' } {
  const [x, y] = [rate(before), rate(after)];
  if (x === null || y === null) return { text: '-', tone: 'same' };
  const points = Math.round(y * 100) - Math.round(x * 100);
  return { text: `${points > 0 ? '+' : ''}${points}%p`, tone: points > 0 ? 'up' : points < 0 ? 'down' : 'same' };
}

function bar(tally: Tally, side: 'before' | 'after'): string {
  const share = rate(tally);
  const fill = share === null ? '' : `<span class="fill ${side}" style="width:${Math.round(share * 100)}%"></span>`;
  return `<td><span class="track">${fill}</span><span class="num">${ratio(tally)}</span></td>`;
}

function runCell(run: RunResult | undefined): string {
  if (!run) return '<td class="cell none" title="실행 없음"></td>';
  if (run.kind === 'failed') return `<td class="cell err" title="${esc(`#${run.run} 호출 실패 · ${run.error}`)}">!</td>`;
  const wrong = RULES.filter((rule) => run.grades[rule] === false);
  const verdict = wrong.length ? `${wrong.map((rule) => RULE_LABELS[rule]).join(', ')} 틀림` : '통과';
  const title = `#${run.run} ${verdict} · ${describeSteps(run.steps)}`;
  return `<td class="cell ${wrong.length ? 'bad' : 'ok'}" title="${esc(title)}">${wrong.length ? '✗' : '✓'}</td>`;
}

// 채점한 실행 하나에 드는 평균 모델 호출과 토큰입니다. 러너가 호출 사이를 띄우므로 걸린 시간은 세지 않습니다.
function cost(result: BenchResult) {
  const graded = result.runs.flatMap((run) => (run.kind === 'graded' ? [run] : []));
  const models = graded.flatMap((run) => run.steps.filter((step) => step.kind === 'model'));
  const sum = (pick: (step: (typeof models)[number]) => number | null) => models.reduce((total, step) => total + (pick(step) ?? 0), 0);
  const per = (total: number) => (graded.length ? total / graded.length : 0);
  return {
    calls: per(models.length),
    tokensIn: per(sum((step) => step.tokensIn)),
    tokensOut: per(sum((step) => step.tokensOut)),
  };
}

const STYLE = `
:root { --ink:#1f1f1f; --mute:#5f6368; --line:#e3e3e3; --surface:#f7f8fa; --blue:#477dc0; --grey:#b9bec6;
  --ok:#2e7d32; --ok-soft:#dcefdc; --bad:#b3261e; --bad-soft:#f9d9d9; --amber:#f9ab19; --amber-soft:#fde7bd;
  font: 15px/1.5 'Google Sans', 'Noto Sans KR', system-ui, sans-serif; color: var(--ink); }
body { margin: 0; padding: 32px 40px 48px; max-width: 1080px; }
h1 { font-size: 26px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 36px 0 10px; }
p { margin: 4px 0; } .mute { color: var(--mute); } .warn { color: var(--bad); font-weight: 600; }
.files { font: 13px/1.5 'Roboto Mono', monospace; color: var(--mute); }
.total { display: flex; align-items: baseline; gap: 16px; margin: 20px 0 0; font-size: 40px; font-weight: 700; }
.total .arrow { color: var(--mute); font-weight: 400; } .total small { font-size: 16px; font-weight: 400; color: var(--mute); }
table { border-collapse: collapse; } th { text-align: left; font-weight: 600; color: var(--mute); font-size: 13px; padding: 4px 10px; }
td { padding: 4px 10px; white-space: nowrap; }
.metrics td:first-child { width: 90px; font-weight: 600; }
.track { display: inline-block; width: 220px; height: 14px; background: var(--surface); border: 1px solid var(--line); border-radius: 7px; vertical-align: middle; overflow: hidden; }
.fill { display: block; height: 100%; } .fill.before { background: var(--grey); } .fill.after { background: var(--blue); }
.num { display: inline-block; width: 64px; margin-left: 8px; font-variant-numeric: tabular-nums; }
.up { color: var(--ok); font-weight: 600; } .down { color: var(--bad); font-weight: 600; } .same { color: var(--mute); }
.grid td.id { font: 13px 'Roboto Mono', monospace; padding-right: 16px; }
.grid th.side { text-align: center; } .grid td.gap { width: 20px; }
.cell { width: 30px; height: 26px; padding: 0; text-align: center; font-weight: 700; border: 2px solid #fff; border-radius: 6px; }
.cell.ok { background: var(--ok-soft); color: var(--ok); } .cell.bad { background: var(--bad-soft); color: var(--bad); }
.cell.err { background: var(--amber-soft); color: #8a5a00; } .cell.none { background: var(--surface); }
.grid tr.changed td.id { font-weight: 700; }
.cost td:first-child { font-weight: 600; } .cost td { font-variant-numeric: tabular-nums; }
footer { margin-top: 36px; font-size: 13px; color: var(--mute); }
.two { display: grid; grid-template-areas: 'm' 'g' 'c'; align-items: start; }
.m { grid-area: m; } .g { grid-area: g; } .c { grid-area: c; }
@media (min-width: 1400px) {
  body { max-width: 1560px; }
  .two { grid-template-columns: auto auto; grid-template-areas: 'm g' 'c g'; grid-template-rows: auto 1fr; column-gap: 64px; justify-content: start; }
}
`;

// bench:compare가 터미널 표와 함께 쓰는 그림입니다. 파일 하나에 CSS까지 넣고 스크립트는 쓰지 않습니다.
// 찾은 라운드: 분포 막대, 케이스별 평균, 입력 토큰입니다.
function roundSection(a: BenchResult, b: BenchResult, expected: ExpectedTools): string {
  const [ra, rb] = [roundsOf(a, expected), roundsOf(b, expected)];
  const [sa, sb] = [roundStats(ra.map(({ round }) => round)), roundStats(rb.map(({ round }) => round))];
  const share = (stats: typeof sa, i: number): Tally => ({ pass: stats.counts[i], graded: stats.runs });
  const spread = ROUND_LABELS.map((label, i) => `<tr><td>${label}</td>${bar(share(sa, i), 'before')}${bar(share(sb, i), 'after')}</tr>`).join('\n');

  const ids = [...new Set([...a.cases, ...b.cases])].filter((id) => [...ra, ...rb].some((run) => run.case === id));
  const caseRows = ids.map((id) => {
    const [x, y] = [caseRounds(ra, id), caseRounds(rb, id)];
    const tone = roundChange(x, y);
    const mark = tone === 'up' ? '↑ 나아짐' : tone === 'down' ? '↓ 나빠짐' : '';
    return `<tr><td class="id">${esc(id)}</td><td>${roundText(x.average)}</td><td>${roundText(y.average)}</td><td class="${tone}">${mark}</td></tr>`;
  }).join('\n');

  const [ta, tb] = [inputTokens(a), inputTokens(b)];
  const tokens = (x: number | null) => (x === null ? '-' : String(Math.round(x)));
  const tokenRow = (label: string, x: number | null, y: number | null) => {
    const diff = x === null || y === null ? null : Math.round(y) - Math.round(x);
    const change = diff === null ? '' : `${diff > 0 ? '+' : ''}${diff}`;
    return `<tr><td>${label}</td><td>${tokens(x)}</td><td>${tokens(y)}</td><td class="mute">${change}</td></tr>`;
  };

  return `<section>
<h2>찾은 라운드</h2>
<p class="mute">기대한 도구를 모두 요청한 모델 호출이 그 턴의 몇 번째인지 셉니다. 적을수록 좋습니다. 기대 도구가 없는 케이스와 호출 실패는 뺍니다.</p>
<div class="two">
<div class="m">
<table class="metrics">
<tr><th>라운드</th><th>기준선</th><th>개선 후</th></tr>
${spread}
<tr><td>평균</td><td>${roundText(sa.average)}</td><td>${roundText(sb.average)}</td></tr>
</table>
<p class="mute">평균은 찾은 실행만 셉니다.</p>
<table class="cost">
<tr><th>입력 토큰 (평균)</th><th>기준선</th><th>개선 후</th><th>차이</th></tr>
${tokenRow('모델 호출당', ta.perCall, tb.perCall)}
${tokenRow('실행당', ta.perRun, tb.perRun)}
</table>
</div>
<table class="grid g">
<tr><th>케이스</th><th>기준선</th><th>개선 후</th><th></th></tr>
${caseRows}
</table>
</div>
</section>`;
}

export function compareHtml(before: Side, after: Side, expected: ExpectedTools): string {
  const [a, b] = [before.result, after.result];
  const [sa, sb] = [summarize(a.runs), summarize(b.runs)];
  const ids = [...new Set([...a.cases, ...b.cases])];
  const runs = Math.max(a.runsPerCase, b.runsPerCase);
  const warnings = [
    ...(a.cases.join() === b.cases.join() ? [] : ['두 결과의 케이스 목록이 다릅니다. 같은 케이스로 잰 결과끼리 비교하세요.']),
    ...(a.model === b.model ? [] : ['두 결과의 모델이 다릅니다.']),
  ];
  const total = diff(sa.all, sb.all);

  const metricRows = [...RULES.map((rule) => [RULE_LABELS[rule], sa.rules[rule], sb.rules[rule]] as const), ['통과', sa.all, sb.all] as const]
    .map(([label, x, y]) => {
      const change = diff(x, y);
      return `<tr><td>${label}</td>${bar(x, 'before')}${bar(y, 'after')}<td class="${change.tone}">${change.text}</td></tr>`;
    }).join('\n');

  const gridRows = ids.map((id) => {
    const side = (result: BenchResult) => result.runs.filter((run) => run.case === id);
    const [ra, rb] = [side(a), side(b)];
    const change = diff(summarize(ra).all, summarize(rb).all);
    const cells = (list: RunResult[]) => Array.from({ length: runs }, (_, i) => runCell(list.find((run) => run.run === i + 1))).join('');
    const mark = change.tone === 'up' ? '↑ 나아짐' : change.tone === 'down' ? '↓ 나빠짐' : '';
    return `<tr class="${mark ? 'changed' : ''}"><td class="id">${esc(id)}</td>${cells(ra)}<td class="gap"></td>${cells(rb)}<td class="${change.tone}">${mark}</td></tr>`;
  }).join('\n');

  const [ca, cb] = [cost(a), cost(b)];
  const costRow = (label: string, x: number, y: number, digits: number) => {
    const change = y - x;
    return `<tr><td>${label}</td><td>${x.toFixed(digits)}</td><td>${y.toFixed(digits)}</td><td class="mute">${change > 0 ? '+' : ''}${change.toFixed(digits)}</td></tr>`;
  };

  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>벤치마크 비교</title>
<style>${STYLE}</style>
</head>
<body>
<h1>벤치마크 비교</h1>
<p class="files">기준선 ${esc(before.file)} · ${esc(a.model)}<br>개선 후 ${esc(after.file)} · ${esc(b.model)}</p>
${warnings.map((text) => `<p class="warn">${text}</p>`).join('\n')}
<p class="total">${ratio(sa.all)} <span class="arrow">→</span> ${ratio(sb.all)} <span class="${total.tone}">${total.text}</span> <small>통과한 실행 · 호출 실패 ${sa.failed}회 → ${sb.failed}회</small></p>

<div class="two">
<section class="m">
<h2>항목별 점수</h2>
<table class="metrics">
<tr><th>항목</th><th>기준선</th><th>개선 후</th><th>차이</th></tr>
${metricRows}
</table>
</section>

<section class="g">
<h2>케이스 × 실행</h2>
<p class="mute">✓ 통과 · ✗ 틀림 · ! 호출 실패. 칸에 마우스를 올리면 틀린 항목과 도구 순서가 보입니다.</p>
<table class="grid">
<tr><th></th><th class="side" colspan="${runs}">기준선</th><th></th><th class="side" colspan="${runs}">개선 후</th><th></th></tr>
${gridRows}
</table>
</section>

<section class="c">
<h2>실행 하나에 드는 양 (평균)</h2>
<table class="cost">
<tr><th></th><th>기준선</th><th>개선 후</th><th>차이</th></tr>
${costRow('모델 호출', ca.calls, cb.calls, 1)}
${costRow('입력 토큰', ca.tokensIn, cb.tokensIn, 0)}
${costRow('출력 토큰', ca.tokensOut, cb.tokensOut, 0)}
</table>
</section>
</div>

${roundSection(a, b, expected)}

<footer>npm run bench:compare가 만든 파일입니다. 결과 파일에 질문 원문과 답 본문이 없어서 여기에도 없습니다. 채택할지 되돌릴지는 이 표를 보고 사람이 정합니다.</footer>
</body>
</html>
`;
}
