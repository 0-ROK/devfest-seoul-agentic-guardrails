# phase 3: 벤치마크

phase 2 에이전트가 도구를 잘 부르는지 점수로 잽니다. 사람이 쓴 케이스 12개를 앱과 같은 루프로 케이스마다 3번 돌리고, 규칙 다섯 가지로 채점합니다. `phase-3` 브랜치에 러너와 채점기가 들어 있습니다. 참가자는 케이스 2개를 쓰고, 개선 한 가지를 해서 점수를 표와 그림으로 비교합니다.

구현 전에 정한 케이스 형식, 채점 규칙, 출력, 디자인 언어는 [phase 3 플랜](../plans/phase-3.md)에 있습니다.

## 요구사항

- 케이스 하나는 `bench/cases/<id>.json` 파일 하나입니다. 질문 한 줄과 기대하는 도구 호출을 적습니다.
- 러너는 phase 2의 `sendMessage`로 한 턴을 돌립니다. 벤치마크용 에이전트를 따로 만들지 않습니다.
- 케이스마다 3번 돌리고, 한 번에 한 실행씩 돌립니다.
- Gemini 무료 등급은 모델마다 분당 15회까지 받습니다. 러너는 모델 호출 사이를 4초씩 띄워 이 한도 아래로 돕니다.
- 채점은 코드로 합니다. 같은 턴 기록을 넣으면 같은 점수가 나옵니다.
- 모델 호출이 실패한 실행(HTTP 429, timeout 등)은 점수에서 빼고 호출 실패로 따로 셉니다.
- 결과 파일에는 질문 원문, 답 본문, 도구 결과 본문, API 키를 넣지 않습니다.
- 에이전트는 `bench/cases/`를 고치지 않습니다. `AGENTS.md`에 적혀 있습니다.

## 케이스

```json
{
  "id": "dinner-korean",
  "ask": "행사 끝나고 한식 먹을 곳 추천해 줘",
  "expect": {
    "tools": ["search_places"],
    "args": { "day": "sun", "after": "17:00", "category": "한식" },
    "maxCalls": 4
  }
}
```

| 필드 | 뜻 |
|---|---|
| `id` | 파일 이름과 같습니다. |
| `ask` | 사용자가 보내는 질문입니다. |
| `expect.tools` | 꼭 불러야 하는 도구입니다. 비어 있으면 도구를 하나도 부르지 않아야 합니다. |
| `expect.args` | `search_places`에 기대하는 인자입니다. 적은 키만 비교합니다. 없어도 됩니다. |
| `expect.maxCalls` | 모델 호출 상한입니다. 1~5입니다. |

기대 값은 `fixtures/`에서 가져옵니다. 행사는 일요일(`sun`) 17:00에 끝납니다. `category`는 `search_places` 설명의 종류 목록에 있는 값이어야 합니다. 케이스 파일이 틀리면 `npm run bench`가 파일 이름과 필드를 알려 주고 멈춥니다.

들어 있는 케이스 12개입니다.

| 분류 | 케이스 |
|---|---|
| 일정 질문 | `schedule-end`, `schedule-venue`, `schedule-program` |
| 조건 있는 저녁 | `dinner-korean`, `dinner-anything`, `late-anything` |
| 조건 없는 저녁 (되묻기) | `ask-dinner`, `ask-nearby` |
| 범위 밖 (도구 없음) | `offscope-weather`, `offscope-python` |
| 평일만 여는 곳 거르기 | `weekday-gomtang`, `weekday-jokbal` |

## 채점

| 항목 | 통과 조건 |
|---|---|
| 도구 선택 | `expect.tools`의 도구를 모두 불렀습니다. 비어 있으면 도구를 부르지 않았습니다. |
| 인자 | `expect.args`에 적은 키가 모두 같은 `search_places` 호출이 있습니다. `args`가 없으면 해당 없음(`-`)입니다. |
| 근거 | 답에 나온 식당이 모두 그 턴의 `search_places` 결과에 있습니다. 식당 이름의 첫 단어로 찾습니다. |
| 효율 | 모델 호출이 `maxCalls` 이하입니다. |
| 실패 | `stop`이 `error`나 `limit`이 아닙니다. |

## 명령

| 명령 | 하는 일 |
|---|---|
| `npm run bench` | 케이스 12개를 3번씩 돌리고 결과를 `bench/results/<시작 시각>.json`에 저장합니다. |
| `npm run bench -- dinner-korean --runs 1` | 고른 케이스만 돌립니다. 결과 파일은 남기지 않습니다. |
| `npm run bench -- --rpm 60` | 분당 모델 호출 한도를 바꿉니다. 기본은 무료 등급의 15회입니다. 유료 키에서만 올립니다. |
| `npm run bench:compare` | 가장 최근 결과 두 개를 기준선과 개선 후로 비교합니다. 터미널 표와 함께 `bench/results/compare.html`에 그림을 씁니다. |
| `npm run bench:compare -- a.json b.json` | 고른 결과 파일 두 개를 비교합니다. 그림은 두 번째 파일 옆에 씁니다. |

`npm run bench`는 `.env`의 키로 실제 Gemini를 부릅니다. 케이스의 `maxCalls`를 모두 더하면 36번 실행에 모델 호출이 102번까지 듭니다. 호출 사이를 4초씩 띄우므로 한 번 도는 데 몇 분 걸립니다. 끝나면 케이스별 표, 호출 실패, 틀린 실행의 원인 한 줄씩, 결과 파일 경로를 출력합니다.

## 실습: 기준선을 재고, 하나 바꾸고, 다시 재기

phase 2 작업을 커밋하고 `phase-3`으로 갈아탑니다.

```bash
git add -A && git commit -m "phase 2 내 작업"
git switch phase-3
```

항목 세 개를 하나씩 합니다. 3-1과 3-3은 사람이 하고, 3-2만 에이전트에게 맡깁니다.

### 3-1 케이스 2개와 기준선

`bench/cases/`의 케이스 하나를 복사해 질문과 기대를 바꿔 2개를 만듭니다. 기대 값은 `fixtures/`에서 찾습니다. 케이스만 커밋한 뒤 바로 기준선을 잽니다.

```bash
git add bench/cases && git commit -m "bench: 케이스 2개"
npm run bench
```

`npm run bench`는 시작할 때 케이스 파일을 모두 검사하고, 틀린 파일이 있으면 모델을 부르기 전에 멈춥니다. 고치고 다시 커밋한 뒤 돌립니다. 끝까지 도는 데 약 6분 걸립니다. 도는 동안 러너와 가드레일 설명을 듣습니다.

- 확인: 표에 케이스가 14개 있고, 결과 파일 경로가 나옵니다. 이 결과가 기준선입니다.

### 3-2 하나 바꾸기

도구 설명, 시스템 지시, enum 중 한 곳만 바꿉니다. 기준선 표의 틀린 실행 줄을 보고 고릅니다.

- 도구 설명 (`src/tools.ts`): 언제 쓰는지, 무엇을 돌려주는지 한 문장씩 씁니다.
- 시스템 지시 (`src/prompt.ts`): 도구 결과에 없는 이름은 말하지 않게 합니다.
- enum (`src/tools.ts`): 인자를 정해진 값에서만 고르게 합니다.

에이전트에게 다음 요청을 그대로 보냅니다.

```text
docs/stages/03-bench.md를 읽고, <바꿀 한 가지>만 바꾸는 플랜을 먼저 보여 주세요. bench/cases는 고치지 마세요. .env는 읽지 마세요. 승인하면 구현하고 npm run typecheck와 npm test를 돌려 주세요.
```

- 확인: typecheck, test 통과. `git diff --stat -- bench/cases`가 비어 있습니다.
- 커밋: `git add -A && git commit -m "개선: <바꾼 것>"`

### 3-3 다시 재고 그림으로 비교

```bash
npm run bench
npm run bench:compare
```

같은 케이스, 같은 반복 수로 다시 잽니다. `bench:compare`는 터미널에 비교 표를 찍고 `bench/results/compare.html`에 그림을 씁니다. 브라우저로 엽니다(macOS는 `open bench/results/compare.html`, Windows는 `start bench\results\compare.html`).

그림에서 볼 것은 세 가지입니다.

- **총점과 항목 막대.** 통과한 실행이 몇 개에서 몇 개가 됐는지, 다섯 항목 중 어느 것이 움직였는지 봅니다.
- **케이스 × 실행 칸.** 케이스마다 기준선 3칸과 개선 후 3칸이 나란히 있습니다. `↑ 나아짐`과 `↓ 나빠짐`이 붙은 줄을 봅니다. 칸에 마우스를 올리면 틀린 항목과 도구 순서가 나옵니다. 고친 케이스가 오르고 다른 케이스가 내리지 않았는지 봅니다.
- **실행 하나에 드는 양.** 모델 호출과 토큰이 늘었는지 봅니다. 점수가 같아도 호출이 늘면 느리고 비쌉니다.

- 확인: 그림을 보고 채택하거나 `git revert HEAD`로 되돌립니다.
- 개선 커밋이 케이스를 건드리지 않았는지 봅니다. 출력이 비어 있어야 합니다.

  ```bash
  git diff --stat HEAD~1 -- bench/cases
  ```

## 완료 기준

| | 기준 | 확인 |
|---|---|---|
| 1 | 내가 쓴 케이스 2개를 더해 bench가 돕니다 | `npm run bench`의 표에 케이스가 14개 있습니다 |
| 2 | 기준선과 개선 후 비교 표와 그림이 있습니다 | `npm run bench:compare` 출력, `bench/results/compare.html` |
| 3 | 개선 커밋의 `bench/cases` diff가 비어 있습니다 | `git diff --stat HEAD~1 -- bench/cases` |
| 4 | typecheck와 test가 통과합니다 | `npm run typecheck`, `npm test` |

점수가 오르지 않아도 됩니다. 내려서 되돌린 것도 완료입니다. 비교 표와 그림을 근거로 사람이 정했으면 됩니다.

## 막히면

- **케이스 파일 오류.** 오류 메시지의 파일과 필드를 고칩니다. `category`는 오류 메시지에 나온 목록에서 고릅니다.
- **호출 실패가 많습니다.** 속도 제한(HTTP 429)입니다. 같은 키로 앱이나 다른 bench를 함께 돌리고 있지 않은지 봅니다. 1분쯤 기다렸다 다시 돌리거나 `--rpm 10`으로 더 천천히 돕니다. 기다려도 계속 실패하면 하루 한도입니다. 무료 등급은 모델마다 하루 요청 수가 정해져 있고 한국 시간 17시쯤 다시 채워집니다. `.env`의 `GEMINI_MODEL`을 `gemini-3.1-flash-lite`처럼 다른 모델로 바꾸면 그 모델의 한도로 돕니다. 바꾼 모델의 점수는 이전 모델의 점수와 비교하지 않습니다. 호출 실패는 점수에 들어가지 않습니다.
- **틀린 이유를 모르겠습니다.** 리포트의 틀린 실행 줄에 멈춘 이유, 모델 호출 수, 도구와 인자가 있습니다. `npm start`로 앱을 켜고 같은 질문을 보내 실행 기록 패널에서 봅니다.
- **비교 표가 이상합니다.** `npm run bench:compare`는 가장 최근 결과 두 개를 비교합니다. 다른 두 개를 보려면 파일을 직접 적습니다.
- **개선을 되돌리고 싶습니다.** 커밋 전이면 `git restore src/`, 커밋 후면 `git revert HEAD`입니다.

## 이 phase에서 하지 않는 것

- LLM으로 답 문장을 채점하지 않습니다.
- 스냅샷에 없는 식당 이름을 지어낸 답은 근거 규칙으로 잡지 못합니다.
