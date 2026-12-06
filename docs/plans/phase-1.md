# phase 1 플랜: 채팅 앱

빈 저장소(`phase-0`의 init 커밋)에서 시작해 한 번 묻고 한 번 답하는 채팅 앱을 만듭니다.

이 문서는 phase 1의 **플랜 step** 결과물입니다. 정리 step에서 사람이 정한 네 가지를 적고, 승인한 뒤 구현합니다.
- 아키텍처
- API
- DB 스키마
- 디자인 언어

| 용어 | 뜻 |
|---|---|
| phase | 앱이 자라는 큰 단위입니다. 브랜치 이름과 같습니다. phase 1 채팅 앱, phase 2 에이전트, phase 3 벤치마크. |
| step | 한 phase 안에서 일하는 순서입니다. 정리 → 플랜 → 구현 → 확인. |
| 호출 | 모델이나 도구를 한 번 부른 것입니다. phase 1에서는 한 턴에 모델 호출이 한 번입니다. |

## 목표

- 참가자가 키를 넣고 `npm start` 한 번으로 실제 Gemini와 대화합니다.
- 대화가 SQLite에 남아 서버를 다시 켜도 이어집니다.
- phase 2에서 도구와 실행 기록을 붙일 자리를 미리 비워 둡니다.
  - 모델은 `ChatModel` 경계 뒤에 둡니다.
  - 스키마는 마이그레이션 배열로 둡니다.

## 아키텍처

```
브라우저 (React, Vite 빌드)
  │  fetch /api/*  (같은 출처만)
  ▼
Node HTTP 서버  src/server.ts   127.0.0.1:PORT
  ├─ 한 턴      src/chat.ts     질문 저장 → 이력 읽기 → 모델 1회 → 답 저장
  ├─ 모델       src/gemini.ts   generateContent, x-goog-api-key 헤더
  │               └─ src/prompt.ts  시스템 지시
  └─ 저장소     src/store/sqlite.ts  node:sqlite, user_version 마이그레이션
공용 타입      src/domain.ts   Message, Session, ChatModel, ChatStore
```

- **키는 서버에만 있습니다.** 서버는 `.env`의 `GEMINI_API_KEY`를 읽고, 브라우저로는 보내지 않습니다. 키가 없으면 서버가 켜지지 않고 넣는 방법을 출력합니다. 데모 모드나 가짜 모델로 대신 켜지지 않습니다.
- **모델과 저장소는 경계 뒤에 둡니다.** `ChatModel`과 `ChatStore` 인터페이스로 나눕니다. 테스트는 가짜 `fetchImpl`이나 가짜 모델로 네트워크 없이 돕니다.
- **의존성:** 런타임은 React만 씁니다. 빌드에는 Vite와 TypeScript를 씁니다. 서버는 Node 22.13 이상의 내장 모듈만 씁니다(`node:http`, `node:sqlite`).
- **빌드:** `npm start`가 빌드한 뒤 서버를 켭니다. `npm test`도 빌드한 결과물(`dist/`)을 시험합니다.

## API

브라우저는 우리 서버만 부릅니다. POST는 `content-type: application/json`, 8 KB 이하, 같은 출처(`sec-fetch-site`)만 받습니다.

| 요청 | 본문 | 응답 |
|---|---|---|
| `GET /api/config` | | `{ model }` |
| `GET /api/sessions` | | `{ sessions: SessionSummary[] }`, 최근 수정순 50개 |
| `POST /api/sessions` | `{}` | `201 { session }`, 빈 대화 |
| `GET /api/sessions/:id` | | `{ session }`, 메시지 포함 |
| `POST /api/sessions/:id/messages` | `{ message }` | `{ session }`, 질문과 답 포함 |

```ts
type Message = { role: 'user' | 'model'; text: string; createdAt: string };
type Session = { id: SessionId; title: string; createdAt: string; updatedAt: string };
type SessionWithMessages = Session & { messages: Message[] };
type SessionSummary = Session & { messageCount: number };
```

오류는 `{ error: { code, message } }` 모양입니다. `message`는 화면에 그대로 보여 줄 한국어 문장입니다.

| code | status | 언제 |
|---|---|---|
| `INVALID_ORIGIN` | 403 | 다른 출처에서 보낸 요청 |
| `INVALID_CONTENT_TYPE` | 415 | JSON이 아닌 요청 |
| `BODY_TOO_LARGE` | 413 | 8 KB 초과 |
| `INVALID_JSON`, `INVALID_MESSAGE` | 400 | 깨진 JSON, 빈 질문 |
| `SESSION_NOT_FOUND`, `NOT_FOUND` | 404 | 없는 대화나 경로 |
| `MODEL_UNAVAILABLE` | 502 | Gemini 실패. 원인은 서버 로그에만 남기고 키는 남기지 않습니다. |
| `INTERNAL_ERROR` | 500 | 그 밖의 오류 |

## DB 스키마 v1

`PRAGMA user_version = 1`.

| 테이블 | 컬럼 |
|---|---|
| `sessions` | `id` TEXT PK (UUID v4), `title`, `created_at`, `updated_at` |
| `messages` | `id` INTEGER PK, `session_id` → sessions (ON DELETE CASCADE), `role` CHECK `user`/`model`, `text`, `created_at` |

- 인덱스는 두 개입니다: `messages(session_id, id)`, `sessions(updated_at)`.
- 마이그레이션은 배열 `MIGRATIONS`로 둡니다. `MIGRATIONS[n]`이 버전 n을 n+1로 올리고, 버전 하나를 트랜잭션 하나로 실행합니다. phase 2는 이 배열에 v2를 덧붙입니다.
- `role` 값은 Gemini API의 role 이름과 같습니다. 그래서 이력을 그대로 `contents`로 옮깁니다.
- 제목은 첫 질문의 앞 30자입니다.

## 디자인 언어

Gemini 웹 앱의 레이아웃과 모양을 따르고, 색과 그림은 Devfest Seoul 것을 씁니다. 시안은 https://claude.ai/artifact/3gqoKwewV4UkkkFZfpregp 의 Main 아트보드입니다.

- **배치**
  - 왼쪽 사이드바는 280px이고, 접으면 72px 레일이 됩니다.
  - 오른쪽에 대화가 있고, 본문 폭은 760px까지입니다.
  - 입력창은 아래에 붙습니다.
  - 720px 아래에서는 사이드바가 레일로 접힙니다.
- **모양**
  - 사이드바 항목은 알약 모양입니다. 현재 대화는 sky로 칠합니다.
  - 질문은 회색 말풍선(`#eff0f1`)에 담습니다.
  - 답은 말풍선 없이 Devfest 별 아바타 옆에 둡니다.
  - 입력창은 흰 알약입니다. 높이 64px, radius 32이고, 안에 모델 이름이 있습니다.
- **글자**
  - Google Sans Flex를 쓰고, 한글은 Noto Sans KR로 받습니다.
  - 인사말은 가는 글씨(300)로 최대 36px, 본문은 16px/1.6입니다.
- **색**

  | 토큰 | 값 |
  |---|---|
  | ink | `#1f1f1f` |
  | ink-2 | `#444746` |
  | mute | `#5f6368` |
  | surface | `#f7f8fa` |
  | sky | `#c3e8f6` |
  | sky-soft | `#eaf6fc` |
  | blue | `#477dc0` |
  | blue-deep | `#2d5a99` |
  | bubble | `#eff0f1` |

- **이름**
  - 봇 이름은 "DevFest 안내"이고, 아이콘은 Devfest 별입니다.
  - Gemini 로고와 이름은 쓰지 않습니다. 모델 이름만 입력창에 작게 보입니다.
- **상태**
  - 기다리는 동안 별이 돌고 "답을 만드는 중이에요"가 보입니다.
  - 오류는 대화 안 알림으로 보입니다.
  - 서버에 닿지 못하면 질문을 입력창에 되돌립니다.
- **접근성**
  - 모든 조작은 실제 `<button>`입니다.
  - 아이콘만 있는 버튼에는 `aria-label`을 답니다.
  - 한글 입력 중의 Enter(`isComposing`)로는 보내지 않습니다.

## 구현 순서

1. 공용 타입과 경계(`domain.ts`), 스키마 v1과 저장소
2. Gemini 호출과 시스템 지시
3. 한 턴(`chat.ts`)과 HTTP 라우트
4. React 화면
5. 문서: `docs/stages/01-chat.md`, `AGENTS.md`, `README.md`

## 확인 step

- `npm run typecheck`, `npm test`. 테스트는 네트워크를 쓰지 않습니다.
- 실제 Gemini로 다섯 가지를 봅니다.
  - 채팅
  - 새 채팅
  - 새로고침 뒤 대화 유지
  - 딥링크(`#/s/<id>`)
  - 폰 폭(390px)에서 가로 넘침이 없는지
- "이 행사 언제 끝나?"에 모델이 시각을 지어내는지 봅니다. 실습 1-3에서 시스템 지시 한 줄로 지어내지 않게 합니다. 그래도 답은 찾지 못합니다. 이것이 phase 1의 한계이고, phase 2에서 도구로 풉니다.

## 하지 않는 것

- 도구, 실행 기록, 로그 뷰는 phase 2에서 합니다.
- 로그인이나 여러 사용자는 다루지 않습니다. 서버는 127.0.0.1에서만 받습니다.
