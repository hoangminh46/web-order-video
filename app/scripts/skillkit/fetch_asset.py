"""Download one product photo or element from the internet into assets/web/ of the work folder, and record where it came from.
Saves it only if it really is an image and large enough, as a PNG the plan can point at. Run from the work folder.

    PYTHONUTF8=1 python fetch_asset.py URL NAME [--note "licence or page URL"] [--min 500] [--upscale 480]
"""
import argparse
import csv
import io
import os
import sys
import urllib.parse
import urllib.request

from PIL import Image

sys.stdout.reconfigure(encoding="utf-8")
LIMIT = 30_000_000
ap = argparse.ArgumentParser()
ap.add_argument("url")
ap.add_argument("name", help="short file name without extension, such as iphone15pm or shield")
ap.add_argument("--note", default="", help="the page it came from and its licence, if stated")
ap.add_argument("--min", type=int, default=500, help="smallest accepted long side in pixels")
ap.add_argument("--upscale", type=int, default=0, help="enlarge a small icon to this long side, so CapCut does not soften it further")
args = ap.parse_args()
if urllib.parse.urlparse(args.url).scheme != "https":
    raise SystemExit("Only https links.")
req = urllib.request.Request(args.url, headers={"User-Agent": "Mozilla/5.0"})
with urllib.request.urlopen(req, timeout=30) as r:
    data = r.read(LIMIT + 1)
if len(data) > LIMIT:
    raise SystemExit("Larger than 30 MB: not saved.")
try:
    im = Image.open(io.BytesIO(data))
    im.load()
except Exception as e:
    raise SystemExit(f"Not an image: nothing saved. ({e})")
if max(im.size) < args.min:
    raise SystemExit(f"Too small ({im.size[0]}x{im.size[1]}): nothing saved. Find a larger one.")
im = im.convert("RGBA")
if args.upscale and max(im.size) < args.upscale:
    k = args.upscale / max(im.size)
    im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
corners = [im.getpixel(p)[3] for p in ((0, 0), (im.width - 1, 0), (0, im.height - 1), (im.width - 1, im.height - 1))]
clear = min(corners) < 16
os.makedirs("assets/web", exist_ok=True)
name = "".join(c for c in args.name if c.isalnum() or c in "-_") or "asset"
path = os.path.abspath(os.path.join("assets/web", name + ".png")).replace("\\", "/")
im.save(path)
log = "assets/web/sources.csv"
new = not os.path.exists(log)
with open(log, "a", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    if new:
        w.writerow(["file", "url", "note"])
    w.writerow([name + ".png", args.url, args.note])
print(f"{path}  {im.width}x{im.height}  {'transparent corners' if clear else 'SOLID BACKGROUND: it will show as a box over the footage'}")
