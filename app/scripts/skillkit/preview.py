"""Rough stills of capcut/plan.json over the real footage, for every skill (animations, blur and grade are not drawn).
Writes preview_N.jpg in the current folder with the Safe-Zone lines: catch text on a face, layers colliding, text lost on
a bright wall, a black frame. Reads plan.json, so it also shows the edits the user made on the web editor.

    PYTHONUTF8=1 python preview.py [../capcut/plan.json] [t1 t2 ...]      (no times: t=0.05 and each text entrance and cut)
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
from plancore import CAPCUT_LINE, SAFE_BOT, SAFE_RIGHT_X, SAFE_RIGHT_Y, SAFE_TOP, capcut_font as _capcut_font  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")

ap = argparse.ArgumentParser()
ap.add_argument("plan", nargs="?", default="../capcut/plan.json")
ap.add_argument("times", nargs="*", type=float)
args = ap.parse_args()

plan = json.load(open(args.plan, encoding="utf-8"))
W, H = plan["canvas"]
shown = [t for t in plan["tracks"] if not t.get("hidden")]
v_tracks = [t for t in shown if t.get("type") == "video"]
i_tracks = [t for t in shown if t.get("type") == "image"]
t_tracks = [t for t in shown if t.get("type") == "text"]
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
    return _capcut_font(fp, size) or ImageFont.load_default(size=max(8, int(size)))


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
    line_h = max_sz * CAPCUT_LINE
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
        bw = max(widths, default=20) + max(24, max_sz * 0.48)
        bh = len(lines) * line_h + max(14, max_sz * 0.24)
        col = hex_rgba(bgo.get("color", "#000000"), int(255 * float(bgo.get("alpha", 0.45))))
        rad = float(bgo.get("radius", 0.15)) * bh * 0.4
        box = (it["x"] - bw / 2, it["y"] - bh / 2, it["x"] + bw / 2, it["y"] + bh / 2)
        if rad <= 0.5:
            d.rectangle(box, fill=col)
        else:
            d.rounded_rectangle(box, radius=rad, fill=col)

    y0 = it["y"] - (len(lines) - 1) * line_h / 2
    for n, ln in enumerate(lines):
        x = it["x"] - widths[n] / 2
        y = y0 + n * line_h
        stroke = it.get("stroke") if isinstance(it.get("stroke"), dict) else None
        has_shadow = it.get("shadow") not in (False, None, 0)
        for s, rs, rf, rc in ln:
            f = capcut_font(rf, rs)
            sw = int(round(float(stroke.get("width", 0)) * rs)) if stroke else 0
            sc = hex_rgba(stroke.get("color", "#1A1A1A")) if stroke else None
            for ch in s:
                if has_shadow:
                    d.text((x + 3, y + 4), ch, font=f, fill=(0, 0, 0, 140), anchor="lm")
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
        src = chosen.get("from", 0.0) + (t - chosen["at"]) * chosen.get("speed", 1.0)
        bg = grab(chosen["file"], src, os.path.join(tmp, f"f{i}.png"))
        # Same as the demo renderer: fill the frame, then scale and move by the item's scale and x/y.
        kf, lt = chosen.get("keyframes", {}), t - chosen["at"]
        sc = interp(kf.get("scale"), lt, chosen.get("scale", 1.0))
        dx = interp(kf.get("x"), lt, chosen.get("x", W / 2)) - W / 2
        dy = interp(kf.get("y"), lt, chosen.get("y", H / 2)) - H / 2
        if abs(sc - 1.0) > 1e-3 or abs(dx) > 0.5 or abs(dy) > 0.5:
            nw, nh = int(W * sc), int(H * sc)
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 255))
            layer.paste(bg.resize((nw, nh), Image.LANCZOS), (int((W - nw) / 2 + dx), int((H - nh) / 2 + dy)))
            bg = layer

    for tr in i_tracks:
        for it in tr.get("items", []):
            if not (it["at"] <= t < it["at"] + it["dur"]):
                continue
            im = Image.open(it["file"]).convert("RGBA")
            nw = int(round(it.get("width", im.width)))
            nh = int(round(im.height * nw / max(1, im.width)))
            im = im.resize((nw, nh), Image.LANCZOS)
            op = interp(it.get("keyframes", {}).get("opacity"), t - it["at"], it.get("opacity", 1.0))
            if op < 0.99:
                a = im.split()[3].point(lambda p: int(p * op))
                im.putalpha(a)
            bg.alpha_composite(im, (int(it["x"] - nw / 2), int(it["y"] - nh / 2)))

    for tr in t_tracks:
        for it in tr.get("items", []):
            if it["at"] <= t < it["at"] + it["dur"]:
                draw_text(bg, it, plan.get("font"))

    d = ImageDraw.Draw(bg)
    d.line([(0, SAFE_TOP), (W, SAFE_TOP)], fill=(0, 255, 160, 140), width=3)
    d.line([(0, SAFE_BOT), (W, SAFE_BOT)], fill=(0, 255, 160, 140), width=3)
    d.rectangle((SAFE_RIGHT_X, SAFE_RIGHT_Y, W - 2, SAFE_BOT), outline=(255, 220, 0, 140), width=3)
    d.rectangle((8, 8, 175, 58), fill=(0, 0, 0, 190))
    d.text((18, 16), f"{t:.2f}s", fill=(255, 255, 255, 255), font=ImageFont.load_default(size=30))
    return bg.convert("RGB").resize((270, 480), Image.LANCZOS)


if args.times:
    times = args.times
else:
    times = [0.05]  # always inspect the 3-frame Cover first
    for tr in t_tracks:
        for it in tr.get("items", []):
            mid = round(min(it["at"] + 0.35, it["at"] + it["dur"] / 2), 2)
            if mid >= 0.10:
                times.append(mid)
    for tr in v_tracks[-1:]:
        for it in tr.get("items", []):
            mid = round(it["at"] + min(0.35, it["dur"] / 2), 2)
            if mid >= 0.10:
                times.append(mid)
    times = sorted(set(t for t in times if 0 <= t < total))
    # deduplicate close timestamps (< 0.55s) while always preserving t=0.05 cover
    dedup = []
    for t in times:
        if not dedup or t == 0.05 or t - dedup[-1] >= 0.55:
            dedup.append(t)
    times = dedup[:16]

with ThreadPoolExecutor(max_workers=4) as ex:
    tiles = list(ex.map(still, enumerate(times)))

cols = 4
for p in range(0, len(tiles), 8):
    chunk = tiles[p:p + 8]
    rows = (len(chunk) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * 270, rows * 480), (18, 18, 18))
    for k, tile in enumerate(chunk):
        sheet.paste(tile, ((k % cols) * 270, (k // cols) * 480))
    out = f"preview_{p // 8 + 1}.jpg"
    sheet.save(out, quality=88)
    print(f"wrote {out} ({len(chunk)} frames: {', '.join(f'{t:.2f}s' for t in times[p:p + 8])})")
