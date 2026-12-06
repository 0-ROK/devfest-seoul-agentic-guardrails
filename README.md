# DevFest Seoul 안내 챗봇

DevFest Seoul 2026 핸즈온 「주도권을 지키는 에이전틱 코딩」의 실습 앱입니다. 채팅 앱 하나를 네 phase로 키웁니다. phase마다 정리 → 플랜 → 구현 → 확인, 네 step으로 일하고, 플랜은 `docs/plans/`에 남깁니다.

| 브랜치 | 들어 있는 것 | 언제 쓰나요 |
|---|---|---|
| `phase-1-start` | 채팅 앱에서 1-1, 1-2, 1-3을 뺀 것. 앱은 돌고, 질문 하나에 답 하나를 하지만 앞 대화를 기억하지 못하고 대화 제목도 정하지 않습니다 | 준비와 phase 1을 시작할 때 |
| `phase-2-start` | phase 1 전부 + 2-1 실행 기록: 스키마 v2, 모델 호출 1회 기록, 실행 기록 패널 | phase 2를 시작할 때 |
| `phase-3` | phase 2 + 러너, 채점기, 케이스 12개 | phase 3를 시작할 때, phase 4를 놓쳤을 때 |
| `phase-4` | phase 3 + 4-1 도구 검색, 4-2 찾은 라운드, 새 도구 케이스 3개 | phase 4를 마친 모습을 볼 때 |

요구사항은 `docs/stages/`에 있습니다. phase 1은 [docs/stages/01-chat.md](docs/stages/01-chat.md), phase 2는 [docs/stages/02-agent.md](docs/stages/02-agent.md), phase 3는 [docs/stages/03-bench.md](docs/stages/03-bench.md), phase 4는 [docs/stages/04-search.md](docs/stages/04-search.md)입니다. phase를 시작할 때마다 내 작업을 커밋하고 시작 브랜치로 갈아탑니다. 놓치거나 막혀도 다음 시작 브랜치로 갈아타면 따라올 수 있습니다.

## 실행

Node 22.13 이상이 필요합니다.

```bash
git switch phase-1-start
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

## 벤치마크

```bash
npm run bench
npm run bench:compare
```

`npm run bench`는 `bench/cases/`의 케이스를 실제 Gemini로 3번씩 돌려 채점하고 결과를 `bench/results/`에 저장합니다. `npm run bench:compare`는 최근 결과 두 개를 비교하고, 그림을 `bench/results/compare.html`에 씁니다. 자세한 내용은 [docs/stages/03-bench.md](docs/stages/03-bench.md)에 있습니다.
