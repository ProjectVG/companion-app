# 컴패니언 대화 엔진

M1의 개발 루트다. 엔진 소스는 src/, 엔진 검증은 tests/, 동작 계약과 수용 기준은 docs/에서 관리한다. 대화 계약의 참조 구현과 테스트는 Python 표준 라이브러리를 사용한다. 패키징과 빌드 방식은 아직 정하지 않았다.

엔진이 대화 이력, 기억, 감정·관계 상태, 먼저 말 걸기 정책을 소유한다. 클라이언트는 사용자 입력과 설정 변경을 전달하고 응답과 알림을 표시한다. 클라이언트가 엔진의 저장 파일을 직접 수정하지 않는다. 첫 계약은 요청과 결과, 재전송, 장애 복구, 먼저 온 메시지 전달을 정의한다. 설정 변경과 기억 관리 요청은 runtime.py의 control 경로에서 처리한다.

- [대화 계약 v1](docs/conversation-contract.md)
- [엔진 수용 기준](docs/acceptance.md)

## 검증

저장소 루트에서 실행한다. UI, 네트워크, 모델, 외부 패키지는 필요하지 않다. Python 3.13.8에서 확인했다.

```sh
python -B -m unittest discover -s engine/tests -v
```

- [기존 연구의 인수 기준과 남은 통합 작업](docs/research-handoff.md)

- [현재 구현·검증 결과와 실제 실행](docs/implementation-status.md)

## 기억 부품 설치

저장소 루트에서 가상환경에 설치한다.

    python -m pip install -r engine/requirements.txt

기억 부품은 vendor/memlab에 고정 버전으로 포함돼 있다. 실행 시 bge-m3와 bge-reranker-v2-m3의 로컬 모델 캐시가 필요하며, 새 PC의 최초 모델 준비 절차는 아직 문서화 중이다.

- [공급자 독립 LLM 인터페이스와 어댑터 경계](docs/model-boundary.md)

- [ChatGPT 구독으로 실행하기](docs/chatgpt-subscription.md)

- [설계 문서 안내와 실제 대화 파이프라인](docs/conversation-pipeline.md)

검증 화면은 SSE로 실제 텍스트 델타와 1~4개의 별도 메시지를 표시한다. GPT 구독 어댑터가 스트리밍을 지원하며, 미지원 모델은 완료 응답으로 동작한다. 로컬 서버의 /v1/metrics에서 단계별 지연·TTFT·후처리 상태를 확인할 수 있다. 감정 분석·기억 추출은 영속 큐의 별도 작업자가 처리한다.
