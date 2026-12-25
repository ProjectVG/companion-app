# 프로필 이미지 (2026-12-25)

소유자 결정: 캐릭터 이미지를 정하지 않았으면 AI가 만든다. 친구를 추가할 때 한 번, 사용자의 OpenAI 키를 쓴다. 키가 없으면 기본 그림이고, 직접 바꿀 수도 있다. [여러 캐릭터](characters.md) 4.1절의 "사진"을 이 문서가 대신한다(파일은 `photo.webp`가 아니라 `photo.jpg`).

## 1. 동작

- **보이는 순서:** 사용자가 정한 것 → 리리아 팩의 옷별 얼굴 → 자동으로 만든 것 → 색 바탕과 첫 글자. "AI로 생성"은 사용자가 누른 것이라 "정한 것"이다. 그래서 팩이 있는 리리아에게도 보인다.
- **보이는 곳:** 친구 목록, 채팅 목록, 방 머리와 말풍선, 프로필, 통화 창, 벨 창, 통화 목록, Windows 알림(직접 정했거나 만든 이미지만. 팩의 WebP는 알림에 넣지 않는다). 아직 추가하지 않은 친구는 첫 글자다.
- **자동 생성:** 친구를 추가했을 때와 첫 설정을 마쳤을 때(첫 친구)만 시작한다. 켤 때 명단을 훑지 않으므로 업데이트한 사용자의 친구에게는 요금이 나가지 않는다. 키가 없거나, 설정에서 껐거나, 이미 보이는 얼굴이 있으면 만들지 않고 나중에도 만들지 않는다.
- **한 번만:** 부르기 전에 캐릭터 폴더의 `photo.json`에 시도한 표시를 남긴다. 실패하거나 중간에 꺼져도 다시 부르지 않는다. 엔진이 아직 준비되지 않았으면 앱 설정 `portraitPending`에 두었다가 준비되면 시작한다. 한 캐릭터는 동시에 한 번만 부른다. 친구를 지웠다가 다시 추가하면 새 친구다.
- **프로필:** 이미지 선택(PNG·JPEG·WebP, 10MB 이하, 정사각형으로 자르기), AI로 생성·다시 생성(누를 때마다 요금), 이미지 제거.
- **안내:** 첫 설정의 키 입력 자리와 친구 추가 자리에 요금 안내, 설정 > AI 연결에 "자동 생성" 스위치(기본 켬).

## 2. 모델과 요금

2026-12-26에 코드는 공용 이미지 모듈 `desktop/src/main/images/`로 옮겼다([이미지](images.md)). 모델은 `provider.ts`의 `IMAGE_MODEL` 한 곳에 있다. 2026-12-25에 [이미지 생성 가이드](https://developers.openai.com/api/docs/guides/image-generation), [요청 형식](https://developers.openai.com/api/reference/resources/images/methods/generate), [요금](https://developers.openai.com/api/docs/pricing), [오류 코드](https://developers.openai.com/api/docs/guides/error-codes)에서 확인했다.

| 모델(중간 품질 1024×1024) | 출력 토큰 | 한 장 출력 요금 |
|---|---|---|
| `gpt-image-2.6-flare` | 1,449 | $0.043 |
| **`gpt-image-2.5-flare`(선택)** | 439 | $0.013 |

소유자가 1024×1024는 너무 크다고 해서 **816×816**으로 요청한다. 가이드의 조건(총 655,360픽셀 이상, 두 변 모두 16의 배수)을 만족하는 가장 작은 정사각형이다. 저장은 512 JPEG다.

**816×816 중간 품질은 출력 384토큰, 한 장 $0.0130이다**(2026-12-26 실측, 지시문 입력 291토큰 포함). 출력은 $30/100만, 글 입력은 $5/100만 토큰이다. 쓰는 동안의 값은 로그의 `image.usage`(글 입력·그림 입력·출력 토큰 수)와 설정의 사용량에서 확인한다. ([flare 모델 페이지](https://developers.openai.com/api/docs/models/gpt-image-2.5-flare))

요청: `POST /v1/images/generations`에 `model, prompt, n:1, size, quality:"medium", output_format:"png", background:"opaque"`. 답은 `data[0].b64_json`.

| 상황 | 가리는 법 | 안내 |
|---|---|---|
| 키 오류 | 401 | 키 확인 |
| 조직 인증 | 4xx이고 오류 문장에 "verif". **코드는 문서에 없다** | 콘솔에서 인증 |
| 모델 권한 | 403, 404, `model_not_found` | 콘솔에서 권한 확인 |
| 한도·잔액 | 429 `insufficient_quota`·`*_limit_exceeded`, `billing_hard_limit_reached` | 결제 설정 |
| 요청 과다 | 그 밖의 429 | 잠시 후 |
| 안전 거부 | `moderation_blocked` | 다시 시도하거나 직접 선택 |
| 연결 끊김 | 요청 실패, 180초 초과 | 연결 확인 |

## 3. 지시문

화풍은 하나다: **팝 일러스트풍**. 굵고 또렷한 선, 평평한 셀 채색, 채도 높은 포인트 색. 사람에게는 둥근 얼굴, 반짝이는 큰 눈, 작은 코, 굵은 머리카락 하이라이트를 더하고 회화 같은 채색, 반실사 얼굴, 긴 코, 짙은 속눈썹, 뿌연 빛을 뺀다. 2026-12-26에 첫 그림이 "여성향 로맨스 판타지풍"이라는 소유자 의견을 받고, 같은 캐릭터와 구도로 미소녀 게임풍·러브코미디 애니풍·팝 일러스트풍을 그려 비교한 뒤 소유자가 골랐다. 비교 그림에 있던 덧니와 고양이 같은 웃음은 화풍에 넣지 않았다. 표정은 캐릭터마다 다르다(`mood`). 작게 보이므로 얼굴이 높이의 절반쯤 차고, 머리와 턱이 가운데 영역에 들어오게 가장자리에 여백을 둔다. 배경은 정사각형의 네 모서리까지 채우고 테두리·틀·비네트를 넣지 않는다. 지시문에 원(circle)이라는 말은 쓰지 않는다. 쓰면 모델이 원을 그린다. 성인의 얼굴과 비율, 캐릭터에 맞는 단정하고 노출 없는 옷, 글자·로고 없음, 실존 인물·작가·작품 흉내 금지.

표정, 각도, 빛, 배경, 소품은 만들 때마다 앱이 목록에서 고른다. 캐릭터 파일의 `mood`에 적은 항목은 공통 목록 대신 쓴다([이미지](images.md) 2·12절).

캐릭터 부분은 캐릭터 파일의 `appearance`다. 없으면 나이, 처음 한 번 정한 외모, 성격, 소개를 쓴다. 엔진의 `roster.portrait`가 `appearance`, 나이, 성격, 소개, `mood`만 돌려준다. **이름, 호칭, 대화, 기억, 내 이름은 보내지 않는다.** `appearance`는 답장 지시문(`persona_prompt.py`)이 읽지 않는 항목이라 말투에 영향이 없다. 사용자가 직접 만든 캐릭터는 사용자가 적은 성격·소개가 그대로 간다.

리리아와 지우는 원본에 `appearance`를 더하고 `version`을 1.1.0으로 올렸다. 그래야 이미 있는 친구의 바탕이 바뀌어 "AI로 생성"이 외모를 쓴다.

## 4. 저장

- `engine/characters/<id>/photo.jpg`(512×512 JPEG)와 `photo.json`(누가 정했는지, 어디서 온 그림인지, 자동 시도 여부, 고른 조합). AI가 만든 것은 `images/face.jpg`에도 둔다. main이 쓴다. 친구 삭제와 모든 데이터 삭제는 폴더를 지우므로 함께 사라지고, 대화 초기화는 남긴다.
- 받은 파일은 앞 바이트로 형식을 보고(SVG 거절), 화면의 canvas에서 자른 뒤 main이 다시 인코딩한다. EXIF 같은 메타데이터는 남지 않는다.
- 화면은 경로를 모른다. `pack://face/<id>?v=<시각>`으로만 읽는다.
- **내보내기에는 넣지 않는다.** 지금 내보내기는 대화와 기억의 JSON이고, 화면의 설명도 그렇게 적혀 있다. 이미지는 데이터 폴더에 파일로 있다.
- 로그에는 실패 종류와 상태 코드, 성공한 응답의 토큰 수(숫자)만 남긴다. 진단 파일에도 이미지·지시문·키가 들어가지 않는다.

## 5. 고른 방법

| 정할 것 | 고른 것 | 다른 방법 | 이유 |
|---|---|---|---|
| 저장 | main이 캐릭터 폴더에 씀 | 엔진 요청으로 보냄 | 삭제가 폴더와 함께 끝나고, 이미지를 HTTP로 나를 일이 없음 |
| 이미지 처리 | canvas로 자르고 [`nativeImage`](https://www.electronjs.org/docs/latest/api/native-image)로 JPEG | `sharp` 의존성 | 네이티브 패키지를 늘리지 않음. `nativeImage`는 PNG·JPEG만 읽어 WebP는 화면이 풀어 줌 |
| 화면에 주기 | 지금의 `pack:` 방식에 `face` 주소 추가 | 상태에 data URL | CSP를 그대로 두고, 상태 전달이 가벼움 |
| 자르기 | 작은 canvas 대화상자 | 자르기 라이브러리 | 정사각 하나뿐이라 코드가 짧음 |
| 호출 | main의 `fetch` | OpenAI SDK | 요청 하나뿐이고, 앱의 연결 테스트와 같은 방식 |
| 자동 생성 시작 | 추가·첫 설정 사건 | 켤 때 이미지 없는 친구 찾기 | 훑으면 기존 사용자에게 몰래 요금이 나감 |

## 6. 시험

- 시험 화면(`COMPANION_TEST_DISPLAY`)이나 echo 응답기에서는 main이 OpenAI로 나가지 않는다. 시험은 `globalThis.__imageFetch`에 가짜 응답을 넣는다.
- `desktop/tests/unit/portraits.test.ts`, `desktop/tests/unit/images.test.ts`, `engine/tests/test_portrait_subject.py`, `desktop/e2e/portraits.e2e.mjs`(CI에 포함).
- 2026-12-26에 소유자가 `measure-image-cost.mjs`로 실제 호출을 한 번 했다([이미지](images.md) 6·12절). **확인하지 못한 것:** 원을 뺀 지시문으로 그린 그림, 조직 인증 오류의 실제 모양, Windows 알림의 이미지, 벨 창의 이미지(코드는 같은 부품).

## 7. 화면

시험에서 찍은 것이다. 그림은 코드로 칠한 도형이다: [친구 목록](mockup/portraits/2-friends.png), [프로필](mockup/portraits/5-profile-error.png), [자르기](mockup/portraits/6-crop.png), [설정](mockup/portraits/7-settings-ai.png), [통화](mockup/portraits/8-call.png).
