# ChatGPT 구독 연결

CodexSubscriptionModel은 ports.TextModel 계약을 구현한다. 설치된 공식 Codex CLI의 ChatGPT 로그인을 사용하며, PersonaResponder·EventAnalyzer·기억 부품의 ModelBridge에 동일하게 주입한다.

## 실행

Codex CLI 0.164.0과 Windows의 공식 npm 패키지 네이티브 실행 파일에서 확인했다. 먼저 터미널에서 codex login status로 ChatGPT 로그인을 확인한다. 최초 인증이 필요하면 codex login을 수행한다.

저장소 루트의 PowerShell에서 실행한다.

    $env:PYTHONPATH = "engine/src"
    python -B -m companion_engine serve --responder codex --port 8766 --data-dir local-data

모델을 지정하려면 --codex-model 옵션에 해당 구독에서 사용할 수 있는 모델 ID를 준다. 생략하면 설치된 CLI의 기본 모델을 사용한다. 기억 부품의 의존성과 로컬 검색 모델 캐시는 기존 실행 조건과 같다.

## 요청 경계

매 요청은 새 임시 폴더에서 codex exec로 실행한다. 명시적으로 ChatGPT 인증을 요구하고 자식 프로세스의 OPENAI_API_KEY, CODEX_API_KEY, OPENAI_BASE_URL을 제외한다. 인증 토큰 관리와 갱신은 Codex가 담당한다.

사용자 설정 로딩, 앱·플러그인·셸·이미지 도구, 웹 검색을 비활성화하고 read-only 샌드박스를 사용한다. 저장소의 개발 지침을 모델 대화에 넣지 않으며, 요청 본문은 표준 입력으로 전달한다. 임시 파일에는 고정된 생성기 지시만 쓰고 호출 종료 후 제거한다. --ephemeral로 Codex 대화 파일의 저장을 끈다. CLI의 기존 인증 저장소는 그대로 사용한다.

최종 응답과 turn.completed가 모두 있어야 성공으로 판정한다. 시간 초과, 로그인 필요, 구독 한도 도달, 불완전한 응답은 공통 ResponderError로 변환한다. 앱이 자동으로 요청을 반복하지 않는다. 원본 CLI 오류 메시지는 운영 로그에 남기지 않는다.

## 사용량

usage의 billing은 chatgpt_subscription이다. CLI가 제공하는 입력·캐시·출력 토큰 수를 전달한다. API 통화 비용으로 환산하지 않는다. CLI 기본 컨텍스트의 오버헤드는 남아 있다.

2026-12-02 실제 합성 대화에서 common Companion → PersonaResponder → CodexSubscriptionModel 경로의 완료를 확인했다. 서하의 이름과 서점·고양이 설정이 답변에 반영됐으며, 해당 실행은 입력 17,976토큰, 캐시 입력 4,992토큰, 출력 62토큰을 보고했다. 이 한 건은 연결 성공의 근거이며 M1 전체 대화 품질의 판정은 별도다.

## 근거

- [Codex 비대화형 실행](https://developers.openai.com/codex/noninteractive)
- [Codex 인증](https://developers.openai.com/codex/auth)
- [공식 CLI 구현](https://github.com/openai/codex)
