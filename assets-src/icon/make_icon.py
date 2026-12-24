"""앱 아이콘 'MIYOU 고리'를 만든다.

검은 둥근 사각형 위에 아래가 열린 고리. 왼쪽은 진한 파랑, 오른쪽은 밝은 파랑이고 위에서 겹친다.
기존 MIYOU 머리 그림(MIYOU_ai-voice-chat/docs/assets/readme)의 고리를 도형으로 다시 그렸다. 그림 파일은 쓰지 않는다.
앱 안의 고리(desktop/src/renderer/shared/ui/Logo.tsx)와 비율이 같다.

실행: python assets-src/icon/make_icon.py
결과: desktop/build-resources/icon.ico (16~256px), icon.png (512px, 문서·미리보기용)
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

TOP, BOTTOM = (0x1A, 0x1D, 0x26), (0x08, 0x09, 0x0D)     # 바탕의 위와 아래
DEEP, BLUE, SKY = (0x0F, 0x3F, 0xC8), (0x1D, 0x5B, 0xF0), (0x45, 0xB4, 0xFF)

OUT = Path(__file__).resolve().parents[2] / "desktop" / "build-resources"
SS = 4  # 가장자리를 부드럽게 하려고 크게 그려서 줄인다.
GAP = 20  # 아래 열린 곳의 반쪽 각도


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def draw(size: int) -> Image.Image:
    s = size * SS
    u = s / 100  # 100 단위 격자
    small = size <= 32
    radius, width = (30, 21) if small else (28, 17)
    center = 50, 50

    shade = Image.new("RGBA", (1, s))
    for y in range(s):
        shade.putpixel((0, y), (*mix(TOP, BOTTOM, y / s), 255))
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=22 * u, fill=255)
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    img.paste(shade.resize((s, s)), (0, 0), mask)
    d = ImageDraw.Draw(img)

    def dot(angle, color):
        """고리 위의 점. 각도 0은 맨 아래, 왼쪽으로 돈다."""
        a = math.radians(90 + angle)
        x, y, r = center[0] + radius * math.cos(a), center[1] + radius * math.sin(a), width / 2
        d.ellipse([(x - r) * u, (y - r) * u, (x + r) * u, (y + r) * u], fill=(*color, 255))

    steps = max(400, s)
    # 왼쪽 아래에서 위를 조금 지나는 곳까지(진한 파랑), 그 위로 오른쪽 아래에서 올라온 밝은 파랑이 겹친다.
    for i in range(steps + 1):
        t = i / steps
        dot(GAP + (190 - GAP) * t, mix(BLUE, DEEP, max(0, t - .55) / .45))
    for i in range(steps + 1):
        t = i / steps
        dot(360 - GAP - (160 - GAP) * t, mix(SKY, BLUE, t ** 1.6))
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [draw(n) for n in sizes]
    frames[-1].save(OUT / "icon.ico", format="ICO", sizes=[(n, n) for n in sizes],
                    append_images=frames[:-1])
    draw(512).save(OUT / "icon.png")
    print("wrote", OUT / "icon.ico", OUT / "icon.png")


if __name__ == "__main__":
    main()
