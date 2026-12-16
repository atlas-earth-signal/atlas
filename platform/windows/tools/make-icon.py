# ------------------
# ATLAS アイコン生成（自作）。
# 紺地の角丸に地球の経緯線と信号アーク、橙の警報ドットを描く。
# assets/atlas.png（512px）と assets/atlas.ico（16〜256px）を出す。
# 実行: python3 platform/windows/tools/make-icon.py
# ------------------
import math
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
NAVY_TOP = (22, 40, 63)
NAVY_BOTTOM = (13, 24, 40)
LINE = (220, 236, 245, 255)
ACCENT = (255, 138, 61, 255)
TEAL = (63, 182, 139, 255)


def rounded_gradient(size):
    # ------------------
    # 縦グラデーションを角丸マスクで切り抜く。
    # ------------------
    gradient = Image.new("RGB", (1, size))
    for y in range(size):
        ratio = y / max(size - 1, 1)
        gradient.putpixel(
            (0, y),
            tuple(
                round(NAVY_TOP[i] + (NAVY_BOTTOM[i] - NAVY_TOP[i]) * ratio)
                for i in range(3)
            ),
        )
    gradient = gradient.resize((size, size))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [8, 8, size - 8, size - 8], radius=size // 5, fill=255
    )
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(gradient, (0, 0), mask)
    return out


def draw_icon():
    img = rounded_gradient(SIZE)
    draw = ImageDraw.Draw(img, "RGBA")
    cx, cy, r = SIZE // 2, SIZE // 2 + 30, 300
    width = 34

    # ------------------
    # 地球: 外円と経線・緯線（楕円）で表す。
    # ------------------
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=LINE, width=width)
    for ratio in (0.45, 0.85):
        rx = r * ratio
        draw.ellipse(
            [cx - rx, cy - r, cx + rx, cy + r], outline=LINE, width=width - 10
        )
    for ratio in (0.45, 0.85):
        ry = r * ratio
        draw.ellipse(
            [cx - r, cy - ry, cx + r, cy + ry], outline=LINE, width=width - 10
        )
    draw.line([cx - r, cy, cx + r, cy], fill=LINE, width=width - 10)

    # ------------------
    # 信号アーク: 右上へ広がる2本の弧と警報ドット。
    # ------------------
    dot_x, dot_y = cx + 205, cy - 205
    for radius, color in ((150, TEAL), (235, ACCENT)):
        box = [dot_x - radius, dot_y - radius, dot_x + radius, dot_y + radius]
        draw.arc(box, start=-75, end=15, fill=color, width=42)
    draw.ellipse(
        [dot_x - 52, dot_y - 52, dot_x + 52, dot_y + 52],
        fill=ACCENT,
        outline=(255, 255, 255, 255),
        width=16,
    )

    # ------------------
    # 下部の基線: 地面と安定感を表す。
    # ------------------
    base_y = cy + r + 78
    draw.rounded_rectangle(
        [cx - 250, base_y, cx + 250, base_y + 34], radius=17, fill=TEAL
    )
    return img


def main():
    assets = Path(__file__).resolve().parent.parent / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    icon = draw_icon()
    icon.resize((512, 512), Image.LANCZOS).save(assets / "atlas.png")
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64),
             (128, 128), (256, 256)]
    # ------------------
    # ICO は BMP 形式で出す。PNG 形式の小さいアイコンで資源を
    # 置き換えると、実行ファイルの資源セクションが縮んで
    # SEA ブロブ注入時に再配置情報が壊れる（実測）。
    # ------------------
    icon.save(
        assets / "atlas.ico", format="ICO", sizes=sizes, bitmap_format="bmp"
    )
    print(f"wrote {assets / 'atlas.png'} and {assets / 'atlas.ico'}")


if __name__ == "__main__":
    main()
