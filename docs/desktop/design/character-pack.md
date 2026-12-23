# 캐릭터 팩 형식 v1

2026-12-14 · Claude Opus 5.5. 서하의 모습·장면·사진·목소리를 앱 코드와 분리한 로컬 폴더의 형식. [오버레이 설계](../m2-overlay-design.md) 3절의 초안을 세계 모델(사진·장면·피드)까지 넓혀 확정한다. 자산 목록은 [자산 계획](assets.md).

## 1. 원칙

- 팩은 **읽기 전용**이다. 앱·엔진 모두 팩에 쓰지 않는다.
- 렌더러는 `pack://` 프로토콜로만 읽는다(아키텍처 10절의 경로 검사). 엔진은 `--pack DIR`로 `pack.json`, `photos/photos.json`, `scenes/*/scene.json`, `feed/seed.json`만 읽는다(문맥용 설명).
- 팩이 비어 있거나 일부만 있으면 해당 기능만 꺼진다(아래 4절).
- 모든 JSON은 `desktop/src/shared/pack-schema.ts`(zod)와 `engine/.../world/pack_schema.py`가 같은 규칙으로 검증한다. 시험이 두 검증기에 같은 예제 팩을 넣어 결과가 같은지 본다.

## 2. 구조

```text
<pack>/
  pack.json
  avatar/
    model/            *.model3.json, *.moc3, textures/, physics3.json, motions/, expressions/
    avatar-map.json
    faces/            {outfit}-{expr}.png  (512px)
  scenes/
    shop/  scene.json  bg-{time}.webp  objects/*.webp
    home/  scene.json  …
  photos/  photos.json  *.jpg
  people/  people.json  *.png
  voice/   voice.json   (모델 경로 또는 음성 서버 화자 이름)
  sounds/  ring.ogg
  feed/    seed.json
  LICENSES/  *.md
```

## 3. 파일 스키마

### pack.json

```json
{
  "format": 1,
  "id": "seoha-official",
  "name": "서하",
  "version": "1.0.0",
  "character_id": "default",
  "min_app": "0.2.0",
  "rights": {
    "summary": "개인 시험용. 배포 금지.",
    "distributable": false,
    "items": [{"path": "avatar/", "holder": "…", "license": "LICENSES/avatar.md"}]
  }
}
```

- `character_id`가 엔진 캐릭터 id와 다르면 팩을 거부한다(`pack_invalid: character_mismatch`).
- `rights.distributable:false`인 팩은 진단 내보내기·스크린샷 도구에 그림을 포함하지 않는다.

### avatar-map.json

```json
{
  "renderer": "live2d",
  "params": {
    "mouth_open": "ParamMouthOpenY", "mouth_form": "ParamMouthForm",
    "eye_l": "ParamEyeLOpen", "eye_r": "ParamEyeROpen",
    "eye_smile_l": "ParamEyeLSmile", "eye_smile_r": "ParamEyeRSmile",
    "brow_l_y": "ParamBrowLY", "brow_r_y": "ParamBrowRY",
    "gaze_x": "ParamEyeBallX", "gaze_y": "ParamEyeBallY",
    "head_x": "ParamAngleX", "head_y": "ParamAngleY", "head_z": "ParamAngleZ",
    "body_x": "ParamBodyAngleX", "breath": "ParamBreath", "cheek": "ParamCheek"
  },
  "expressions": {
    "neutral": {}, "smile": {"eye_smile_l": 0.6, "eye_smile_r": 0.6, "mouth_form": 0.4},
    "think": {"brow_l_y": 0.3, "gaze_y": 0.5}, "sleepy": {"eye_l": 0.4, "eye_r": 0.4}
  },
  "outfits": {"shop": {"parts": {"PartApron": 1, "PartCardigan": 0}}, "home": {…}, "out": {…}},
  "props": {"book": {"parts": {"PartBook": 1}}, "mug": {"parts": {"PartMug": 1}}},
  "motions": {"idle": ["Idle_01", "Idle_02"], "wave": "Wave", "nod": ["Nod_01", "Nod_02"], "stretch": null},
  "hit_areas": {"head": {"y": [0, 0.22]}, "body": {"y": [0.22, 0.75]}},
  "mood_map": {"joy": "smile", "hurt": "sad", "dismay": "troubled"},
  "framing": {"overlay": {"scale": 1.0, "anchor_y": 0.95}, "call": {"scale": 1.6, "anchor_y": 0.55}}
}
```

- `params` 키는 앱이 정한 표준 이름(캐릭터 연출의 층이 이 이름으로 쓴다). 모델에 없는 키는 빼면 된다. 빠진 키를 쓰는 층은 조용히 건너뛴다.
- `expressions` 값은 표준 이름 기준의 목표값. `.exp3.json` 파일을 쓰려면 `{"file": "expressions/smile.exp3.json"}`.
- `motions` 값이 `null`이면 파라미터 연출로 대신한다.
- `mood_map`: 엔진 감정 키 → 표정 이름.

### scenes/{place}/scene.json

```json
{
  "place": "shop", "name": "느린 서가",
  "backgrounds": {"day": "bg-day.webp", "late": "bg-late.webp", "evening": "bg-evening.webp", "night": "bg-night.webp"},
  "size": [1920, 1080],
  "character": {"anchor": [0.62, 0.92], "scale": 0.8},
  "objects": [
    {"id": "shelf_poetry", "name": "시집 책장", "rect": [0.12, 0.28, 0.18, 0.42], "image": "objects/shelf.webp",
     "verbs": ["look"], "desc": "창가 쪽 시집 칸. {name:이/가} 좋아하는 시인 책이 있다"},
    {"id": "dust", "name": "먼지", "rect": [0.78, 0.18, 0.08, 0.1], "actor": "cat", "verbs": ["pet", "look"], "desc": "회색 고양이"}
  ],
  "ambient": {"rain_overlay": true, "window": [0.09, 0.23, 0.29, 0.33]}
}
```

- 좌표는 배경 크기 대비 비율(0~1). 창 크기에 맞게 cover로 그린다.
- **배경 키**는 장소와 관계없이 넷: `day`(10~16시), `late`(16~19시), `evening`(19시~잠들 때까지, 실내등), `night`(서하가 자는 시간·가게 문 닫힘). 아침(06~10시)은 `day` 그림에 디자인 시스템의 아침 빛을 얹는다. 가게의 `night`은 문 닫힌 그림(들어갈 수 없음), 집의 `night`은 불 꺼진 방. 없는 키는 가장 가까운 앞 키를 쓴다. 날씨는 그림을 따로 두지 않고 빛 층과 `ambient`(비 효과)로 바꾼다.

**선택 키(없으면 단일 배경·도형 고양이로 돌아간다. 모르는 앱은 무시한다)**: `layers.<시간대>.{back,mid,front}`는 시차용 깊이 3층 투명 WebP로, 세 장이 다 있는 시간대만 쓴다. `outside.<시간대>`(webp 한 장씩, 가게·서하네)는 나갈 때 잠깐 보이는 골목에서 본 정면 그림으로 있는 시간대만 쓰고 없으면 CSS 그라디언트가 대신한다. `ambient.window`는 창 영역 `[x,y,w,h]`(화면 비율)로 비 줄기를 이 안에만 그린다. 먼지 물건의 `sprite`는 `{image, frame:[w,h], rows:{sleep|tail|sit|walk:{row,frames,fps}}, spots:[[x,y,w,h]...]}`로 스프라이트 시트(오른쪽을 본다)와 앉는 자리들이다.
- `desc`는 엔진 문맥에 들어가는 설명이다(짧게, 80자 이하).
- `name`·`desc`(팩 이름·장면·물건·사진)에는 캐릭터 이름 대신 `{name}`·`{name:이/가}` 표식을 쓴다. 앱과 엔진이 읽을 때 지금 이름으로 채운다([names.md](names.md) 3.2·6절).

### photos/photos.json

```json
[{"id": "lunch-012", "file": "lunch-012.jpg", "tags": ["lunch", "gimbap"], "season": ["all"],
  "time": ["noon"], "weather": ["any"], "desc": "카운터 위 은박지에 싼 김밥 한 줄"}]
```

### people/people.json

```json
[{"id": "jieun", "name": "지은", "avatar": "jieun.png"}, {"id": "park", "name": "박 사장님", "avatar": "park.png"}]
```

이름은 엔진 캐릭터 파일의 `people`과 같아야 한다(검증).

### voice/voice.json

```json
{"engine": "qwen3-tts-fast", "speaker": "seoha", "model_dir": "model/", "language": "Korean", "speed": 1.0}
```

`model_dir`가 팩 밖을 가리킬 수 없다. 팩에 모델이 없고 사용자가 설정에서 모델 폴더를 따로 고르면 그것을 쓴다.

### feed/seed.json

첫날 피드 글 `[{id, account:"shop"|"personal", days_ago, photo_ids, caption, likes}]`. 엔진이 첫 실행 때와 `data.wipe` 직후에 SNS 표에 넣는다(엔진 API L2).

## 4. 빠진 부분이 있을 때

| 없는 것 | 결과 |
|---|---|
| 팩 전체 | 메시지·통화(글 자막)·피드(글만)·서재만. 레일의 얼굴은 이니셜 원. 같이 있기·놀러 가기·영상 통화 숨김 |
| avatar | 위와 같음 |
| scenes/{place} | 그 장소만 놀러 가기 목록에서 빠짐 |
| photos | 사진 없는 메시지·글만 |
| voice | 목소리 없음(설정에 안내) |
| people | 댓글 작성자는 이름 글자 원 |

## 5. 검증 오류

`pack_invalid` + `detail`: `missing_pack_json`, `format_unsupported`, `character_mismatch`, `schema:<파일>:<경로>`, `path_escape`, `file_missing:<경로>`. 서재 > 캐릭터 화면에 사람이 읽을 문장으로 보인다("pack.json의 character_id가 이 앱의 서하와 달라요").
