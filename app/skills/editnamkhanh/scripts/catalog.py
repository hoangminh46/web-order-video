"""Catalog a filler folder: catalog.json (with rotation-aware display size) and numbered contact sheets sheet_N.jpg in the
current folder. strips.py shows several frames per clip for the ones worth a closer look.

    PYTHONUTF8=1 python catalog.py "E:/.../Trám"
    PYTHONUTF8=1 python catalog.py --strips "E:/.../Trám" 0 4 12 57 ...      -> strip_N.jpg
"""
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding="utf-8")
VIDEO = (".mp4", ".mov")
FONT = ImageFont.truetype("arial.ttf", 18)


def scan(root):
    files = sorted(os.path.relpath(os.path.join(d, f), root).replace("\\", "/")
                   for d, _, fs in os.walk(root) for f in fs if f.lower().endswith(VIDEO))
    tmp = tempfile.mkdtemp()

    def one(item):
        i, f = item
        p = f"{root}/{f}"
        j = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                                       "stream=width,height,r_frame_rate:stream_side_data=rotation:format=duration",
                                       "-of", "json", p], capture_output=True).stdout)
        s = j["streams"][0]
        rot = next((sd["rotation"] for sd in s.get("side_data_list", []) if "rotation" in sd), 0)
        d = float(j["format"]["duration"])
        w, h = (s["height"], s["width"]) if abs(rot) == 90 else (s["width"], s["height"])
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{d * 0.25:.2f}", "-i", p, "-frames:v", "1", "-vf", "scale=-2:240", f"{tmp}/{i:04d}.jpg"])
        return {"i": i, "f": f, "dur": round(d, 2), "dw": w, "dh": h, "fps": s["r_frame_rate"]}

    with ThreadPoolExecutor(8) as ex:
        cat = list(ex.map(one, enumerate(files)))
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


def strips(root, idx):
    cat = json.load(open("catalog.json", encoding="utf-8"))
    tmp = tempfile.mkdtemp()
    frames = 5

    def fr(a):
        c, k = a
        t = min(c["dur"], 40) * (k + .5) / frames
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", f"{root}/{c['f']}", "-frames:v", "1", "-vf", "scale=108:-2", f"{tmp}/{c['i']}_{k}.jpg"])

    with ThreadPoolExecutor(10) as ex:
        list(ex.map(fr, [(cat[i], k) for i in idx for k in range(frames)]))
    for s in range(0, len(idx), 30):
        chunk = idx[s:s + 30]
        sheet = Image.new("RGB", (5 * frames * 108 + 32, ((len(chunk) + 4) // 5) * 192), "#333")
        dr = ImageDraw.Draw(sheet)
        for n, i in enumerate(chunk):
            x0, y = (n % 5) * (frames * 108 + 8), (n // 5) * 192
            for k in range(frames):
                p = f"{tmp}/{i}_{k}.jpg"
                if os.path.exists(p):
                    sheet.paste(Image.open(p), (x0 + k * 108, y))
            dr.rectangle([x0, y, x0 + 110, y + 20], fill="black")
            dr.text((x0 + 2, y + 1), f"{i} {cat[i]['dur']:.0f}s {cat[i]['fps'][:2]}", fill="yellow", font=FONT)
        sheet.save(f"strip_{s // 30}.jpg", quality=82)


if sys.argv[1] == "--strips":
    strips(sys.argv[2], [int(x) for x in sys.argv[3:]])
else:
    scan(sys.argv[1])
