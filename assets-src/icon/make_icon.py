"""앱 아이콘 '불 켜진 창'을 만든다.

서하네 창에 불이 켜져 있다 = "서하가 거기 있다". 색은 design-system.md 팔레트(sage, amber, paper).
큰 크기는 커튼과 창턱까지 그리고, 32px 이하는 창틀과 불빛만 남겨 작아도 알아보게 한다.

실행: python assets-src/icon/make_icon.py
결과: desktop/build-resources/icon.ico (16~256px), icon.png (512px, 문서·미리보기용)
"""
from pathlib import Path

from PIL import Image, ImageDraw

SAGE = (0x3F, 0x6B, 0x5E, 255)
FRAME = (0x2B, 0x4A, 0x41, 255)
GLOW = (0xF3, 0xC4, 0x6A, 255)
PAPER = (0xF3, 0xF1, 0xEC, 255)
CURTAIN = (0xF3, 0xF1, 0xEC, 217)

OUT = Path(__file__).resolve().parents[2] / "desktop" / "build-resources"
SS = 4  # 가장자리를 부드럽게 하려고 크게 그려서 줄인다.


def draw(size: int) -> Image.Image:
    s = size * SS
    u = s / 100  # 100 단위 격자
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img, "RGBA")

    def box(x0, y0, x1, y1, fill, r=0):
        d.rounded_rectangle([x0 * u, y0 * u, x1 * u, y1 * u], radius=r * u, fill=fill)

    box(0, 0, 100, 100, SAGE, 22)
    if size <= 24:
        # 아주 작을 때: 불빛 창 하나만.
        box(26, 22, 74, 80, FRAME, 4)
        box(31, 27, 69, 75, GLOW)
        return img.resize((size, size), Image.LANCZOS)

    box(26, 22, 74, 80, FRAME, 3)
    box(31, 27, 69, 71, GLOW)
    box(49, 27, 51, 71, FRAME)
    box(31, 48, 69, 50, FRAME)
    if size > 32:
        # 왼쪽으로 걷힌 커튼(이차 곡선을 점으로 근사)
        pts = [(31 * u, 27 * u), (41 * u, 27 * u)]
        for i in range(1, 21):
            t = i / 20
            x = (1 - t) ** 2 * 41 + 2 * (1 - t) * t * 40 + t * t * 31
            y = (1 - t) ** 2 * 27 + 2 * (1 - t) * t * 39 + t * t * 55
            pts.append((x * u, y * u))
        d.polygon(pts, fill=CURTAIN)
        box(24, 74, 76, 79, PAPER, 1)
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
