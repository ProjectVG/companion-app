"""시험 팩의 자리 표시 사진을 만든다(실제 자산이 아니다). 표준 라이브러리만 쓴다."""
import json
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "pack"

# (id, 태그, 설명, 색)
PHOTOS = [
    ("coffee-01", ["coffee"], "자리 표시: 커피를 내리는 드립 포트", (150, 105, 70)),
    ("lunch-01", ["lunch"], "자리 표시: 카운터 위 은박지에 싼 김밥 한 줄", (120, 150, 90)),
    ("book-01", ["book", "new_books"], "자리 표시: 새로 들어온 헌책 더미", (160, 130, 100)),
    ("dust-01", ["dust"], "자리 표시: 계산대 위에서 조는 회색 고양이", (135, 135, 140)),
    ("shop-01", ["shop"], "자리 표시: 문 닫기 전의 가게 안", (110, 90, 120)),
    ("home-01", ["home"], "자리 표시: 불 켠 방의 라디오", (90, 100, 140)),
    ("walk-01", ["walk"], "자리 표시: 골목 위의 저녁 하늘", (200, 140, 110)),
]


def png(width, height, color):
    """대각선 띠 하나가 있는 단색 PNG."""
    light = bytes(min(255, c + 50) for c in color)
    rows = b"".join(
        b"\x00" + b"".join(light if abs(x * height - y * width) < width * 24 else bytes(color)
                           for x in range(width))
        for y in range(height))

    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


def main():
    (ROOT / "photos").mkdir(parents=True, exist_ok=True)
    pack = {"format": 1, "id": "test-placeholder", "name": "서하", "version": "0.0.1",
            "character_id": "default", "min_app": "0.2.0",
            "rights": {"summary": "시험용 자리 표시 그림", "distributable": True, "items": []}}
    (ROOT / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=2) + "\n",
                                    encoding="utf-8", newline="\n")
    items = []
    for index, (photo_id, tags, desc, color) in enumerate(PHOTOS):
        name = photo_id + ".png"
        size = (480, 360) if index % 2 == 0 else (360, 480)
        (ROOT / "photos" / name).write_bytes(png(*size, color))
        items.append({"id": photo_id, "file": name, "tags": tags, "season": ["all"],
                      "time": ["any"], "weather": ["any"], "desc": desc})
    (ROOT / "photos" / "photos.json").write_text(
        json.dumps(items, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
