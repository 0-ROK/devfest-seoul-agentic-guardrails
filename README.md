# DevFest Seoul 안내 챗봇

DevFest Seoul 2026 핸즈온 「주도권을 지키는 에이전틱 코딩」의 실습 앱입니다. 채팅 앱 하나를 세 phase로 키웁니다. phase마다 정리 → 플랜 → 구현 → 확인, 네 step으로 일하고, 플랜은 `docs/plans/`에 남깁니다.

| 브랜치 | 들어 있는 것 | 요구사항 |
|---|---|---|
| `phase-1` | 채팅 앱. 한 턴에 LLM 1회 | [docs/stages/01-chat.md](docs/stages/01-chat.md) |
| `phase-2` | 도구를 부르는 에이전트와 로그 뷰 | [docs/stages/02-agent.md](docs/stages/02-agent.md) |
| `phase-3` | 벤치마크 러너와 케이스 12개 | `docs/stages/03-bench.md` |

## 실행

Node 22.13 이상이 필요합니다.

```bash
npm install
cp .env.example .env
npm start
```

`.env`의 `GEMINI_API_KEY=` 뒤에 Google AI Studio에서 받은 키를 붙입니다. 키가 없으면 서버가 켜지지 않습니다. `npm start`는 빌드한 뒤 서버를 켜고, 터미널에 `gemini-3.5-flash-lite로 실행합니다: http://localhost:3000`을 출력합니다. 브라우저에서 이 주소를 엽니다.

![phase-1 실행 화면: Gemini가 행사 종료 시각을 지어내 답한 대화](docs/screenshots/phase-1-chat.png)

![phase-2 실행 화면: 일정을 확인하고 식당 스냅샷에서 찾은 곳만 추천한 대화와 실행 기록](docs/screenshots/phase-2-chat.png)

## 확인

```bash
npm run typecheck
npm test
```

테스트는 네트워크를 쓰지 않습니다.
