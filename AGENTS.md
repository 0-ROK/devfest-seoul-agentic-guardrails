# 에이전트 작업 규칙

이 저장소는 DevFest Seoul 2026 핸즈온 「주도권을 지키는 에이전틱 코딩」의 실습 앱입니다. phase마다 요구사항은 `docs/stages/`에, 구현 전에 정한 플랜은 `docs/plans/`에 있습니다. phase 1은 `docs/stages/01-chat.md`, phase 2는 `docs/stages/02-agent.md`, phase 3 벤치마크는 `docs/stages/03-bench.md`, phase 4 도구 검색은 `docs/stages/04-search.md`입니다.

## 먼저 할 일

- 코드를 고치기 전에 계획을 보여 주고 사람의 승인을 기다립니다.
- 계획에는 바꿀 파일, 새 타입과 데이터 모양, 완료 기준마다 확인할 방법을 적습니다.
- 요구사항이 모호하면 추측하지 말고 묻습니다.

## 비밀

- `.env`와 `.env.*` 파일을 열거나 출력하지 않습니다. `cat .env` 같은 명령도 실행하지 않습니다.
- `GEMINI_API_KEY` 값을 읽거나 묻지 않습니다. 코드, 테스트, 로그, 커밋에도 넣지 않습니다.
- 테스트는 `fetchImpl`로 Gemini 응답을 흉내 내고 네트워크를 쓰지 않습니다. 실제 Gemini 호출로 확인할 일은 사람에게 부탁합니다.

## 코드 위치

| 파일 | 하는 일 |
|---|---|
| `src/server.ts` | HTTP 라우트, 오류 응답, 서버 시작 |
| `src/chat.ts` | 한 턴의 루프 (질문 저장, 모델을 최대 5번 부르며 요청한 도구 실행, 찾은 도구만 싣기, 답과 실행 기록 저장) |
| `src/tools.ts` | 도구 레지스트리 (`search_tools`, `ask_user`와 숨은 도구 다섯 개의 설명, 인자, 실행, 도구 검색) |
| `src/prompt.ts` | 시스템 지시 |
| `src/gemini.ts` | Gemini `generateContent` 호출과 도구 선언 전달 |
| `src/domain.ts` | 공용 타입과 `AgentModel`, `ChatStore` 경계 |
| `src/store/sqlite.ts` | SQLite 스키마 v2와 저장소 |
| `src/client/` | React 화면 |
| `src/bench/cases.ts` | 벤치마크 케이스 형식과 `bench/cases/*.json` 읽기 |
| `src/bench/run.ts` | 러너 (케이스마다 `sendMessage`로 한 턴, 3회 반복, 점수 집계) |
| `src/bench/grade.ts` | 채점 규칙 다섯 가지와 찾은 라운드 |
| `src/bench/report.ts` | 터미널 표, 결과 JSON 읽기, 비교 표 |
| `src/bench/html.ts` | 비교 그림 `compare.html` |
| `src/bench/cli.ts` | `npm run bench`, `npm run bench:compare` |
| `bench/cases/` | 사람이 쓴 벤치마크 케이스 |

- 새 의존성을 추가하기 전에 묻습니다.
- 행사 일정과 식당 데이터는 `fixtures/`의 파일을 그대로 씁니다. 데이터를 지어내거나 고치지 않습니다.
- `bench/cases/`는 읽기만 합니다. 케이스를 고치거나 더하거나 지우지 않습니다. 케이스는 사람이 씁니다.

## 끝내기 전에

- `npm run typecheck`와 `npm test`를 실행하고 결과를 그대로 보고합니다.
- 완료 기준마다 무엇으로 확인했는지 적습니다. 확인하지 못한 항목은 확인하지 못했다고 적습니다.
