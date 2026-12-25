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

### 검색 모델 실행 방식

`serve --search-backend`(또는 환경변수 `COMPANION_SEARCH_BACKEND`)로 고른다. 고르지 않으면 `onnx-mixed`이고, 변환한 모델이 없으면 로그를 한 줄 남기고 `torch`로 돈다. 직접 고른 `onnx-*`의 파일이 없으면 시작하지 않는다.

| 값 | 내용 |
|---|---|
| `torch` | PyTorch. 로컬 모델 캐시를 그대로 쓴다 |
| `onnx-fp32` | ONNX Runtime, 정밀도 그대로 |
| `onnx-mixed`(기본) | 임베딩은 8비트, 재정렬은 정밀도 그대로 |
| `onnx-int8` | ONNX Runtime, 8비트. 메모리가 가장 작지만 품질 관문을 넘지 못했다(관련 없는 기억을 더 자주 꺼냄) |

`onnx-*`는 먼저 모델을 변환해야 한다. 앱이 쓰는 `onnx-mixed` 구성은 다음 명령으로 만든다(데스크톱 앱이 부르는 것과 같다). HuggingFace 캐시에 원본이 없으면 `--download`를 줘야 내려받고(약 4.6GB), 변환 뒤 지운다. 진행은 stdout JSON 줄로 낸다.

    python -m companion_engine fetch-models --dest <data-dir>/models [--download]

 위치는 `--search-models-dir`(또는 `COMPANION_SEARCH_MODELS`), 기본은 `<data-dir>/models`다. 변환 파일은 커밋하지 않는다.

    python engine/scripts/convert_search_models.py --out DIR --precision int8
    python engine/scripts/convert_search_models.py --out DIR --precision fp32

품질 관문은 `python engine/eval/search_backend_gate.py --help`, 결과는 [R0 실측 결과](../docs/desktop/design/r0-findings.md)에 있다.

- [공급자 독립 LLM 인터페이스와 어댑터 경계](docs/model-boundary.md)

- [ChatGPT 구독으로 실행하기](docs/chatgpt-subscription.md)

- [설계 문서 안내와 실제 대화 파이프라인](docs/conversation-pipeline.md)

## 로컬 서버 접근 조건

서버는 루프백에만 묶지만, 사용자가 연 웹페이지도 루프백으로 요청을 보낼 수 있어 모든 GET·POST를 검사한다.

| 검사 | 거부 응답 |
|---|---|
| `Host`가 `127.0.0.1`·`localhost`·`[::1]`(포트 포함 가능)이 아니다 | 403 `forbidden_host` |
| `Origin`이 있고 `http://<Host>`와 다르다 | 403 `forbidden_origin` |
| 환경변수 `COMPANION_TOKEN`이 있는데 `Authorization: Bearer <토큰>`이 없거나 다르다 | 401 `unauthorized` |
| POST의 `Content-Type`이 `application/json`이 아니다 | 415 `unsupported_media_type` |

`COMPANION_TOKEN`을 쓰면 브라우저 검증 화면(`/`)은 404다. 화면의 SSE 연결이 토큰 헤더를 보낼 수 없기 때문이다. 토큰이 없으면 같은 PC의 다른 프로그램이 API를 부를 수 있다.

검증 화면은 SSE로 실제 텍스트 델타와 1~4개의 별도 메시지를 표시한다. GPT 구독 어댑터가 스트리밍을 지원하며, 미지원 모델은 완료 응답으로 동작한다. 로컬 서버의 /v1/metrics에서 단계별 지연·TTFT·후처리 상태를 확인할 수 있다. 감정 분석·기억 추출은 영속 큐의 별도 작업자가 처리한다.

## 앱이 관리하는 실행

데스크톱 앱은 엔진을 이렇게 띄운다.

    python -m companion_engine serve --port 0 --managed --app-version 0.2.0 --data-dir DIR

- stdout에는 JSON 줄만 낸다: `{"event":"listening","port":N}`, 검색 모델 예열이 끝나면(성공·실패 모두) `{"event":"ready"}`. 로그와 다른 출력은 stderr로 간다.
- stdin이 닫히면 진행 중인 쓰기를 마치고 종료 코드 0으로 끝난다. 앱이 죽어도 파이프가 닫히므로 고아 프로세스가 남지 않는다.
- 앱이 띄운 엔진은 캐릭터를 여러 명 둔다. 주소는 `/v1/characters/<id>/…`와 `POST /v1/roster`이고 아래의 `/v1/…` 예전 주소는 한 명만 띄운 검증 화면에서만 통한다([계약](../docs/desktop/design/engine-api.md) 7절).
- `/v1/health`의 `session_epoch`는 저장소를 새로 열 때(시작, `data.wipe`)마다 바뀐다. 클라이언트는 SSE 재연결 뒤 저장해 둔 값과 비교해 다르면 `reset`처럼 처리한다.
- `GET /v1/events?tail=N`은 마지막 N개 이벤트 앞에서 시작한다. 재연결 때는 `Last-Event-ID`가 우선한다.
