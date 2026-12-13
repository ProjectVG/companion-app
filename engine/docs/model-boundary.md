# LLM 호출 경계

대화·기억·감정·관계의 비즈니스 계층은 ports.py의 계약만 사용한다.

- TextModel.request는 공통 메시지(user/assistant)와 시스템 지시를 받고 ModelText(text, usage)를 돌려준다. 공급자 인증, 전송, 제한, 오류 변환은 어댑터 책임이다.
- PersonaResponder는 기존 페르소나와 기억·감정·관계를 조립해 TextModel을 호출한다.
- EventAnalyzer와 기억 부품의 ModelBridge도 같은 TextModel 계약으로 분석과 추출을 요청한다.
- Companion은 Responder와 Analyzer를 주입받으며, 선택적인 UsageMeter에서 사용량을 받는다. 공급자 클라이언트나 Gemini 평가 예산 객체를 직접 참조하지 않는다.
- __main__.py는 실제 어댑터와 관측기를 선택해 주입하는 실행 조립부다.

GeminiModel과 CodexSubscriptionModel이 구현된 외부 모델 어댑터다. OpenAI API 연결도 같은 TextModel을 구현하는 별도 어댑터로 추가할 수 있다. 구독 사용량은 통화 비용이 없는 usage로 전달할 수 있다. 테스트에서 서로 다른 구독형·API형 대역을 동일한 Companion에 주입해 대화가 완료되는지 확인했다. Codex의 ChatGPT 로그인으로 실제 구독 응답과 공통 엔진 한 턴의 완료를 확인했다.

기존 코드의 GeminiResponder와 GeminiAnalyzer 이름은 호환 호출을 위해 유지한다. 신규 비즈니스 코드에서는 PersonaResponder와 EventAnalyzer를 사용한다.

## 스트리밍과 여러 메시지

선택 계약 StreamingTextModel.stream은 실제 TextDelta들을 내보낸 뒤 ModelText 하나로 성공을 확정한다. StreamingResponder.stream은 동일한 델타와 마지막 Reply를 제공한다. 종료 결과가 없으면 실패다. 공통 비즈니스 코드가 공급자 이벤트 이름이나 인증 방식을 해석하지 않는다. 스트리밍 미지원 공급자는 기존 request/generate로 동작하며 완성된 텍스트를 가짜 토큰으로 쪼개지 않는다.

Reply.messages는 선택적인 별도 메시지 목록이다. PersonaResponder가 모델의 명시적 메시지 경계를 해석하고 합쳐진 text와 1~4개 messages를 함께 반환한다. ModelBridge·EventAnalyzer는 구조화 분석을 위해 request를 계속 사용하며 메시지 분리 지시를 넣지 않는다.

공통 계측과 후처리의 잠금·정합성·실패 계약은 [대화 파이프라인](conversation-pipeline.md)에 정리했다.
