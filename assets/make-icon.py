"""Draws assets/icon.png and assets/icon.ico: rounded square, black-to-blue, white ZX."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
SIZE = 1024
FONT_CANDIDATES = [
    "C:/Windows/Fonts/seguisb.ttf",
    "/mnt/c/Windows/Fonts/seguisb.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def main():
    top = (5, 13, 21)
    bottom = (32, 170, 240)
    image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    gradient = Image.new("RGBA", (SIZE, SIZE))
    pixels = gradient.load()
    for y in range(SIZE):
        for x in range(SIZE):
            t = (x * 0.25 + y * 0.75) / SIZE
            pixels[x, y] = lerp(top, bottom, t) + (255,)
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=int(SIZE * 0.22), fill=255)
    image.paste(gradient, (0, 0), mask)

    # A soft highlight along the top edge, so the tile reads as lit glass.
    sheen = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(sheen).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=int(SIZE * 0.22),
                                            outline=(120, 220, 255, 90), width=6)
    image = Image.alpha_composite(image, sheen)

    font = None
    for candidate in FONT_CANDIDATES:
        if Path(candidate).exists():
            font = ImageFont.truetype(candidate, 470)
            break
    if font is None:
        font = ImageFont.load_default()

    draw = ImageDraw.Draw(image)
    text = "ZX"
    box = draw.textbbox((0, 0), text, font=font)
    x = (SIZE - (box[2] - box[0])) / 2 - box[0]
    y = (SIZE - (box[3] - box[1])) / 2 - box[1] - 10
    draw.text((x, y), text, font=font, fill=(255, 255, 255, 255))

    image.save(ROOT / "icon.png", "PNG")
    image.save(ROOT / "icon.ico", format="ICO",
               sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


if __name__ == "__main__":
    main()
