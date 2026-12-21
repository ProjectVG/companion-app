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
    """색 하나를 바탕으로 한 흐린 그라데이션 PNG(줄무늬·도형 없음). 위쪽은 밝고 아래쪽은 짙다."""
    def pixel(x, y):
        u, v = x / width, y / height
        glow = max(0.0, 1.0 - ((u - 0.3) ** 2 + (v - 0.25) ** 2) ** 0.5 * 1.6)  # 왼쪽 위의 빛
        shade = 0.55 + 0.45 * (1 - v)
        return bytes(max(0, min(255, int(c * shade + 70 * glow))) for c in color)
    return encode(width, height, pixel)


def face(size, color):
    """프로필 사진 자리: 흐린 바탕 위에 머리와 어깨 실루엣. 실제 얼굴 그림이 아니다."""
    cx = size / 2

    def pixel(x, y):
        u, v = x / size, y / size
        base = [c * (0.7 + 0.3 * (1 - v)) for c in color]
        head = ((x - cx) ** 2 + (y - size * 0.42) ** 2) ** 0.5 < size * 0.17
        body = y > size * 0.64 and ((x - cx) / (size * 0.38)) ** 2 + ((y - size * 0.98) / (size * 0.36)) ** 2 < 1
        if head or body:
            base = [c + (255 - c) * 0.35 for c in base]
        return bytes(max(0, min(255, int(c))) for c in base)
    return encode(size, size, pixel)


def encode(width, height, pixel):
    rows = b"".join(b"\x00" + b"".join(pixel(x, y) for x in range(width)) for y in range(height))

    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


# 사진 비율을 섞는다: 가로 4:3, 세로 4:5, 정사각, 와이드 16:9.
SIZES = [(480, 360), (384, 480), (480, 480), (640, 360)]


def main():
    (ROOT / "photos").mkdir(parents=True, exist_ok=True)
    pack = {"format": 1, "id": "test-placeholder", "name": "서하", "version": "0.0.1",
            "character_id": "default", "min_app": "0.2.0",
            "rights": {"summary": "시험용 자리 표시 그림", "distributable": True, "items": []}}
    (ROOT / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=2) + "\n",
                                    encoding="utf-8", newline="\n")
    (ROOT / "avatar" / "faces").mkdir(parents=True, exist_ok=True)
    (ROOT / "avatar" / "faces" / "home-neutral.png").write_bytes(face(256, (100, 135, 120)))
    items = []
    for index, (photo_id, tags, desc, color) in enumerate(PHOTOS):
        name = photo_id + ".png"
        size = SIZES[index % len(SIZES)]
        (ROOT / "photos" / name).write_bytes(png(*size, color))
        items.append({"id": photo_id, "file": name, "tags": tags, "season": ["all"],
                      "time": ["any"], "weather": ["any"], "desc": desc})
    (ROOT / "photos" / "photos.json").write_text(
        json.dumps(items, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
