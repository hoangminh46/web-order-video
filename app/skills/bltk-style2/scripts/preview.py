"""Fast still-frame contact sheet preview from ../capcut/plan.json (for catching face overlap / contrast issues before video render).

    PYTHONUTF8=1 python preview.py [../capcut/plan.json] [t1 t2 ...]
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

ap = argparse.ArgumentParser()
ap.add_argument("plan", nargs="?", default="../capcut/plan.json")
ap.add_argument("times", nargs="*", type=float)
args = ap.parse_args()

plan = json.load(open(args.plan, encoding="utf-8"))
W, H = plan["canvas"]
v_tracks = [t for t in plan["tracks"] if t.get("type") == "video"]
i_tracks = [t for t in plan["tracks"] if t.get("type") == "image"]
t_tracks = [t for t in plan["tracks"] if t.get("type") == "text"]
total = max((it["at"] + it["dur"] for tr in plan["tracks"] for it in tr.get("items", [])), default=1.0)
tmp = tempfile.mkdtemp()


def interp(pts, t, default=1.0):
    if not pts:
        return default
    if t <= pts[0][0]:
        return pts[0][1]
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if t <= t1:
            return v0 + (v1 - v0) * ((t - t0) / max(1e-6, t1 - t0))
    return pts[-1][1]


def grab(path, sec, out):
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-ss", f"{sec:.3f}", "-i", path, "-frames:v", "1",
         "-vf", f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}", out],
        check=True,
    )
    return Image.open(out).convert("RGBA")


def hex_rgba(h, a=255):
    h = (h or "#FFFFFF").lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a) if len(h) == 6 else (255, 255, 255, a)


def capcut_font(fp, size):
    """PIL font at the em CapCut renders: ascent+descent = 0.922 * size for every font (measured against CapCut exports)."""
    a, d = ImageFont.truetype(fp, 100).getmetrics()
    return ImageFont.truetype(fp, max(8.0, size * 0.922 * 100 / (a + d)))


def draw_text(bg, it, default_font):
    d = ImageDraw.Draw(bg)
    fp0 = it.get("font") or default_font
    sz0 = float(it.get("size") or 72)
    runs = it.get("runs") or [{"text": it.get("text", ""), "color": it.get("color", "#FFFFFF"), "size": sz0, "font": fp0}]
    lines = [[]]
    for r in runs:
        rf = r.get("font") or fp0
        rs = float(r.get("size") or sz0)
        rc = hex_rgba(r.get("color") or it.get("color", "#FFFFFF"))
        for idx, part in enumerate(r.get("text", "").split("\n")):
            if idx:
                lines.append([])
            if part:
                lines[-1].append((part, rs, rf, rc))
    max_sz = max((rs for ln in lines for _, rs, _, _ in ln), default=sz0)
    line_h = max_sz * 0.922
    tr_ratio = float(it.get("tracking") or 0.0)
    widths = []
    for ln in lines:
        w = 0.0
        for s, rs, rf, _ in ln:
            f = capcut_font(rf, rs)
            w += f.getlength(s) + tr_ratio * rs * max(0, len(s) - 1)
        widths.append(w)
    if it.get("bg"):
        bgo = it["bg"] if isinstance(it["bg"], dict) else {}
        bw = max(widths, default=20) + 28
        bh = len(lines) * line_h + 14
        col = hex_rgba(bgo.get("color", "#000000"), int(255 * float(bgo.get("alpha", 0.45))))
        d.rounded_rectangle((it["x"] - bw / 2, it["y"] - bh / 2, it["x"] + bw / 2, it["y"] + bh / 2), radius=14, fill=col)

    y0 = it["y"] - (len(lines) - 1) * line_h / 2
    for n, ln in enumerate(lines):
        x = it["x"] - widths[n] / 2
        y = y0 + n * line_h
        stroke = it.get("stroke") if isinstance(it.get("stroke"), dict) else None
        for s, rs, rf, rc in ln:
            f = capcut_font(rf, rs)
            sw = int(round(float(stroke.get("width", 0)) * rs)) if stroke else 0
            sc = hex_rgba(stroke.get("color", "#1A1A1A")) if stroke else None
            for ch in s:
                if it.get("shadow") is not False:
                    d.text((x + 3, y + 4), ch, font=f, fill=(0, 0, 0, 150), anchor="lm")
                d.text((x, y), ch, font=f, fill=rc, anchor="lm", stroke_width=sw, stroke_fill=sc)
                x += f.getlength(ch) + tr_ratio * rs


def still(i_t):
    i, t = i_t
    chosen = None
    for tr in reversed(v_tracks):
        hit = next((it for it in tr.get("items", []) if it["at"] <= t < it["at"] + it["dur"]), None)
        if hit:
            chosen = hit
            break
    if not chosen:
        bg = Image.new("RGBA", (W, H), (0, 0, 0, 255))
    else:
        lt = t - chosen["at"]
        sec = float(chosen.get("from") or 0.0) + lt * float(chosen.get("speed") or 1.0)
        bg = grab(chosen["file"], sec, f"{tmp}/{i}.png")
        sc = interp((chosen.get("keyframes") or {}).get("scale"), lt, float(chosen.get("scale") or 1.0))
        dx = int(round(float(chosen.get("x", W / 2)) - W / 2))
        dy = int(round(float(chosen.get("y", H / 2)) - H / 2))
        if abs(sc - 1.0) > 0.01 or dx or dy:
            big = bg.resize((max(1, int(W * sc)), max(1, int(H * sc))))
            canvas = Image.new("RGBA", (W, H), (0, 0, 0, 255))
            canvas.paste(big, ((W - big.width) // 2 + dx, (H - big.height) // 2 + dy))
            bg = canvas

    for tr in i_tracks:
        for it in tr.get("items", []):
            if it["at"] <= t < it["at"] + it["dur"] and os.path.exists(it["file"]):
                im = Image.open(it["file"]).convert("RGBA")
                nw = max(1, int(round(it.get("width") or im.width)))
                nh = max(1, int(round(im.height * nw / im.width)))
                im = im.resize((nw, nh), Image.LANCZOS)
                bg.alpha_composite(im, (int(it["x"] - nw / 2), int(it["y"] - nh / 2)))

    for tr in t_tracks:
        for it in tr.get("items", []):
            if it["at"] <= t < it["at"] + it["dur"]:
                draw_text(bg, it, plan.get("font"))

    # Draw subtle TikTok/Reels safe-zone guide & center axis on preview sheet only
    gd = ImageDraw.Draw(bg)
    gd.line((W // 2, 210, W // 2, 1650), fill=(0, 255, 255, 65), width=2)
    gd.rectangle((40, 210, 945, 1650), outline=(0, 255, 180, 95), width=3)
    gd.rectangle((945, 880, W - 8, 1650), outline=(255, 120, 80, 95), width=2)
    return bg.convert("RGB").resize((270, 480))


times = args.times
if not times:
    times, last = [], -9.0
    ents = sorted(it["at"] for tr in t_tracks if tr.get("name") != "Subtitles" for it in tr.get("items", []))
    for a in ents:
        if a - last >= 0.85:
            times.append(min(a + 0.45, total - 0.05))
            last = a
    if not times:
        times = [min(0.5, total * 0.5)]

with ThreadPoolExecutor(6) as ex:
    frames = list(ex.map(still, enumerate(times)))

def _label_font():
    for name in ("arial.ttf", "Arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf", "/Library/Fonts/Arial.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, 20)
        except OSError:
            continue
    return ImageFont.load_default()


font = _label_font()
PER, COLS = 16, 8
for n in range(0, len(frames), PER):
    part = frames[n:n + PER]
    sheet = Image.new("RGB", (COLS * 270, ((len(part) + COLS - 1) // COLS) * 480))
    for k, im in enumerate(part):
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, 74, 24), fill="black")
        d.text((4, 2), f"{times[n + k]:.2f}", fill="yellow", font=font)
        sheet.paste(im, ((k % COLS) * 270, (k // COLS) * 480))
    sheet.save(f"preview_{n // PER}.jpg", quality=85)
print(f"Preview ready: {len(frames)} stills -> preview_0.jpg")
