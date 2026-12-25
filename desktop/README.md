# 데스크톱 앱 (R0 뼈대)

Electron 45 + electron-vite + React. 설계는 [docs/desktop/design](../docs/desktop/design/README.md), 실측은 [r0-findings.md](../docs/desktop/design/r0-findings.md).

## 실행

    npm install
    npx install-electron                     # Electron 45는 실행 파일을 따로 받는다
    npm run fetch-cubism-core -- --from <SDK>/Core/live2dcubismcore.min.js
    npm run dev                              # 처음은 의존성 최적화로 30초쯤 걸린다
    npm run build && npm start

Python은 PATH의 `python`을 쓰고 엔진 소스는 `../engine/src`다. 응답기는 `echo`(모의)라 모델을 부르지 않는다.

| 환경 변수 | 뜻 |
|---|---|
| `COMPANION_PYTHON`, `COMPANION_ENGINE_SRC` | 다른 Python·엔진 소스 |
| `COMPANION_USER_DATA` | 데이터·로그 폴더(기본 `%APPDATA%\ProjectVG Companion`) |
| `COMPANION_RESPONDER` | 비우면 저장한 키·모델과 검색 모델이 있을 때 OpenAI, 없으면 미연결. 개발·시험용 `echo`(모의 응답), `none` |
| `COMPANION_PACK_DIR`, `COMPANION_L2D_MODEL` | 캐릭터 팩 폴더(피드의 첫 글·사진, 오버레이 시험 모델)와 그 안의 model3.json 상대 경로. 시험 팩은 `../engine/tests/fixtures/pack` |
| `COMPANION_FEATURES` | 감춘 기능 켜기. `all` 또는 `feed,visit,together,video`. 비우면 대화만([기능 플래그](../docs/desktop/design/features.md)) |
| `COMPANION_OPEN_WINDOWS` | 시작할 때 함께 열 창(`overlay,call,ringing`). `overlay`는 `together`가 켜져 있어야 열린다 |

Cubism Core와 모델은 커밋하지 않는다(`vendor/`는 git 제외).

## 놀러 가기 (R6)

`COMPANION_PACK_DIR`의 팩에 `scenes/{shop,home}/scene.json`과 배경이 있고 `COMPANION_FEATURES`에 `visit`이 켜져 있으면 레일에 "놀러 가기"가 보입니다. 저장소의 시험 팩은 `tests/fixtures/scene-pack`(단색 도형)입니다.

```powershell
$env:COMPANION_PACK_DIR = "$PWD\tests\fixtures\scene-pack"; $env:COMPANION_RESPONDER = "echo"; $env:COMPANION_FEATURES = "all"; npm run dev
```

가게는 서하의 일과상 가게에 있을 때(화~일 11~22시)만 열리고, 집은 친밀도 0.5부터 열립니다.

## 아바타 문서

`src/renderer/avatar/avatar.html`은 Live2D만 그리는 문서다. 방문 장면과 영상 통화가 `character/AvatarFrame.tsx`로 틀에 넣는다.

- wasm과 `pack:` 읽기는 이 문서와 오버레이에만 열려 있다(`csp.ts`). 담는 창은 `frame-src 'self'`만 더하고, 틀 안의 이동은 이 문서 하나만 허용한다.
- 말은 `shared/avatar.ts`의 `load`·`state`·`speech`·`resize` 네 가지뿐이고 zod로 검사한다. 대화 글은 넘기지 않는다. 아바타는 `load`의 성공 여부만 답한다.
- 팩에 모델이 없거나 Cubism Core가 없으면 담는 화면의 정지 그림이 그대로 남는다.

## 화면 E2E (친구·채팅·통화·피드·설정)

```powershell
npm run build; node e2e/messenger.e2e.mjs --out <결과 폴더>
```

앱을 한 번 띄워 밝음·어두움·폭 900/1920·배율 150%·움직임 줄이기 캡처와 검사를 남깁니다. 사용자 화면을 가리지 않도록 보조 디스플레이에 포커스 없이 띄우거나(없으면 숨김), OS 마우스·키보드는 쓰지 않습니다.

## 설치본

`npm run dist`. 준비할 것과 담는 범위는 [설치본](../docs/desktop/install.md).

## 검색 모델

실제 응답기가 쓰는 검색 모델(`onnx-mixed`)은 `<데이터 폴더>/engine/models`에 둔다. 앱의 "검색 모델 받기"가 엔진의 `fetch-models`를 띄운다. HuggingFace 캐시에 원본이 있으면 그대로 변환하고, 없으면 약 4.6GB를 받아 변환한 뒤 지운다. 변환에는 파이썬 패키지 torch, transformers, onnx, onnxruntime이 필요하다.

## 시험

    npm run typecheck
    npm test        # 단위 + 실제 엔진(echo)과의 계약 시험

## 실측

    npm run build
    node scripts/r0/probe.mjs --pack <팩 폴더> --model <model3.json> --out <임시 폴더> [--mouse]
    pwsh scripts/r0/memory.ps1 -DataDir <임시 폴더> [-Pack <팩 폴더> -Model <model3.json>]

`--mouse`는 클릭 통과 확인을 위해 커서를 잠깐 옮긴다(클릭하지 않고 되돌린다).
