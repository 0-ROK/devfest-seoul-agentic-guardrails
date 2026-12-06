# phase 2 플랜: 에이전트

phase 1 채팅 앱이 에이전트가 됩니다. 한 턴에 서버가 Gemini를 최대 5번 부르고, 그 사이에 읽기 전용 도구 세 개를 실행합니다. 모든 호출은 실행 기록(스키마 v2)에 남고, 화면 옆 패널에서 볼 수 있습니다.

이 문서는 phase 2의 **플랜 step** 결과물입니다. 정리 step에서 phase 1 플랜과 같은 네 가지를 정했고, 여기에 적습니다.
- 아키텍처
- API
- DB 스키마
- 디자인 언어

용어(phase, step, 호출)는 [phase 1 플랜](phase-1.md)과 같습니다.

## 목표

- "이 행사 언제 끝나?"에 일정 데이터를 보고 17:00이라고 답합니다.
- 식당은 미리 모은 스냅샷에서 찾은 곳만 추천합니다. 조건이 모자라면 먼저 되묻습니다.
- 한 턴에서 일어난 호출을 순서, 시간, 토큰과 함께 볼 수 있습니다.
- 도구가 실패하거나 호출이 많아지면 지어내지 않고 멈춥니다.

## 아키텍처

```
브라우저 ── POST /api/sessions/:id/messages ──▶ 서버
                                               chat.ts  한 턴 = 루프
                                                 ├─ gemini.ts   generate(contents, tools)
                                                 ├─ tools.ts    레지스트리: 선언 + run
                                                 │                └─ fixtures/*.json (읽기 전용)
                                                 └─ store       messages + turns, steps
```

- **루프는 서버 코드입니다.** 모델은 부를 도구와 인자를 요청만 합니다. 무엇을 실행할지, 몇 번까지 허용할지는 서버가 정합니다.
- **모델 경계를 바꿉니다.** phase 1의 `ChatModel.reply(history) → string`을 지우고 아래 `AgentModel`로 바꿉니다. 호출하는 곳과 테스트도 같은 커밋에서 옮깁니다.

  ```ts
  type Content = { role: 'user' | 'model'; parts: Array<Record<string, unknown>> };
  type ModelReply = {
    content: Content;                               // candidates[0].content 그대로
    calls: Array<{ name: string; args: unknown }>;  // functionCall parts
    text: string;                                   // thought가 아닌 text parts
    tokensIn: number | null;                        // usageMetadata.promptTokenCount
    tokensOut: number | null;                       // usageMetadata.candidatesTokenCount
  };
  type AgentModel = { name: string; generate(contents: Content[], tools: ToolDeclaration[]): Promise<ModelReply> };
  ```

- **thought signature.** Gemini 3 모델은 도구 요청에 서명을 담아 보냅니다.
  - 모델 응답 `content`는 받은 그대로 이번 턴 이력에 붙입니다.
  - 도구 결과는 `{ role: 'user', parts: [{ functionResponse: { name, response } }] }`로 붙입니다. functionCall에 `id`가 있으면 functionResponse에도 같은 `id`를 담습니다.
  - functionCall만 골라 새 객체를 만들면 서명이 빠지고, 다음 호출이 거절됩니다.
- **레지스트리.** 도구마다 선언(이름, 설명, 인자 스키마)과 `run`을 한 표에 둡니다. 루프에는 도구별 분기가 없습니다. `run`의 결과는 둘 중 하나입니다.
  - `{ kind: 'result', count, response }`: 결과를 모델에 돌려줍니다.
  - `{ kind: 'stop', question, options }`: ask_user입니다. 턴을 멈춥니다.
  - 인자가 틀리면 `run`이 짧은 이유와 함께 실패합니다.

## 도구

| 도구 | 인자 | 하는 일 | count |
|---|---|---|---|
| `get_schedule` | 없음 | 행사 날짜, 시작·종료 시각, 장소, 프로그램 | 프로그램 수 |
| `search_places` | `day` (mon…sun, 필수), `after` ("HH:MM"), `category` | 역삼역 근처 식당 17곳 스냅샷에서 그 요일·시각에 영업 중인 곳을 종류로 거릅니다 | 찾은 곳 수 |
| `ask_user` | `question`, `options` (2–4개) | 조건이 모자라면 되묻고 턴을 멈춥니다 | 선택지 수 |

- **설명 문장에는 언제 쓰는지를 적습니다.** 모델은 이 문장을 보고 도구를 고릅니다. phase 3에서 점수를 바꾸는 가장 쉬운 손잡이도 이 문장입니다.
- **`search_places`의 영업 판단**
  - 영업시간(`hours`) 안이어야 하고, 휴게시간(`breaks`) 밖이어야 합니다.
  - 라스트오더(`lastOrder`)가 있으면 그 시각까지여야 합니다.
  - 마감이 개점보다 이르거나 같으면 자정을 넘긴 것으로 봅니다. 새벽 시각은 전날 밤부터 이어진 영업도 봅니다.
  - 경계: 개점은 넣고 마감은 넣지 않습니다. 휴게는 시작부터 끝 전까지입니다.
  - `after`가 없으면 그 요일에 영업시간이 있는 곳을 모두 돌려줍니다. 영업시간이 없는 요일은 닫은 것으로 봅니다.
- **`search_places`의 빈 결과.** 목록에 없는 `category`는 오류가 아니라 0곳입니다. 0곳도 성공한 호출입니다. 결과는 스냅샷 순서이고 개수 제한이 없습니다.
- **`get_schedule` → `search_places`.** 식당을 찾을 때는 일정의 `event.dayOfWeek`와 `event.end`를 `day`와 `after`로 씁니다. 이 순서는 `get_schedule` 설명에 적습니다.
- **`ask_user`의 선택지 수**(2~4개)는 인자 설명과 `run`의 검사로 지킵니다. 스키마에는 개수 제한이 없어서, 5개가 오면 `ToolError`이고 턴은 `error`로 멈춥니다.
- **`search_places`의 종류 목록**은 스냅샷에 있는 값에서 만들어 설명에 넣습니다. 손으로 적지 않습니다.
- **식당 데이터는 지도 API가 아니라 스냅샷입니다.** 행사장 와이파이에서 수십 명이 같은 외부 API를 부르면 실패하기 쉽기 때문입니다. 스냅샷에는 출처와 수집일(2026-12-03)이 있습니다.

## 한 턴의 흐름

1. 질문을 `messages`에 저장합니다.
2. 저장된 메시지를 text parts로 바꿔 `contents`를 만듭니다.
3. 모델을 부릅니다. 도구 선언 세 개를 매번 함께 보냅니다.
4. 도구 요청이 있으면 레지스트리로 차례로 실행하고, 결과를 붙여 3으로 돌아갑니다.
5. 멈추면 모델 메시지 하나를 저장하고, 턴과 호출들을 한 트랜잭션으로 기록합니다.

| stop | 언제 | 저장하는 답 |
|---|---|---|
| `answer` | 도구 요청 없이 글이 왔을 때 | 모델의 글 |
| `ask_user` | 모델이 ask_user를 불렀을 때 | 되묻는 질문. 선택지는 버튼으로 보입니다. |
| `limit` | 5번째 모델 호출도 도구를 요청했을 때. 그 도구는 실행하지 않습니다. | 고정 문장 |
| `error` | 도구가 실패했을 때 | "확인하지 못했습니다"류의 고정 문장. 식당 이름을 말하지 않습니다. |

모델 호출 자체가 실패하면 턴을 `error`로 기록하고 phase 1처럼 502로 답합니다. 질문은 남고 답은 저장하지 않습니다.

## API

경로는 phase 1과 같습니다. `GET /api/sessions/:id`와 `POST .../messages`의 `session`에 `turns`가 붙습니다.

```ts
type Stop = 'answer' | 'ask_user' | 'limit' | 'error';
type Step =
  | { kind: 'model'; name: string | null; ms: number; ok: boolean; tokensIn: number | null; tokensOut: number | null; error: string | null }
  | { kind: 'tool'; name: string; args: unknown; ms: number; ok: boolean; count: number | null; error: string | null };
type Turn = { id: number; startedAt: string; ms: number; stop: Stop; steps: Step[] };
type SessionWithMessages = Session & { messages: Message[]; turns: Turn[] };
```

- 모델 호출의 `name`은 요청한 도구 이름이고, 여럿이면 쉼표로 잇습니다. 글로 답했으면 `null`입니다.
- `turns`는 시작 시각 순서입니다.
- 화면은 답 메시지를 `startedAt <= createdAt`인 마지막 턴에 붙입니다. `messages`를 바꾸지 않고 턴과 답을 잇는 규칙입니다.

## DB 스키마 v2

`messages`는 그대로 두고 두 테이블을 더합니다. `MIGRATIONS`에 v2를 덧붙여 `user_version`을 2로 올립니다. v1 DB는 행을 지키며 올라갑니다.

| 테이블 | 컬럼 |
|---|---|
| `turns` | `id`, `session_id` → sessions, `started_at`, `ms`, `stop` CHECK 네 값 |
| `steps` | `turn_id` → turns, `i`, `kind` CHECK `model`/`tool`, `name`, `args`, `ms`, `ok`, `count`, `tokens_in`, `tokens_out`, `error` |

`steps`의 한 줄이 호출 한 번입니다. 테이블 이름은 덱의 표기를 따릅니다.

**기록에는 과정만 남깁니다.**

| 남기는 것 | 남기지 않는 것 |
|---|---|
| 호출 종류와 순서 | 질문 원문 |
| 도구 이름과 인자 | 답변 본문 |
| ms와 토큰 | 도구 결과 본문 |
| 결과 건수와 성공 여부 | API 키 |
| 멈춘 이유 | ask_user의 질문 문장 |

ask_user는 인자 중 선택지만 남깁니다. 질문 문장은 답으로 이미 저장되고, 선택지는 새로고침 뒤에 버튼을 다시 그리는 데 필요합니다.

테스트로 기록에 질문 문자열, ask_user 질문, 키가 없음을 확인합니다.

## 디자인 언어

phase 1의 디자인 언어를 그대로 잇습니다. 시안은 https://claude.ai/artifact/3gqoKwewV4UkkkFZfpregp 의 Agent 아트보드입니다.

- **실행 기록 패널**
  - 헤더의 "실행 기록" 버튼으로 오른쪽 패널(`<aside>`)을 엽니다.
  - 1200px 이상에서는 처음부터 열려 있습니다. 그보다 좁으면 대화 위에 겹치고, 720px 아래에서는 전체 폭을 덮습니다.
  - 턴 탭(턴 1…n)이 있고, 마지막 턴이 선택된 채로 열립니다.
  - 요약 칸이 넷입니다. 턴 전체 시간, 모델 호출 "k / 5", 도구 호출 수, 멈춘 이유.
  - 호출마다 한 줄씩 보입니다. 앞 호출까지의 누적 시간에서 시작해 자기 시간만큼 막대를 그립니다.
  - 한 줄 아래에 보이는 것:
    - 모델 호출이면 토큰 수
    - 도구 호출이면 인자
    - 실패하면 이유
  - 맨 아래에 기록에 남기는 것과 남기지 않는 것을 한 줄로 적습니다.
- **도구 칩.** 답 위에 그 턴의 도구 호출마다 칩을 하나씩 둡니다.
  - `get_schedule`: "일정 확인"
  - `search_places`: "N곳 찾음"
  - `ask_user`: "선택지 N개"
  - 실패한 호출: "실패"
  - 칩을 누르면 그 턴의 실행 기록이 열립니다.
- **ask_user 버튼**
  - 되묻는 질문 아래에 선택지 버튼을 둡니다. 마지막 메시지일 때만 누를 수 있습니다.
  - 누르면 그 글이 다음 질문으로 갑니다. 고른 버튼은 눌린 채로 남습니다.
- **스냅샷 안내.** 식당을 찾은 턴의 답 아래에 "식당 정보는 미리 모은 스냅샷입니다. 방문 전 영업시간을 확인해 주세요."를 둡니다.
- **문구**
  - 인사말 아래: "도구로 일정과 식당을 찾아 답합니다."
  - 입력창 아래: "질문과 앞의 대화가 Gemini API로 전송됩니다. 한 턴에 모델을 최대 5번 부르고, 과정은 실행 기록에 남습니다."

시안에서 빼는 것:

| 시안 요소 | 빼는 이유 |
|---|---|
| 식당 카드 | 도구 결과 본문을 저장하지 않으므로 새로고침하면 다시 그릴 수 없습니다. 답 문장과 칩으로 대신합니다. |
| 좋아요·싫어요, 설정, 모델 선택 드롭다운, 업로드 버튼 | 실습에서 쓰지 않습니다. |
| "이 세션의 지난 턴" 목록 | 턴 탭이 같은 일을 합니다. |

## 작업 순서

덱의 2-1…2-4와 같습니다. 참가자는 `phase-2-start`에서 2-2부터 합니다. 플랜을 승인한 뒤 2-2부터 2-4까지 한 번에 구현하고, 앱에서 셋을 차례로 확인합니다.

| 작업 | 내용 | 누가 |
|---|---|---|
| 2-1 실행 기록 | 스키마 v2, 모델 호출 1회 기록, 실행 기록 패널 | `phase-2-start`에 들어 있습니다 |
| 2-2 get_schedule과 루프 | 도구 레지스트리에 get_schedule을 넣고, 모델이 요청한 도구를 실행해 결과를 붙여 다시 부릅니다. 모델 호출은 5회까지이고, 도구가 실패하면 지어내지 않고 멈춥니다 | 참가자 + 에이전트 |
| 2-3 search_places | 요일·시각·음식 종류로 식당 스냅샷을 거릅니다 | 참가자 + 에이전트 |
| 2-4 ask_user | 조건이 모자라면 선택지를 버튼으로 보이고 턴을 멈춥니다 | 참가자 + 에이전트 |

## 확인 step

**가짜 모델 테스트**(`npm test`, 네트워크 없음)

- 도구 없이 답 → `answer`, 모델 호출 1회
- get_schedule 뒤 답 → 모델, 도구, 모델. 두 번째 요청에 첫 응답의 content가 `thoughtSignature`까지 그대로 있습니다.
- ask_user → `ask_user`. 질문이 답으로 저장되고, 호출 인자에는 선택지만 남습니다.
- 도구 실패 → `error`. 고정 문장으로 답하고 모델을 다시 부르지 않습니다.
- 5회 한도 → `limit`. 모델 호출이 정확히 5회이고, 5번째 요청의 도구는 실행하지 않습니다.
- 모델 실패 → 502, 턴은 `error`
- search_places: 일요일 17:00 이후 한식 → 타닥타닥 솥밥, 장모님밥상, 장터 순대국 감자탕
- v1 DB가 행을 지키며 v2로 올라갑니다.
- 기록에 질문 문자열, ask_user 질문, 키가 없습니다.

**실제 Gemini**(완료 기준, 앱과 로그 뷰에서)

1. "언제 끝나?"에 17:00이 나옵니다. 로그에 get_schedule 호출이 있습니다.
2. 조건 없이 저녁을 물으면 먼저 되묻습니다. ask_user 버튼이 보입니다.
3. 추천한 식당이 모두 그 턴의 search_places 결과에 있습니다.
4. 도구가 실패하면 식당 이름을 말하지 않습니다(`stop = error`). 가짜 모델 테스트로 확인합니다.
5. 모델 호출 5회에서 멈춥니다(`stop = limit`). 가짜 모델 테스트로 확인합니다.

## 구현하며 바꾼 것

구현과 리뷰에서 플랜과 다르게 정한 것입니다. 이 문서에도 반영했습니다.

| 바꾼 것 | 이유 |
|---|---|
| `get_schedule` 선언에 `parameters`를 넣지 않습니다. `ToolDeclaration.parameters`는 선택입니다. | 인자가 없는 도구에 빈 object 스키마를 보내지 않으려고 합니다. |
| 목록에 없는 `category`는 실패가 아니라 0곳으로 돌려줍니다. 타입이 틀린 인자는 그대로 실패입니다. | 모델이 다른 종류로 다시 찾을 수 있습니다. |
| 모델 호출이 다른 이유로 실패해도 턴을 `error`로 남깁니다. 이때는 500입니다. | 실패한 턴도 로그에서 보여야 합니다. |
| ask_user는 기록에 선택지만 남깁니다. | 리뷰에서 찾았습니다. 질문 문장이 답 본문과 같아 "답 본문은 남기지 않는다"와 부딪혔습니다. |
| 턴을 시작 시각 순서로 돌려줍니다. | 리뷰에서 찾았습니다. 저장은 턴이 끝날 때 하므로 id 순서는 끝난 순서입니다. |
| functionCall의 `id`를 functionResponse에 돌려줍니다. | 리뷰에서 찾았습니다. Gemini가 id를 보내면 짝을 맞춰야 할 수 있습니다. |

## 정한 질문

- 참가자는 어디서 시작하나요? `phase-2-start`에서 시작합니다. 여기에는 phase 1 전부와 2-1 실행 기록(스키마 v2, 모델 호출 1회 기록, 실행 기록 패널)이 들어 있습니다. 참가자는 2-2 get_schedule과 루프, 2-3 search_places, 2-4 ask_user를 한 번에 구현하고 앱에서 셋을 확인합니다. 실습 순서는 [02-agent.md](../stages/02-agent.md)에 있습니다.
