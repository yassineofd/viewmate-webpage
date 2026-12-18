"""Regenerates logo, favicons and the social image from the mobile app's icon.

Run from the website folder:  python tools/make-assets.py
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT.parent / "viewmate"
OUT = ROOT / "src" / "assets" / "img"
NAVY = (16, 24, 32, 255)
CYAN = (117, 213, 232, 255)
MUTED = (165, 178, 191, 255)

icon = Image.open(APP / "assets" / "icon" / "viewmate_icon.png").convert("RGBA")
# Ignore near-invisible pixels when trimming, so stray specks don't pad the logo.
box = icon.getchannel("A").point(lambda a: 255 if a > 40 else 0).getbbox()
art = icon.crop(box)
side = max(art.size)
square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
square.paste(art, ((side - art.width) // 2, (side - art.height) // 2))

def save(size, name, pad=0.0, background=None):
    canvas = Image.new("RGBA", (size, size), background or (0, 0, 0, 0))
    inner = int(size * (1 - 2 * pad))
    scaled = square.resize((inner, inner), Image.LANCZOS)
    canvas.alpha_composite(scaled, ((size - inner) // 2, (size - inner) // 2))
    canvas.save(OUT / name, optimize=True)

save(256, "logo.png")
save(32, "favicon-32.png")
save(192, "icon-192.png", pad=0.14, background=(159, 176, 184, 255))
save(512, "icon-512.png", pad=0.14, background=(159, 176, 184, 255))
save(180, "apple-touch-icon.png", pad=0.14, background=(159, 176, 184, 255))

# Social preview, 1200x630.
og = Image.new("RGBA", (1200, 630), NAVY)
draw = ImageDraw.Draw(og)
og.alpha_composite(square.resize((340, 340), Image.LANCZOS), (780, 145))
font_path = str(APP / "assets" / "fonts" / "Manrope-Variable.ttf")

def font(size, weight):
    f = ImageFont.truetype(font_path, size)
    f.set_variation_by_axes([weight])
    return f

draw.text((90, 190), "ViewMate", font=font(104, 800), fill=(244, 247, 250, 255))
draw.text((94, 330), "All Your PDFs, One Easy View", font=font(38, 700), fill=CYAN)
draw.text((94, 400), "Read, mark up, sign and organize PDFs.", font=font(28, 500), fill=MUTED)
draw.text((94, 440), "Your files stay on your device.", font=font(28, 500), fill=MUTED)
og.convert("RGB").save(OUT / "og.png", optimize=True)
print("assets written to", OUT)
