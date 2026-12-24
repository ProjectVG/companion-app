# 인수인계: M2 데스크톱 앱 마무리

작성 2026-12-22. 작업 루트 `D:\workspace\Project\AIChat\companion-app-m2` (브랜치 `feat/m2-desktop`, 모든 M2 PR의 대상).

**먼저 읽을 것:** [역할과 인계 규칙](../working-agreement.md), [M2 설계](m2-design.md), [제품 품질 기준](design/quality-bar.md), [빌드와 시험](design/build-and-test.md). 이 문서는 현재 상태와 할 일만 다룬다.

## 목표
서하가 실제 사람처럼 느껴지는 데스크톱 앱(M2)을 제품 품질로 끝낸다. 기능(R0~R7)은 끝났고, 이후 소유자 판정("시안처럼 도형으로 만든 소꿉장난")에 따라 같이 있기·놀러 가기·메신저를 제품 수준으로 끌어올렸다.

## 내린 결정
| 결정 | 이유 | 버린 안과 버린 이유 |
|---|---|---|
| 장면은 Blender 3D + 툰 렌더, CC0(Kenney 저폴리)만 | 시간대 4개 일관성, 물건 레이어·마스크 자동, 권리 깨끗 | 외주 대기(공백), 생성 이미지(일관성·권리) |
| 서하 Live2D는 외주만이 길 | 대체 수단 없음 | 개인 시험 모델 배포(권리상 불가) |
| Live2D가 없으면 서하를 그리지 않는다(도형 대역 금지) | 도형이 "소꿉장난" 판정의 핵심 | 원·덩어리 자리 표시 |
| 시험 규칙: 실제 마우스 금지, `COMPANION_TEST_DISPLAY=secondary|hidden`, 음소거, E2E는 묶음마다 1번, 같은 실패 3번째면 멈춤 | 소유자가 같은 PC에서 일한다. 반복 실행·소리·창이 방해됨 | 매 수정마다 앱 띄우기 |
| 말풍선은 말을 자르지 않는다. 옆 배치는 폭 220px 이상일 때만 | 글을 자르면 대화가 깨짐, 좁은 세로 띠는 읽기 어려움 | 줄임표, 120px 옆 배치 |
| CI(GitHub Actions, windows): engine·desktop·e2e(messenger, visit, overlay `--no-model`) | PR마다 자동 검증. Live2D·Cubism Core는 CI에 넣을 수 없음 | overlay 전체 E2E를 CI에(모델 필요) |

**지금 초점(2026-12-24 소유자 결정):** 대화(메시지와 음성 통화)에 집중한다. 피드·놀러 가기·같이 있기·영상 통화는 [기능 플래그](design/features.md)로 감췄다. 아래의 Live2D 외주와 놀러 가기 소리 결정은 급하지 않다.

## 현재 상태 (2026-12-22 확인)
| 항목 | 상태 |
|---|---|
| 앱 이름·캐릭터 이름 | 소유자가 "서하"를 쓰지 않기로 하고, 사용자가 정하고 바꿀 수 있게 하라고 결정(2026-12-23). 설계 [names.md](design/names.md), 구현·병합 완료(#32, b51bc80). 기본 이름 두 개와 바뀌지 않는 서비스 이름은 미정(지금은 임시로 `Companion`) |
| 아이콘 | "불 켜진 창"(`assets-src/icon/make_icon.py`). 소유자 선택 2026-12-22. 트레이에도 적용(#32). 2026-12-23 main으로 만든 설치 파일(420MiB, 금지 파일 0개)과 `Companion.exe`에 들어간 것을 확인 |
| main 병합 | 완료 (#29, 병합 커밋 8e0e576). 이후 M2 후속 PR도 feat/m2-desktop 대신 main 대상으로 할지는 다음 세션에서 정한다 |
| R0~R7 기능 | 병합 완료 (#4~#21) |
| 메신저·통화·피드 M1~M8 | 병합 (#23) |
| 놀러 가기 V1~V10 | 병합 (#22, #27, #28). V5 소리는 앱 합성음이라 청취 판단 필요 |
| 같이 있기 O1~O9 | 병합 (#24, #25). 로컬 E2E 17/17 |
| CI | 병합 (#26, #27). 세 작업 모두 초록, 약 5~8분 |
| 서하네 바깥 렌더 | 병합 (#28). 시간대 4장, 생성 스크립트 `assets-src/scenes/build_outside_home.py` |
| 서하 Live2D | 없음. 개인 시험 모델(치쿠와)로만 시험 |

## 할 일
1. (완료) 서하네 바깥 렌더 #28 병합.
2. 설치본을 실제로 설치해 확인([names.md](design/names.md) 7절 5번, 소유자 승인 필요): 바로가기 이름 바꾸기, 알림 위쪽의 앱 이름, 삭제 뒤 남는 바로가기.
3. **멈춤 지점(소유자 결정):** 아래는 소유자 확인 전에는 진행하지 않는다.
   - 서비스 이름, 기본 앱 이름, 기본 캐릭터 이름. 서비스 이름은 설치 파일과 Windows 앱 목록에 나오므로 첫 배포 전에 정한다
   - 서하 Live2D 외주 예산(국내 추정 250만~400만 원, 옷 3벌·표정 11개)
   - 놀러 가기 소리 청취 판단(합성음 유지 또는 CC0 녹음으로 교체)
   - 코드 서명 인증서, MaruBuri 글꼴 받기, 실제 모델(LLM) 비용·품질 확인, 실제 마이크 통화, 2주 사용 기록
4. 소유자 결정이 나면: 외주 모델이 오면 팩에 넣고 같이 있기·놀러 가기 E2E를 진짜 모델로 한 번씩 돌려 기준표(O·V)를 다시 확인한다.

## 관련 파일
- `docs/desktop/design/quality-bar.md` — 눈으로 보는 기준표와 상태
- `docs/desktop/design/build-and-test.md` — 시험·CI 범위, 시험 화면 규칙
- `docs/desktop/design/assets.md` — 자산 목록(A1~A13)과 외주 범위
- `assets-src/scenes/` — Blender 장면·사진·바깥 렌더 스크립트
- `desktop/e2e/` — messenger·visit·overlay E2E
- `.github/workflows/` — CI
- 공유 노트 `C:\Users\imdls\AppData\Local\Claude-Data\claude_pzs8sxrjxfjjc\side-session-notes\local_a6356b0b-36d2-4399-abbb-7d2550416a8c\` — 단계별 캡처(stage1~3, q-overlay, m-polish)
