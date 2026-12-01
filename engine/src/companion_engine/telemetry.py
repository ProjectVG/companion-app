"""선택적 로컬 집계(NFR-16).

- 기본 꺼짐. 켜져 있을 때만 기록한다. 끈 뒤 신규 기록 0건.
- 정해진 이벤트 이름과 평가 라벨만 받으므로 대화 원문·기억 내용이 들어갈 자리가 없다.
- 단위: 앱 버전 | 설정(모델·규칙) 버전 | 날짜 별 건수와 지연 합계.
- 기록이 실패해도 예외를 밖으로 내지 않는다(대화는 계속된다). 실패 수만 센다.
"""

import logging

EVENT_NAMES = frozenset({
    "turn.completed", "turn.failed", "turn.retried",
    "proactive.sent", "proactive.replied",
    "emotion.changed", "relationship.changed",
    "memory.corrected", "memory.deleted",
    "rating.out_of_character", "rating.abrupt_emotion", "rating.fits_relationship",
})
RATING_LABELS = frozenset({"out_of_character", "abrupt_emotion", "fits_relationship"})

log = logging.getLogger("companion_engine.telemetry")


class Telemetry:
    def __init__(self, db, is_enabled, *, app_version, config_version):
        self.db = db
        self._is_enabled = is_enabled
        self.app_version = app_version
        self.config_version = config_version
        self.dropped = 0

    def record(self, name, *, day, ms=0.0):
        if name not in EVENT_NAMES:
            raise ValueError("unknown telemetry event")
        try:
            if not self._is_enabled():
                return False
            bucket = f"{self.app_version}|{self.config_version}|{day}"
            with self.db.transaction() as conn:
                conn.execute(
                    "INSERT INTO telemetry (bucket, name, count, total_ms) "
                    "VALUES (?, ?, 1, ?) ON CONFLICT(bucket, name) DO UPDATE SET "
                    "count = count + 1, total_ms = total_ms + excluded.total_ms",
                    (bucket, name, float(ms)),
                )
            return True
        except Exception:  # noqa: BLE001 - 관측 실패가 대화를 멈추면 안 된다.
            self.dropped += 1
            log.warning("telemetry write failed")  # 원문·예외 메시지를 남기지 않는다.
            return False

    def summary(self):
        rows = self.db.execute(
            "SELECT bucket, name, count, total_ms FROM telemetry ORDER BY bucket, name")
        result = []
        for bucket, name, count, total_ms in rows:
            app, config, day = bucket.split("|")
            result.append({"app_version": app, "config_version": config, "day": day,
                           "name": name, "count": count,
                           "avg_ms": round(total_ms / count, 2) if count else 0})
        return result

    def delete_all(self):
        with self.db.transaction() as conn:
            conn.execute("DELETE FROM telemetry")
        self.db.compact()
