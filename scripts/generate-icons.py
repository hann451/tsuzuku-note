#!/usr/bin/env python3
"""Generate monochrome line-art PWA icons for つづくノート.

Motif: Open notebook paired with a minimalist clock dial / hands.
Palette strictly follows design tokens (--bg #F6F6F3, --ink #111111).
No green, no gradients.
"""

from pathlib import Path
from PIL import Image, ImageDraw

BG = (246, 246, 243, 255)   # #F6F6F3 (--bg)
INK = (17, 17, 17, 255)     # #111111 (--ink)
MUTED = (71, 71, 71, 255)   # #474747 (--ink-2)


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), BG)
    draw = ImageDraw.Draw(img)

    # Safe margin: larger for maskable (outer 20% may be clipped)
    pad = int(s * (0.24 if maskable else 0.16))
    stroke = max(2, int(s * (0.036 if maskable else 0.042)))
    thin = max(2, int(stroke * 0.65))

    x0 = pad
    y0 = int(s * (0.27 if maskable else 0.22))
    x1 = s - pad
    y1 = int(s * (0.75 if maskable else 0.80))
    cx = s // 2

    # Open notebook outer frame (left page + right page with center spine)
    r = int(stroke * 1.4)
    # Left page outline
    draw.rounded_rectangle([x0, y0, cx + stroke // 2, y1], radius=r, outline=INK, width=stroke)
    # Right page outline
    draw.rounded_rectangle([cx - stroke // 2, y0, x1, y1], radius=r, outline=INK, width=stroke)

    # Left page: 3 ruled notebook lines
    lx0 = x0 + int((cx - x0) * 0.24)
    lx1 = cx - int((cx - x0) * 0.22)
    page_h = y1 - y0
    for i, frac in enumerate((0.32, 0.50, 0.68)):
        ly = y0 + int(page_h * frac)
        end_x = lx1 if i < 2 else lx0 + int((lx1 - lx0) * 0.65)
        draw.line([(lx0, ly), (end_x, ly)], fill=MUTED, width=thin)

    # Right page: minimalist clock face + hands (showing ~10:10 / steady progress)
    rcx = cx + (x1 - cx) // 2 + stroke // 4
    rcy = (y0 + y1) // 2
    clock_r = int(min((x1 - cx) * 0.30, page_h * 0.27))
    draw.ellipse(
        [rcx - clock_r, rcy - clock_r, rcx + clock_r, rcy + clock_r],
        outline=INK,
        width=thin,
    )
    # Clock hands: 12 o'clock (up) and ~3:30 (down-right)
    hand_up = int(clock_r * 0.60)
    hand_side = int(clock_r * 0.45)
    draw.line([(rcx, rcy), (rcx, rcy - hand_up)], fill=INK, width=thin)
    draw.line([(rcx, rcy), (rcx + hand_side, rcy + int(hand_side * 0.45))], fill=INK, width=thin)
    # Center dot
    dot_r = max(2, thin // 2)
    draw.ellipse([rcx - dot_r, rcy - dot_r, rcx + dot_r, rcy + dot_r], fill=INK)

    # Subtle bookmark ribbon peeking from top of right page
    bm_x = cx + int((x1 - cx) * 0.68)
    bm_w = max(2, int(stroke * 0.9))
    bm_top = y0 - int(stroke * 0.9)
    bm_bot = y0 + int(page_h * 0.14)
    draw.rectangle([bm_x - bm_w // 2, bm_top, bm_x + bm_w // 2, bm_bot], fill=INK)

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)

    targets = [
        ("180.png", 180, False),
        ("192.png", 192, False),
        ("512.png", 512, False),
        ("512-maskable.png", 512, True),
    ]
    for filename, size, maskable in targets:
        im = draw_icon(size, maskable=maskable)
        im.save(out_dir / filename, format="PNG", optimize=True)
        print(f"Generated {out_dir / filename} ({size}x{size}, maskable={maskable})")


if __name__ == "__main__":
    main()
