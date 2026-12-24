"""Generates the icons. Requires: pip install Pillow"""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons")
os.makedirs(OUT, exist_ok=True)
S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)
draw.rounded_rectangle([24, 24, S - 24, S - 24], radius=112, fill=(241, 100, 30, 255))
white = (255, 255, 255, 255)
draw.rounded_rectangle([226, 112, 286, 270], radius=16, fill=white)
draw.polygon([(150, 238), (362, 238), (256, 346)], fill=white)
draw.rounded_rectangle([136, 370, 376, 414], radius=20, fill=white)
for size in (16, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, "icon%d.png" % size))
