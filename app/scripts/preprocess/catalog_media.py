"""Shared B-roll catalog and filmstrip generator (works with folders and individual video files)."""
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding="utf-8")
VIDEO = (".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi")


def _load_label_font(size=18):
    for cand in ("arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Helvetica.ttc",
                 "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(cand, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


FONT = _load_label_font(18)


def collect_videos(inputs):
    seen, out = set(), []
    for raw in inputs:
        raw = os.path.abspath(raw)
        if os.path.isfile(raw) and raw.lower().endswith(VIDEO):
            norm = raw.replace("\\", "/")
            if norm not in seen:
                seen.add(norm)
                out.append((norm, os.path.basename(norm)))
        elif os.path.isdir(raw):
            for d, _, fs in sorted(os.walk(raw)):
                for f in sorted(fs):
                    if f.lower().endswith(VIDEO):
                        norm = os.path.join(d, f).replace("\\", "/")
                        if norm not in seen:
                            seen.add(norm)
                            rel = os.path.relpath(os.path.join(d, f), raw).replace("\\", "/")
                            out.append((norm, rel))
    return out


def scan(inputs):
    items = collect_videos(inputs)
    with tempfile.TemporaryDirectory() as tmp:
        def one(entry):
            i, (p, label) = entry
            j = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                                           "stream=width,height,r_frame_rate:stream_side_data=rotation:format=duration",
                                           "-of", "json", p], capture_output=True).stdout)
            s = j["streams"][0]
            rot = next((sd["rotation"] for sd in s.get("side_data_list", []) if "rotation" in sd), 0)
            d = float(j["format"]["duration"])
            w, h = (s["height"], s["width"]) if abs(rot) == 90 else (s["width"], s["height"])
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{d * 0.25:.2f}", "-i", p, "-frames:v", "1", "-vf", "scale=-2:240", f"{tmp}/{i:04d}.jpg"])
            return {"i": i, "f": label, "path": p, "dur": round(d, 2), "dw": w, "dh": h, "fps": s["r_frame_rate"]}

        with ThreadPoolExecutor(8) as ex:
            cat = list(ex.map(one, enumerate(items)))
        json.dump(cat, open("catalog.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
        for s in range(0, len(cat), 40):
            chunk = cat[s:s + 40]
            sheet = Image.new("RGB", (1500, ((len(chunk) + 9) // 10) * 240), "black")
            dr = ImageDraw.Draw(sheet)
            for k, c in enumerate(chunk):
                x, y = (k % 10) * 150, (k // 10) * 240
                thumb = f"{tmp}/{c['i']:04d}.jpg"
                if os.path.exists(thumb):
                    im = Image.open(thumb)
                    im.thumbnail((150, 240))
                    sheet.paste(im, (x, y))
                dr.rectangle([x, y, x + 44, y + 22], fill="black")
                dr.text((x + 3, y + 1), str(c["i"]), fill="yellow", font=FONT)
            sheet.save(f"sheet_{s // 40}.jpg", quality=85)
    print(f"{len(cat)} clips; landscape: {[c['i'] for c in cat if c['dw'] > c['dh']]}")


def strips(idx):
    cat = json.load(open("catalog.json", encoding="utf-8"))
    frames = 5
    with tempfile.TemporaryDirectory() as tmp:
        def fr(a):
            c, k = a
            t = min(c["dur"], 40) * (k + .5) / frames
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", c["path"], "-frames:v", "1", "-vf", "scale=108:-2", f"{tmp}/{c['i']}_{k}.jpg"])

        with ThreadPoolExecutor(10) as ex:
            list(ex.map(fr, [(cat[i], k) for i in idx if 0 <= i < len(cat) for k in range(frames)]))
        for s in range(0, len(idx), 30):
            chunk = idx[s:s + 30]
            sheet = Image.new("RGB", (5 * frames * 108 + 32, ((len(chunk) + 4) // 5) * 192), "#333")
            dr = ImageDraw.Draw(sheet)
            for n, i in enumerate(chunk):
                if not (0 <= i < len(cat)):
                    continue
                x0, y = (n % 5) * (frames * 108 + 8), (n // 5) * 192
                for k in range(frames):
                    p = f"{tmp}/{i}_{k}.jpg"
                    if os.path.exists(p):
                        sheet.paste(Image.open(p), (x0 + k * 108, y))
                dr.rectangle([x0, y, x0 + 110, y + 20], fill="black")
                dr.text((x0 + 2, y + 1), f"{i} {cat[i]['dur']:.0f}s {cat[i]['fps'][:2]}", fill="yellow", font=FONT)
            sheet.save(f"strip_{s // 30}.jpg", quality=82)


GRID_COLS, GRID_ROWS, CELL_W, CELL_H = 4, 2, 200, 356


def grids():
    """One 8-frame sheet per clip, each frame stamped with its second, so a model can describe the whole clip."""
    cat = json.load(open("catalog.json", encoding="utf-8"))
    frames = GRID_COLS * GRID_ROWS
    os.makedirs("grids", exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        def times(c):
            return [round(c["dur"] * (k + .5) / frames, 1) for k in range(frames)]

        def fr(a):
            c, k, t = a
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", c["path"], "-frames:v", "1",
                            "-vf", f"scale={CELL_W}:{CELL_H}:force_original_aspect_ratio=decrease", f"{tmp}/{c['i']}_{k}.jpg"])

        with ThreadPoolExecutor(10) as ex:
            list(ex.map(fr, [(c, k, t) for c in cat for k, t in enumerate(times(c))]))
        for c in cat:
            sheet = Image.new("RGB", (GRID_COLS * CELL_W, GRID_ROWS * CELL_H), "#222")
            dr = ImageDraw.Draw(sheet)
            for k, t in enumerate(times(c)):
                x, y = (k % GRID_COLS) * CELL_W, (k // GRID_COLS) * CELL_H
                p = f"{tmp}/{c['i']}_{k}.jpg"
                if os.path.exists(p):
                    sheet.paste(Image.open(p), (x, y))
                dr.rectangle([x, y, x + 74, y + 22], fill="black")
                dr.text((x + 3, y + 1), f"{t:.1f}s", fill="yellow", font=FONT)
            dr.rectangle([0, sheet.height - 24, sheet.width, sheet.height], fill="black")
            dr.text((4, sheet.height - 22), f"#{c['i']} {c['f']} ({c['dur']:.1f}s)", fill="white", font=FONT)
            sheet.save(f"grids/clip_{c['i']:03d}.jpg", quality=82)
    print(f"{len(cat)} grids")


if __name__ == "__main__":
    if sys.argv[1] == "--grids":
        grids()
    elif sys.argv[1] == "--strips":
        strips([int(x) for x in sys.argv[2:]])
    else:
        scan(sys.argv[1:])
