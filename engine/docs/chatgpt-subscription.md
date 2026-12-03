# ChatGPT 구독 연결

CodexSubscriptionModel은 ports.TextModel 계약을 구현한다. 설치된 공식 Codex CLI의 ChatGPT 로그인을 사용하며, PersonaResponder·EventAnalyzer·기억 부품의 ModelBridge에 동일하게 주입한다.

## 실행

Codex CLI 0.164.0과 Windows의 공식 npm 패키지 네이티브 실행 파일에서 확인했다. 먼저 터미널에서 codex login status로 ChatGPT 로그인을 확인한다. 최초 인증이 필요하면 codex login을 수행한다.

저장소 루트의 PowerShell에서 실행한다.

    $env:PYTHONPATH = "engine/src"
    python -B -m companion_engine serve --responder codex --port 8766 --data-dir local-data

기본 모델은 gpt-6.2-sol이며 추론 강도는 low다. 개인 Codex 설정의 기본 모델과 무관하게 명시적으로 요청한다. 다른 모델을 지정하려면 --codex-model 옵션을 사용한다. 기억 부품의 의존성과 로컬 검색 모델 캐시는 기존 실행 조건과 같다.

## 요청 경계

매 요청은 새 임시 폴더에서 공식 codex app-server의 stdio JSON-RPC 세션으로 실행한다. initialize → account/read → config/read → thread/start → turn/start 순서로 요청하고 item/agentMessage/delta를 즉시 공통 TextDelta로 넘긴다. thread/start는 ephemeral=true, read-only, approvalPolicy=never로 설정한다.

ChatGPT 인증을 명시적으로 요구하고 account/read에서도 계정 유형을 확인한다. 자식 프로세스에서 OPENAI_API_KEY, CODEX_API_KEY, OPENAI_BASE_URL을 제외한다. 인증 관리·갱신은 기존 Codex 인증 저장소를 사용한다. 토큰을 앱 파일에 복사하지 않는다.

app-server는 exec의 --ignore-user-config를 지원하지 않는다. 앱·플러그인·셸·이미지·웹 도구를 끄고, 유효 설정에서 확인한 MCP 서버들을 스레드 설정으로 비활성화한다. 캐릭터 지시를 baseInstructions와 developerInstructions로 명시하고 저장소 지침의 크기를 0으로 설정한다. 예상하지 못한 도구 항목이나 서버 요청은 실패로 처리한다. 이 경로에도 Codex의 기본 컨텍스트 오버헤드는 남는다.

최종 agentMessage와 성공한 turn/completed가 모두 있어야 완료다. 부분 응답만 남으면 실패다. 시간 초과·로그인 필요·구독 한도·불완전 응답은 공통 오류로 변환하며 자동 반복하지 않는다. 종료 시 자식 프로세스와 파이프를 정리한다. 원문과 원본 오류 메시지는 운영 로그에 남기지 않는다.

기존 runner 주입 경계는 exec 기반 테스트 호환용으로 유지한다. 실제 실행의 request도 app-server 스트림에서 최종 결과를 모으므로 사건 분석·기억 추출 역시 같은 구독 인증을 사용한다.

## 사용량

usage의 billing은 chatgpt_subscription이다. CLI가 제공하는 입력·캐시·출력 토큰 수를 전달한다. API 통화 비용으로 환산하지 않는다. CLI 기본 컨텍스트의 오버헤드는 남아 있다.

2026-12-02 실제 합성 대화에서 common Companion → PersonaResponder → CodexSubscriptionModel 경로의 완료를 확인했다. 서하의 이름과 서점·고양이 설정이 답변에 반영됐으며, 해당 실행은 입력 17,976토큰, 캐시 입력 4,992토큰, 출력 62토큰을 보고했다. 이 한 건은 연결 성공의 근거이며 M1 전체 대화 품질의 판정은 별도다.

## 근거

- [Codex 비대화형 실행](https://developers.openai.com/codex/noninteractive)
- [Codex 인증](https://developers.openai.com/codex/auth)
- [공식 CLI 구현](https://github.com/openai/codex)

실제 델타 전달과 2026-12-02 지연 표본의 조건은 [대화 파이프라인](conversation-pipeline.md)에 기록했다.
