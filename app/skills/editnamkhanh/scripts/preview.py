"""Rough stills of the plan over the real footage, from model.json and clips.json, without CapCut. Animations and blur are not
drawn. Writes preview_N.jpg in the work folder: use it to catch type on a face, pills colliding, type lost on a white wall.

    PYTHONUTF8=1 python preview.py --broll "DIR" [t1 t2 ...]     (no times: one still per text entrance, spaced at least 0.8 s)
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding="utf-8")
W, H, UNIT, SPACING = 1080, 1920, 5.05, -0.05
ap = argparse.ArgumentParser()
ap.add_argument("--broll", required=True)
ap.add_argument("times", nargs="*", type=float)
args = ap.parse_args()
M = json.load(open("model.json", encoding="utf-8"))
CL = json.load(open("clips.json", encoding="utf-8"))
tmp = tempfile.mkdtemp()


def source_of(raw):
    for c in CL:
        if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3:
            return c["path"], c["src"] + raw - c["offset"]
    raise SystemExit(raw)


def lerp(pts, t):
    if t <= pts[0][0]:
        return pts[0][1]
    for (a, x), (b, y) in zip(pts, pts[1:]):
        if t <= b:
            return x + (y - x) * (t - a) / (b - a)
    return pts[-1][1]


def grab(path, sec, out):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{sec:.3f}", "-i", path, "-frames:v", "1", "-vf",
                    f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}", out], check=True)
    return Image.open(out).convert("RGBA")


def zoomed(im, s, oy=0.0):
    if abs(s - 1) < 1e-3 and not oy:
        return im
    big = im.resize((int(W * s), int(H * s)))
    x, y = (big.width - W) // 2, (big.height - H) // 2 + int(oy * H / 2)
    y = max(0, min(y, big.height - H))
    return big.crop((x, y, x + W, y + H))


def draw_text(bg, t):
    d = ImageDraw.Draw(bg)
    lines = [[]]
    for r in t["runs"]:
        frag, size, fp0 = r[0], r[1], (r[2] if len(r) > 2 else t["font"])    # a run can carry its own font
        parts = frag.split("\n")
        for i, part in enumerate(parts):
            if i:
                lines.append([])
            if part:
                lines[-1].append((part, size * UNIT * t["scale"], fp0))
    biggest = max(px for ln in lines for _, px, _ in ln)
    y0 = t["y"] - (len(lines) - 1) * biggest * 1.1 / 2
    for n, ln in enumerate(lines):
        wid = sum(ImageFont.truetype(fp, max(6, int(px))).getlength(s) + SPACING * px * len(s) for s, px, fp in ln)
        x = t["x"] - wid / 2
        for s, px, fp in ln:
            f = ImageFont.truetype(fp, max(6, int(px)))
            for ch in s:
                y = y0 + n * biggest * 1.1
                d.text((x + 3, y + 4), ch, font=f, fill=(0, 0, 0, 120), anchor="lm")
                d.text((x, y), ch, font=f, fill=(255, 255, 255, 255), anchor="lm")
                x += f.getlength(ch) + SPACING * px


def still(i_t):
    i, t = i_t
    p = next(p for p in M["aroll"] if p["t"] - 1e-3 <= t < p["t"] + p["d"] + 1e-3)
    path, sec = source_of(p["a"] + t - p["t"])
    bg = grab(path, sec, f"{tmp}/{i}.png")
    if p["zoom"]:
        bg = zoomed(bg, lerp(p["zoom"], t - p["t"]))
    for s in M["broll"]:
        if s["a"] <= t < s["b"]:
            f = s["f"] if os.path.isabs(s["f"]) else os.path.join(args.broll, s["f"])
            bg = zoomed(grab(f, s["src"] + t - s["a"], f"{tmp}/{i}b.png"), s.get("zoom", 1.0), s.get("oy", 0.0))
    logo = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "el", "logo.png")
    if M["logo"]:
        im = Image.open(logo).convert("RGBA")
        im = im.resize((441, im.height * 441 // im.width))
        bg.alpha_composite(im, (540 - 220, 133 - im.height // 2))
    for q in sorted(M["photo"], key=lambda q: q["a"]):
        if q["a"] <= t < q["b"]:
            if q.get("strike"):      # the PNG's checkerboard is hidden by CapCut's mask: the line is drawn after the text
                continue
            im = Image.open(q["path"]).convert("RGBA")
            if not q.get("native"):
                im = im.resize((int(q["w"]), int(im.height * q["w"] / im.width)))
            x, y = int(q["x"] - im.width / 2), int(q["y"] - im.height / 2)
            layer = Image.new("RGBA", bg.size)
            layer.paste(im, (x, y))
            bg.alpha_composite(layer)
    for x in M["text"]:
        if x["a"] <= t < x["b"]:
            draw_text(bg, x)
    for q in M["photo"]:
        if q.get("strike") and q["a"] <= t < q["b"]:
            ImageDraw.Draw(bg).line((q["x"] - q["w"] * 0.36, q["y"], q["x"] + q["w"] * 0.36, q["y"]), fill=(255, 0, 0, 255), width=max(4, int(q["w"] * 0.017)))
    return bg.convert("RGB").resize((270, 480))


times = args.times
if not times:
    times, last = [], -9.0
    for a in sorted(x["a"] for x in M["text"]):
        if a - last >= 0.8:
            times.append(a + 0.55)
            last = a
    times = [min(t, M["total"] - 0.05) for t in times]
with ThreadPoolExecutor(6) as ex:
    frames = list(ex.map(still, enumerate(times)))
font = ImageFont.truetype("arial.ttf", 20)
PER, COLS = 16, 8
for n in range(0, len(frames), PER):
    part = frames[n:n + PER]
    sheet = Image.new("RGB", (COLS * 270, ((len(part) + COLS - 1) // COLS) * 480))
    for k, im in enumerate(part):
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, 70, 24), fill="black")
        d.text((3, 1), f"{times[n + k]:.1f}", fill="yellow", font=font)
        sheet.paste(im, ((k % COLS) * 270, (k // COLS) * 480))
    sheet.save(f"preview_{n // PER}.jpg", quality=85)
print(f"{len(frames)} stills, {len(frames) // PER + 1} sheets")
