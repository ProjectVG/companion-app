"""기억 작업 공용 예외. vendor를 가져오지 않고도 런타임이 참조할 수 있게 분리한다."""


class StaleMemoryWork(Exception):
    """삭제·정정·초기화 전에 시작한 추출 결과의 적용을 중단한다."""
