"""The video's cover: the question over a frame of the speaker with the product. It stays off the timeline (the user's rule).
Writes thumbnail.jpg (1080x1920) in the work folder and, when the CapCut project exists, sets it as its cover in CapCut's list.

    PYTHONUTF8=1 python thumbnail.py --project "NAME" --raw 97.0 --image assets/el/product.png --small "iPhone 15 Pro Max" --big "CÒN ĐÁNG MUA?"
"""
import argparse
import json
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from ccdraft import capcut_closed, project_dir

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from layouts.glass import FONTS, LOGO  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")
ap = argparse.ArgumentParser()
ap.add_argument("--project", default="order")
ap.add_argument("--raw", type=float, required=True, help="raw time of the frame, on the clock of audio.wav")
ap.add_argument("--image", required=True)
ap.add_argument("--small", required=True)
ap.add_argument("--big", required=True)
ap.add_argument("--img-w", type=int, default=700, help="product width in px; shrink it if it covers the head")
ap.add_argument("--img-y", type=int, default=480, help="product centre height in px")
args = ap.parse_args()
clip = next(c for c in json.load(open("clips.json", encoding="utf-8")) if c["offset"] <= args.raw <= c["offset"] + c["dur"])
sec = clip["src"] + args.raw - clip["offset"]
subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{sec:.3f}", "-i", clip["path"], "-frames:v", "1", "-vf",
                "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920", "thumb_bg.png"], check=True)
bg = Image.open("thumb_bg.png").convert("RGBA")
os.remove("thumb_bg.png")


def paste(path, w, cx, cy):
    im = Image.open(path).convert("RGBA")
    im = im.resize((w, im.height * w // im.width), Image.LANCZOS)
    bg.alpha_composite(im, (cx - im.width // 2, cy - im.height // 2))


paste(LOGO, 441, 540, 133)
paste(args.image, args.img_w, 540, args.img_y)


def line(text, font, cy, widest):
    px = 200
    while ImageFont.truetype(font, px).getlength(text) > widest:
        px -= 2
    f = ImageFont.truetype(font, px)
    shadow = Image.new("RGBA", bg.size)
    ImageDraw.Draw(shadow).text((540, cy + 6), text, font=f, fill=(0, 0, 0, 200), anchor="mm")
    bg.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(10)))
    ImageDraw.Draw(bg).text((540, cy), text, font=f, fill=(255, 255, 255, 255), anchor="mm")


line(args.small, FONTS["P"], 1250, 640)
line(args.big, FONTS["F"], 1390, 980)
out = bg.convert("RGB")
out.save("thumbnail.jpg", quality=95)
try:
    target = project_dir(args.project)
    capcut_closed()
    out.resize((360, 640)).save(os.path.join(target, "draft_cover.jpg"), quality=90)
except (SystemExit, OSError):
    pass     # no CapCut project for this order (the web builds it from plan.json only when asked)
print(os.path.abspath("thumbnail.jpg"))
