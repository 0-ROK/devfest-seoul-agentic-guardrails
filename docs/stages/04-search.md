# phase 4: 도구 검색

phase 3 에이전트는 도구 세 개의 설명을 모델 호출마다 모두 보냈습니다. 도구가 늘면 매번 보내는 설명이 길어지고, 모델이 고를 것도 많아집니다. phase 4에서는 모델이 처음에 `search_tools`와 `ask_user`만 보고, 필요한 도구를 찾아서 부릅니다. 벤치마크는 기대한 도구를 몇 라운드 만에 불렀는지 잽니다.

구현 전에 정한 도구 카탈로그, 검색 규칙, 찾은 라운드, 출력은 [phase 4 플랜](../plans/phase-4.md)에 있습니다. 완성한 모습은 `phase-4` 브랜치에 들어 있습니다.

## 요구사항

- 모델은 처음에 `search_tools`와 `ask_user` 두 도구만 봅니다.
- `search_tools({ query })`는 숨은 도구의 이름과 설명에서 `query`와 겹치는 두 글자 조각을 세어, 많이 겹치는 도구를 최대 3개 돌려줍니다.
- 찾은 도구는 그 턴의 다음 모델 호출부터 실립니다. 찾지 않은 도구를 부르면 도구 실패로 멈춥니다.
- 숨은 도구는 다섯 개입니다. phase 2의 `get_schedule`, `search_places`에 새 도구 세 개를 더합니다.
  - `find_session`: 세션 찾기
  - `get_place`: 식당 하나 자세히
  - `list_categories`: 음식 종류 목록
- 새 도구도 읽기 전용이고 `fixtures/`만 씁니다.
- 모델 호출 상한 5번, 실행 기록, 스키마 v2는 그대로입니다.
- 벤치마크 리포트와 비교에 **찾은 라운드**를 더합니다. 찾은 라운드는 케이스가 기대한 도구를 모델이 처음 요청한 모델 호출 번호입니다. 결과 파일 형식은 그대로라 phase 3 결과와 비교할 수 있습니다.
- 에이전트는 `bench/cases/`를 고치지 않습니다.

## 실습: 플랜 → 구현 → 확인

phase 3 작업을 커밋하고 같은 브랜치에서 이어 갑니다. phase 3의 결과 파일(`bench/results/`)이 비교의 기준선이 됩니다. phase 3를 놓쳤으면 `git switch phase-3`으로 갈아탑니다. 이때는 기준선 결과가 없으니 비교 대신 리포트만 봅니다.

```bash
git add -A && git commit -m "phase 3 내 작업"
```

### 플랜

에이전트에게 다음 요청을 그대로 보냅니다.

```text
docs/stages/04-search.md를 읽고, 실습 항목 4-1과 4-2의 플랜을 docs/plans/phase-4.md에 써 주세요. 바꿀 파일, 처음부터 보이는 도구, 검색 규칙, 찾은 라운드 계산, 테스트 방법을 적어 주세요. 코드는 아직 바꾸지 마세요. .env는 읽지 마세요.
```

플랜에서 네 가지를 봅니다. 하나라도 없으면 플랜을 고쳐 달라고 돌려줍니다.

1. 처음에 보이는 도구가 `search_tools`와 `ask_user` 둘뿐인가요?
2. 검색이 코드로 정해지나요? 같은 `query`면 같은 도구가 나와야 합니다.
3. 찾지 않은 도구를 부르면 지어내지 않고 멈추나요?
4. 찾은 라운드를 저장된 `steps`로 계산하나요? 결과 파일 형식을 바꾸면 phase 3 결과와 비교할 수 없습니다.

### 구현: 4-1과 4-2를 한 번에

phase 1, 2처럼 구현 요청은 한 번입니다.

```text
docs/plans/phase-4.md의 4-1과 4-2를 구현해 주세요. 플랜에 없는 것은 바꾸지 마세요. bench/cases는 고치지 마세요. 끝나면 npm run typecheck와 npm test를 돌려 결과를 보여 주세요.
```

| 항목 | 내용 |
|---|---|
| 4-1 도구 검색 | `search_tools`, 새 도구 세 개, 루프가 찾은 도구만 싣기 |
| 4-2 찾은 라운드 | `npm run bench` 리포트, `bench:compare` 표, `compare.html`에 찾은 라운드 |

### 확인

서버를 Ctrl+C로 멈추고 `npm start`로 다시 시작합니다.

- 앱: 새 대화에서 "행사 끝나고 한식 먹을 곳 추천해 줘"를 보냅니다. 실행 기록에 `search_tools · 도구 N개 찾음` 줄이 먼저 나오고, 그다음 `get_schedule`, `search_places`가 나옵니다. 추천은 phase 2와 같은 세 곳입니다.
- 찾은 라운드: 실습에서는 케이스 두 개만 한 번씩 돌립니다. 결과 파일은 남지 않지만 표 아래에 찾은 라운드 절이 나옵니다.

  ```bash
  npm run bench -- dinner-korean schedule-end --runs 1
  ```

- 전체 벤치마크와 비교: 끝까지 도는 데 10분쯤 걸려 행사 뒤에 돌립니다.

  ```bash
  npm run bench
  npm run bench:compare
  ```

  - 리포트 아래에 찾은 라운드 절이 나옵니다.
  - `bench:compare`는 가장 최근 두 결과, 곧 phase 3 결과와 phase 4 결과를 비교합니다. 찾은 라운드 블록과 `compare.html`에서 라운드 분포가 어떻게 옮겨 갔는지 봅니다.
  - 효율 칸이 내려가도 놀라지 않습니다. 검색 한 라운드가 늘어 phase 3 케이스의 `maxCalls`를 넘는 것이 검색의 비용입니다.
- 커밋: `git add -A && git commit -m "4-1~4-2 도구 검색, 찾은 라운드"`

새 도구의 케이스는 선택입니다. 시간이 있으면 3-1처럼 직접 씁니다. `phase-4` 브랜치에는 발표자가 쓴 `session-speaker`, `place-address`, `food-kinds`가 있습니다.

## 완료 기준

| | 기준 | 확인 |
|---|---|---|
| 1 | 첫 모델 호출에 도구가 둘만 실립니다 | `npm test` |
| 2 | 앱의 실행 기록에 `search_tools` 다음 찾은 도구가 나옵니다 | 앱 |
| 3 | 리포트에 찾은 라운드가 나옵니다 | `npm run bench -- dinner-korean schedule-end --runs 1` |
| 4 | phase 3 결과와 찾은 라운드를 나란히 봅니다 | `npm run bench:compare`, `compare.html` |
| 5 | typecheck와 test가 통과하고 `bench/cases` diff가 비어 있습니다 | `npm run typecheck`, `npm test`, `git diff --stat HEAD~1 -- bench/cases` |

검색이 라운드를 늘렸다고 실패가 아닙니다. 도구 수, 라운드, 토큰을 숫자로 보고 검색을 쓸지 사람이 정하면 됩니다.

## 막히면

- **찾은 라운드가 모두 못 찾음입니다.** `search_tools`가 아무것도 찾지 못하는지 봅니다. 앱의 실행 기록에서 `search_tools` 줄의 `query`와 건수를 봅니다. 도구 설명에 그 말이 없으면 찾지 못합니다.
- **`찾지 않은 도구입니다`로 멈춥니다.** 루프가 찾은 도구를 다음 호출에 싣는지 봅니다. 첫 호출에는 두 개, 검색 뒤에는 찾은 도구까지 실려야 합니다.
- **호출 실패가 많습니다.** 03-bench.md의 막히면과 같습니다. 속도 제한이면 기다렸다 다시 돌리고, 하루 한도면 다른 모델로 돌립니다.
- **비교할 phase 3 결과가 없습니다.** `npm run bench` 리포트의 찾은 라운드 절만 봅니다.

## 이 phase에서 하지 않는 것

- 임베딩이나 LLM으로 도구를 찾지 않습니다.
- 찾은 도구를 다음 턴까지 기억하지 않습니다.
- phase 3 케이스의 `maxCalls`를 바꾸지 않습니다.
