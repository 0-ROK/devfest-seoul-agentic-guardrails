# 주도권을 지키는 에이전틱 코딩

작은 챗봇을 실행하고, 세 개의 변경을 검토하면서 사람이 AI 코딩의 주도권을 어떻게 지키는지 연습합니다. 챗봇은 Google AI Studio에서 발급한 키로 Gemini API를 호출할 수 있습니다. 키가 없으면 외부 호출 없이 모의 응답으로 동일한 PR을 실습합니다. npm 의존성 설치가 필요 없습니다.

## 시작하기

Git과 Node.js 18 이상이 필요합니다. 이 레포를 복제한 뒤 아래 명령을 실행합니다.

```sh
npm test
npm start
```

터미널에 표시된 로컬 주소를 브라우저로 엽니다. 입력란에 `시간`, `장소`, `주차`를 각각 보내 보세요. PR 2부터 `시간`과 `장소`만 모델에 전달됩니다. `주차`는 서버가 먼저 거절하고, 기대한 공개 문장과 다른 모델 출력은 표시하지 않습니다. PR 3부터 화면과 터미널에서 허용·거절 이유를 확인할 수 있습니다. 변경마다 서버를 다시 시작해 같은 흐름을 비교합니다. 내 장비에서 실행이 안 되면 옆 사람과 화면을 공유하고 같은 테스트와 diff를 검토합니다.

## Google AI Studio 키로 Gemini 실행

1. [Google AI Studio API 키](https://aistudio.google.com/apikey)에서 실습용 키를 발급합니다.
2. 키를 **서버를 띄우는 터미널**의 `GEMINI_API_KEY` 환경 변수에만 지정합니다. 브라우저 입력란, AI 코딩 도구, 스크린샷, Git 커밋에 키를 붙이지 마세요.
3. `npm start` 후 화면의 모드 표시를 확인합니다. API 호출이 어려우면 키를 설정하지 않은 새 터미널에서 실행합니다.

Bash에서는 키가 화면에 표시되지 않도록 입력할 수 있습니다.

```sh
read -rsp 'Gemini API key: ' GEMINI_API_KEY; echo
export GEMINI_API_KEY
npm start
```

PowerShell 7에서는 `$env:GEMINI_API_KEY = Read-Host -MaskInput "Gemini API key"` 후 `npm start`를 실행합니다. 키 없이 돌아가려면 Bash에서 `unset GEMINI_API_KEY`, PowerShell에서 `Remove-Item Env:GEMINI_API_KEY`를 실행하고 서버를 다시 시작하세요.

기본 모델은 `gemini-3.5-flash-lite`입니다. 프로젝트에서 사용 가능한 다른 모델이 필요하면 `GEMINI_MODEL`로 지정하세요. 가상 행사 질문만 사용하세요. Gemini 모드에서는 질문 또는 요청에 포함된 정보가 Google에 전송될 수 있습니다. 실습에 개인·회사 정보는 쓰지 않습니다. [키 사용 안내](https://aistudio.google.com/docs/api-key) · [Gemini REST 명세](https://aistudio.google.com/api-reference/generate-content) · [모델 목록](https://aistudio.google.com/docs/models)

## PR 지도

| 비교 | 주제 | 사람이 결정할 것 |
| --- | --- | --- |
| `main → lab/01-contract` | 계약을 먼저 고정 | 어떤 동작을 유지해야 하나? 테스트가 요구사항을 제대로 표현하는가? |
| `lab/01-contract → lab/02-boundary` | 서버 경계에서 정책 강제 | 허용·거절 기준은 무엇이며 모델을 신뢰하지 않아도 강제되는가? |
| `lab/02-boundary → lab/03-evidence` | 실행으로 검증 | 정상·거절 결과와 관측 기록을 보면 승인할 증거가 충분한가? |

각 PR은 바로 앞 단계만 바꿉니다. 실습 중에는 로컬에서 읽고 실행하거나, 별도 브랜치에 연습하세요. 진행자 워크숍 원본에는 병합하거나 직접 푸시하지 않습니다. GitHub의 PR 세 개는 각각 이전 단계를 기준으로 여는 **스택형 초안**입니다. 같은 효과를 로컬 Git으로도 볼 수 있습니다.

```sh
git diff origin/main..origin/lab/01-contract
git diff origin/lab/01-contract..origin/lab/02-boundary
git diff origin/lab/02-boundary..origin/lab/03-evidence
git switch --detach origin/lab/02-boundary
npm test
```

`origin`이 GitHub가 아닌 로컬 번들을 가리켜도 위 명령은 같습니다. 브랜치를 바꾸기 전 개발 서버를 중지하세요.

## 참고 발표

Lauren Tan, [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g), [AI Engineer 공식 발표록](https://ai.engineer/code/2026/talks/lauren-tan).
영상에서 2:03은 신뢰 피라미드, 5:00부터는 강제할 수 있는 아키텍처, 9:40부터는 런타임 검증을 다룹니다. 이 레포의 챗봇과 세 PR은 그 원칙을 실습으로 옮긴 별도 예제입니다. 해당 발표가 챗봇에 대한 범용 보안 대책을 제시하는 것은 아닙니다. 특히 이 실습의 정확한 문장 비교는 공개 FAQ에만 맞는 의도적으로 좁은 정책입니다. 임의의 질문을 받아야 하는 제품이라면 별도의 정책과 평가가 필요합니다. 실제 서비스에서 이처럼 고정된 FAQ만 보여준다면 모델 호출 없이 승인된 문장을 반환하는 방법도 비교해 보세요.
