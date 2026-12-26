# 그림을 만들 때 넣는 기준 그림

[이미지 설계 14절](../../docs/desktop/design/images.md). 설치본에는 jpg만 담긴다.

| 파일 | 쓰임 | 원본 |
|---|---|---|
| `style.jpg` | 화풍. 모든 그림에 넣는다 | 화풍 패키지 V1.4의 `reference.png`, 위쪽을 768×768로 |
| `characters/liria.jpg` | 리리아의 기준 얼굴 | 같은 패키지의 `examples/liria.png`, 위쪽을 512×512로 |
| `characters/jiwoo.jpg` | 지우의 기준 얼굴 | 같은 패키지의 `examples/jiwoo.png`, 위쪽을 512×512로 |

출처: 프로젝트 소유자가 AI 이미지 생성 도구로 만들었고, 2026-12-27에 이미지 모듈의 기본값으로 정했다.

화풍을 바꿀 때는 `style.jpg`와 `src/main/images/recipe.ts`의 `STYLE`을 함께 바꾼다.
