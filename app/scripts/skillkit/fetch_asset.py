"""Download one photo, sticker or video from the internet into assets/web/ of the work folder, and record where it came from.
Saves it only if it really is one, large enough and sharp: photos as a PNG, videos as they are plus a sheet of frames to check
for text and watermarks. In an order's work folder a video also joins broll/catalog.json, so the storyboard can use it.

    PYTHONUTF8=1 python fetch_asset.py URL NAME [--note "licence or page URL"] [--min 1000] [--upscale 480]
"""
import argparse
import csv
import io
import json
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image

IMAGE_LIMIT, VIDEO_LIMIT = 30_000_000, 300_000_000
VIDEO_MIN = 1080  # short side: a vertical video is 1080 wide
# Share of fine detail (see detail()). Measured on real files: untouched photos and stock clips 0.19-0.61, the same enlarged 2x 0.08-0.19.
MIN_DETAIL = 0.15


def detail(im):
    """How much of the picture's texture is in its finest pixels; low when it is blurred or was enlarged from a small one."""
    im = im.convert("RGBA")
    im.thumbnail((1920, 1920))  # judged at the size it is shown: 4K files are soft pixel by pixel
    g = Image.alpha_composite(Image.new("RGBA", im.size, "white"), im).convert("L")
    a = np.asarray(g, dtype=np.float32)

    def lost(k):
        small = g.resize((max(1, g.width // k), max(1, g.height // k)), Image.LANCZOS)
        return float(np.sqrt(np.mean((a - np.asarray(small.resize(g.size, Image.BICUBIC), dtype=np.float32)) ** 2)))
    return lost(2) / max(lost(8), 1e-6)


def video_ext(head):
    """By content, not by name: ffmpeg must never open a playlist from the internet, which can point at local files."""
    return ".mp4" if head[4:8] == b"ftyp" else ".webm" if head[:4] == b"\x1a\x45\xdf\xa3" else None


def check_video(path, sheet_path):
    """Size, length and sharpness of a video, and a 9-frame sheet to look at."""
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate:format=duration",
                          "-of", "json", path], capture_output=True, text=True).stdout
    try:
        info = json.loads(out)
        dur, fps = float(info["format"]["duration"]), info["streams"][0]["r_frame_rate"]
    except (ValueError, KeyError, IndexError):
        raise SystemExit("Not a readable video: nothing saved.")
    frames = []
    for k in range(9):
        png = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{dur * (k + .5) / 9:.2f}", "-i", path, "-frames:v", "1",
                              "-f", "image2pipe", "-c:v", "png", "-"], capture_output=True).stdout
        if png:
            frames.append(Image.open(io.BytesIO(png)).convert("RGB"))
    if not frames:
        raise SystemExit("Not a readable video: nothing saved.")
    w, h = frames[0].size  # rotation already applied
    if min(w, h) < VIDEO_MIN:
        raise SystemExit(f"Too small ({w}x{h}): nothing saved. Find one with a short side of at least {VIDEO_MIN}.")
    sharp = statistics.median(detail(f) for f in frames)
    if sharp < MIN_DETAIL:
        raise SystemExit(f"Blurred or enlarged (detail {sharp:.2f} < {MIN_DETAIL}): nothing saved. Find a sharper one.")
    cw, ch = (640, round(640 * h / w)) if w >= h else (round(640 * w / h), 640)
    sheet = Image.new("RGB", (cw * 3, ch * 3))
    for k, f in enumerate(frames):
        sheet.paste(f.resize((cw, ch), Image.LANCZOS), (k % 3 * cw, k // 3 * ch))
    os.makedirs(os.path.dirname(sheet_path), exist_ok=True)
    sheet.save(sheet_path, quality=88)
    return {"dur": round(dur, 2), "dw": w, "dh": h, "fps": fps}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("name", help="short file name without extension, such as iphone15pm or shield")
    ap.add_argument("--note", default="", help="the page it came from and its licence, if stated")
    ap.add_argument("--min", type=int, default=1000, help="smallest accepted long side of a photo in pixels")
    ap.add_argument("--upscale", type=int, default=0, help="enlarge a small icon to this long side, so CapCut does not soften it further")
    args = ap.parse_args()
    if urllib.parse.urlparse(args.url).scheme != "https":
        raise SystemExit("Only https links.")
    name = "".join(c for c in args.name if c.isalnum() or c in "-_") or "asset"
    os.makedirs("assets/web", exist_ok=True)
    base = os.path.abspath(os.path.join("assets/web", name)).replace("\\", "/")

    with tempfile.TemporaryDirectory(dir="assets/web") as tmp:
        raw = os.path.join(tmp, "download")
        req = urllib.request.Request(args.url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=30) as r, open(raw, "wb") as f:
            head = r.read(16)
            ext = video_ext(head)
            limit = VIDEO_LIMIT if ext else IMAGE_LIMIT
            f.write(head)
            while chunk := r.read(1 << 20):
                f.write(chunk)
                if f.tell() > limit:
                    raise SystemExit(f"Larger than {limit // 1_000_000} MB: not saved.")
        if ext:
            path = base + ext
            catalog = json.load(open("broll/catalog.json", encoding="utf-8")) if os.path.exists("broll/catalog.json") else []
            # Only in an order's work folder is there a storyboard to number clips for.
            old = next((c["i"] for c in catalog if c["path"] == path), None)
            clip = (max((c["i"] for c in catalog), default=-1) + 1 if old is None else old) if os.path.exists("clips.json") else None
            sheet = base + "_sheet.jpg" if clip is None else os.path.abspath(f"broll/grids/clip_{clip:03d}.jpg").replace("\\", "/")
            info = check_video(raw, sheet)
            shutil.move(raw, path)
            if clip is not None:
                catalog = [c for c in catalog if c["i"] != clip] + [{"i": clip, "f": os.path.basename(path), "path": path, **info}]
                with open("broll/catalog.json", "w", encoding="utf-8") as f:
                    json.dump(catalog, f, ensure_ascii=False, indent=0)
            told = f"{info['dw']}x{info['dh']}  {info['dur']}s" + ("" if clip is None else f"  B-roll clip #{clip}") + f"\nLook at {sheet} before using it: no text, logo or watermark."
        else:
            try:
                with open(raw, "rb") as f:
                    im = Image.open(io.BytesIO(f.read()))
                im.load()
            except Exception as e:
                raise SystemExit(f"Not an image or an mp4/mov/webm video: nothing saved. ({e})")
            if max(im.size) < args.min:
                raise SystemExit(f"Too small ({im.size[0]}x{im.size[1]}): nothing saved. Find a larger one.")
            # Icons are meant to be enlarged, so only photos are measured.
            if not args.upscale and (sharp := detail(im)) < MIN_DETAIL:
                raise SystemExit(f"Blurred or enlarged (detail {sharp:.2f} < {MIN_DETAIL}): nothing saved. Find a sharper one.")
            im = im.convert("RGBA")
            if args.upscale and max(im.size) < args.upscale:
                k = args.upscale / max(im.size)
                im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
            corners = [im.getpixel(p)[3] for p in ((0, 0), (im.width - 1, 0), (0, im.height - 1), (im.width - 1, im.height - 1))]
            path = base + ".png"
            im.save(path)
            told = f"{im.width}x{im.height}  {'transparent corners' if min(corners) < 16 else 'SOLID BACKGROUND: it will show as a box over the footage'}\nLook at it before using it: no text, logo or watermark laid over it."

    log = "assets/web/sources.csv"
    new = not os.path.exists(log)
    with open(log, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["file", "url", "note"])
        w.writerow([os.path.basename(path), args.url, args.note])
    print(f"{path}  {told}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
