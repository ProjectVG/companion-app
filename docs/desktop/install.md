# 설치본

2026-12-15 · R7. **설치본은 아직 한 번도 만들어 보지 않았다.** 설정과 스크립트만 있고, 아래 "남은 일"이 먼저다.

## 만들기

```powershell
cd desktop
npm ci
npm run dist
```

`dist/SeohaCompanion-Setup-<버전>.exe`가 나온다. `dist`는 Python 런타임 받기 → 엔진 의존성 설치 → 라이선스 검사 → 앱 빌드 → NSIS 순서다.

남은 일(내려받기가 필요해 아직 안 함):

1. `npm install -D electron-builder@26.18` — 개발 의존성에 추가한다.
2. `desktop/scripts/python-runtime.json`의 `sha256`을 릴리스의 SHA256SUMS와 대조해 넣는다. 비어 있으면 `fetch-python`이 멈춘다.
3. `engine/requirements-desktop.in` 머리말의 명령으로 `requirements-desktop.lock`(해시 고정)을 만든다.
4. 번들 Python 3.12·torch 2.15로 엔진 시험을 돌린다. R0 실측은 3.13·torch 2.13이었다.

## 서명

코드 서명 인증서는 소유자 결정(비용)이라 **설치본은 서명하지 않는다.** 처음 실행하면 Windows SmartScreen이 "PC를 보호했습니다"를 띄운다. "추가 정보 → 실행"을 눌러야 설치된다. 받은 파일이 맞는지는 배포할 때 함께 적는 SHA256으로 확인한다.

## 담는 것과 두는 곳

| 항목 | 위치 |
|---|---|
| 앱, Python 런타임, 엔진·음성 서버 코드, 라이선스 | 설치 폴더 `%LOCALAPPDATA%\Programs\…`(사용자별 설치) |
| 대화, 기억, 설정, 검색 모델(첫 실행 때 받음) | `%APPDATA%\SeohaCompanion` |
| 로그 | `%LOCALAPPDATA%\SeohaCompanion\logs` |

**넣지 않는다:** Live2D 모델, Cubism Core, 캐릭터 팩(그림·음성), 음성 모델과 참조 음원, Warfarin 자산, 검색 모델.
Cubism Core가 없으므로 **이 설치본에서는 팩에 모델이 있어도 Live2D가 뜨지 않는다.** 오버레이는 안내 문구를, 방문·통화는 정지 그림을 보인다. 넣으려면 Core 재배포 라이선스를 소유자가 정해야 한다.

## 지우기

- 앱 삭제(Windows 설정 → 앱)는 프로그램만 지우고 대화와 기억은 남긴다.
- 전부 지우기는 앱의 서재 → 설정 → "모두 지우기". 폴더까지 없애려면 삭제 뒤 `%APPDATA%\SeohaCompanion`을 지운다.

## 업데이트

자동 업데이트는 서명 뒤에 켠다. 지금은 서재 → 정보 → "새 버전 확인"이 릴리스 페이지를 연다. 새 설치본을 그대로 실행하면 덮어쓴다.

데이터 형식이 바뀐 버전은 시작할 때 `%APPDATA%\SeohaCompanion\engine\backup\<날짜>.sqlite3`를 만든 뒤 옮긴다(E13). 옛 버전이 새 데이터를 만나면 열지 않고 "더 새 버전의 앱이 만든 데이터예요"를 보인다.
