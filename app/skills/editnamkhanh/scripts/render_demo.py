"""Render a lightweight 720x1280 H.264 preview demo from model.json and clips.json into ../output/demo.mp4.

    PYTHONUTF8=1 python render_demo.py [--broll DIR] [--out ../output/demo.mp4]
"""
import argparse
import json
import math
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
W, H = 720, 1280
SCALE = W / 1080.0
UNIT = 5.05 * SCALE
SPACING = -0.05
FPS = 30


def source_of(clips, raw):
    for c in clips:
        if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3:
            return c["path"], c["src"] + raw - c["offset"]
    raise SystemExit(f"Raw {raw:.2f}s outside clips.json")


def probe_audio(path):
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    return bool(res.stdout.strip())


def build_base_timeline(M, clips, broll_dir, tmp_dir):
    """Split timeline into contiguous [t0, t1] segments choosing A-roll or B-roll (with push/zoom), plus audio track."""
    brolls = sorted(M.get("broll", []), key=lambda b: b["a"])
    cuts = {0.0, round(M["total"], 4)}
    for p in M["aroll"]:
        cuts.add(round(p["t"], 4))
        cuts.add(round(p["t"] + p["d"], 4))
    for b in brolls:
        cuts.add(round(max(0.0, b["a"]), 4))
        cuts.add(round(min(M["total"], b["b"]), 4))
    pts = sorted(t for t in cuts if 0.0 <= t <= M["total"] + 1e-4)

    segs = []
    for a, b in zip(pts, pts[1:]):
        if b - a < 1e-3:
            continue
        mid = (a + b) / 2
        ar = next((p for p in M["aroll"] if p["t"] - 1e-3 <= mid <= p["t"] + p["d"] + 1e-3), None)
        br = next((x for x in brolls if x["a"] - 1e-3 <= mid <= x["b"] + 1e-3), None)
        if br:
            f = br["f"] if os.path.isabs(br["f"]) else os.path.join(broll_dir, br["f"])
            src = br["src"] + (a - br["a"])
            segs.append(dict(kind="broll", path=f, src=src, a=a, d=b - a, zoom=br.get("zoom", 1.0), oy=br.get("oy", 0.0), push=br.get("push")))
        elif ar:
            path, src = source_of(clips, ar["a"] + (a - ar["t"]))
            segs.append(dict(kind="aroll", path=path, src=src, a=a, d=b - a, zoom=ar.get("zoom")))

    # Render each segment cleanly to uniform 720x1280 30fps video-only chunk, then concat (fast & glitch-free).
    seg_files = []
    for i, s in enumerate(segs):
        out = os.path.join(tmp_dir, f"seg_{i:04d}.ts")
        seg_files.append(out)
        z = s.get("zoom")
        if s["kind"] == "broll":
            sc = s["zoom"]
            if s.get("push"):
                sc = (s["push"][0] + s["push"][1]) * 0.5 * sc
            sw, sh = int(round(W * max(1.0, sc))), int(round(H * max(1.0, sc)))
            cy = max(0, min(sh - H, (sh - H) // 2 + int(s.get("oy", 0.0) * H / 2)))
            vf = f"scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={W}:{H}:(iw-{W})/2:{cy},fps={FPS},format=yuv420p"
        else:
            sc = 1.0
            if isinstance(z, list) and z:
                sc = sum(pt[1] for pt in z) / len(z)
            if sc > 1.01:
                sw, sh = int(round(W * sc)), int(round(H * sc))
                vf = f"scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={W}:{H},fps={FPS},format=yuv420p"
            else:
                vf = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},fps={FPS},format=yuv420p"
        subprocess.run([
            "ffmpeg", "-v", "error", "-y", "-ss", f"{s['src']:.4f}", "-t", f"{s['d']:.4f}",
            "-i", s["path"], "-an", "-vf", vf, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-f", "mpegts", out,
        ], check=True)

    concat_list = os.path.join(tmp_dir, "concat.txt")
    with open(concat_list, "w", encoding="utf-8") as f:
        for sf in seg_files:
            f.write(f"file '{sf.replace(chr(92), '/')}'\n")
    base_vid = os.path.join(tmp_dir, "base.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", concat_list, "-c", "copy", base_vid], check=True)
    return base_vid


def build_audio_mix(M, clips, tmp_dir):
    """Mix A-roll voice + SFX + BGM into one clean WAV file."""
    total = float(M["total"])
    aroll_parts = []
    for i, p in enumerate(M["aroll"]):
        out = os.path.join(tmp_dir, f"va_{i:04d}.wav")
        path, src = source_of(clips, p["a"])
        if p.get("mute") or not probe_audio(path):
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", f"{p['d']:.4f}", out], check=True)
        else:
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{src:.4f}", "-t", f"{p['d']:.4f}", "-i", path, "-vn", "-ac", "2", "-ar", "44100", out], check=True)
        aroll_parts.append(out)

    alist = os.path.join(tmp_dir, "alist.txt")
    with open(alist, "w", encoding="utf-8") as f:
        for p in aroll_parts:
            f.write(f"file '{p.replace(chr(92), '/')}'\n")
    voice_wav = os.path.join(tmp_dir, "voice.wav")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", alist, voice_wav], check=True)

    # Collect SFX + Music inputs
    sfx_fallback = {
        "pokemon ball sound.mp3": "ball.mp3", "Woosh": "woosh.mp3", "zoom sfx": "zoom.aac",
        "SFX_POP": "pop1.mp3", "pop!": "pop2.mp3", "Pop (lower)": "pop3.mp3",
        "Pop!(1479450)": "pop4.mp3", "Amount display": "cash.mp3", "Data analysis": "scan.wav",
        "【Pencil": "pencil.mp3", "滴滴": "wrong.mp3", "回答正确": "tada.mp3",
        "Realistic sound": "type.mp3", "Remembering woosh": "remember.mp3", "Bell ring": "bell.mp3",
    }
    inputs = ["-i", voice_wav]
    filters = ["[0:a]volume=1.0[a0]"]
    labels = ["[a0]"]
    idx = 1

    tpl_path = os.path.join(HERE, "..", "assets", "tpl.json")
    tpl = json.load(open(tpl_path, encoding="utf-8")) if os.path.exists(tpl_path) else {}

    from planlib import resolve_asset
    for s in M.get("sfx", []):
        spath = s["name"]
        if not os.path.isabs(spath):
            key = next((k for k in tpl.get("sfx", {}) if k.startswith(spath)), None)
            cand = tpl["sfx"][key]["path"] if key else ""
            if cand.startswith("ASSET:"):
                cand = resolve_asset(cand[6:])
            if not cand or not os.path.exists(cand):
                fb = next((v for k, v in sfx_fallback.items() if (key or spath).startswith(k)), None)
                cand = resolve_asset(f"sfx/{fb}") if fb else ""
            spath = cand
        if spath and os.path.exists(spath):
            ms = max(0, int(round(s["t"] * 1000)))
            vol = float(s.get("vol", 0.56))
            inputs += ["-i", spath]
            filters.append(f"[{idx}:a]adelay={ms}|{ms},volume={vol}[a{idx}]")
            labels.append(f"[a{idx}]")
            idx += 1

    if M.get("music"):
        mu = M["music"]
        mpath = mu.get("path") or ""
        if not mpath or not os.path.exists(mpath):
            mpath = os.path.abspath(os.path.join(HERE, "..", "assets", "music", "bgm.mp3"))
        if os.path.exists(mpath):
            inputs += ["-stream_loop", "-1", "-ss", f"{mu.get('src', 0.0):.2f}", "-t", f"{total:.2f}", "-i", mpath]
            filters.append(f"[{idx}:a]volume={float(mu.get('vol', 0.24))}[a{idx}]")
            labels.append(f"[a{idx}]")
            idx += 1

    mix_wav = os.path.join(tmp_dir, "mix.wav")
    if len(labels) == 1:
        return voice_wav
    fc = ";".join(filters) + f";{''.join(labels)}amix=inputs={len(labels)}:duration=first:normalize=0[aout]"
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", fc, "-map", "[aout]", "-t", f"{total:.4f}", mix_wav], check=True)
    return mix_wav


def render_text_patch(t):
    """Pre-render one text layer as a trimmed RGBA patch + (x0, y0) top-left canvas position at 720x1280."""
    lines = [[]]
    for r in t["runs"]:
        frag, size = r[0], r[1]
        fp0 = r[2] if len(r) > 2 else t["font"]
        parts = frag.split("\n")
        for i, part in enumerate(parts):
            if i:
                lines.append([])
            if part:
                lines[-1].append((part, size * UNIT * t["scale"], fp0))
    biggest = max((px for ln in lines for _, px, _ in ln), default=24)
    line_step = biggest * (1.1 + (t.get("line_spacing") or 0.0) * 0.4)
    total_h = max(biggest * 1.4, (len(lines) - 1) * line_step + biggest * 1.35)
    widths = []
    for ln in lines:
        w_ln = sum(ImageFont.truetype(fp, max(6, int(px))).getlength(s) + SPACING * px * len(s) for s, px, fp in ln)
        widths.append(w_ln)
    max_w = max(widths, default=20)
    pad = 24
    pw = max(16, int(math.ceil(max_w)) + pad * 2)
    ph = max(16, int(math.ceil(total_h)) + pad * 2)
    patch = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    d = ImageDraw.Draw(patch)

    if t.get("kind") == "subtitle":
        d.rounded_rectangle((pad - 12, pad - 4, pw - pad + 12, ph - pad + 4), radius=10, fill=(0, 0, 0, 115))

    y0 = ph / 2 - (len(lines) - 1) * line_step / 2
    sh_alpha = int(255 * float(t.get("shadow") or 0.45))
    for n, ln in enumerate(lines):
        x = (pw - widths[n]) / 2 if t.get("align", 1) == 1 else pad
        y = y0 + n * line_step
        for s, px, fp in ln:
            f = ImageFont.truetype(fp, max(6, int(px)))
            for ch in s:
                d.text((x + 2, y + 3), ch, font=f, fill=(0, 0, 0, sh_alpha), anchor="lm")
                d.text((x, y), ch, font=f, fill=(255, 255, 255, 255), anchor="lm")
                x += f.getlength(ch) + SPACING * px
    cx = int(round(t["x"] * SCALE))
    cy = int(round(t["y"] * SCALE))
    return patch, cx - pw // 2, cy - ph // 2


def prepare_overlays(M):
    """Pre-render logo, photos/glass/stickers, texts, and strike lines once at 720x1280."""
    items = []
    if M.get("logo"):
        logo_p = os.path.join(HERE, "..", "assets", "el", "logo.png")
        if os.path.exists(logo_p):
            im = Image.open(logo_p).convert("RGBA")
            lw = int(round(441 * SCALE))
            im = im.resize((lw, max(1, im.height * lw // im.width)), Image.LANCZOS)
            items.append((0.0, M["total"], im, W // 2 - lw // 2, int(round(133 * SCALE)) - im.height // 2, None))

    for q in sorted(M.get("photo", []), key=lambda x: x["a"]):
        if q.get("strike"):
            sw = max(8, int(round(q["w"] * 0.72 * SCALE)))
            sh = max(6, int(round(q["w"] * 0.025 * SCALE)))
            bar = Image.new("RGBA", (sw, sh), (235, 35, 35, 240))
            items.append((q["a"], q["b"], bar, int(round(q["x"] * SCALE)) - sw // 2, int(round(q["y"] * SCALE)) - sh // 2, None))
            continue
        if not os.path.exists(q["path"]):
            continue
        im = Image.open(q["path"]).convert("RGBA")
        if q.get("native"):
            nw = max(1, int(round(im.width * SCALE)))
            nh = max(1, int(round(im.height * SCALE)))
        else:
            nw = max(1, int(round(q["w"] * SCALE)))
            nh = max(1, im.height * nw // im.width)
        im = im.resize((nw, nh), Image.LANCZOS)
        items.append((q["a"], q["b"], im, int(round(q["x"] * SCALE)) - nw // 2, int(round(q["y"] * SCALE)) - nh // 2, q.get("bob")))

    for t in sorted(M.get("text", []), key=lambda x: x["a"]):
        patch, x0, y0 = render_text_patch(t)
        items.append((t["a"], t["b"], patch, x0, y0, t.get("bob")))

    return items


def paste_rgba(canvas, im, x, y):
    """Safely alpha-composite im onto canvas even if x or y is negative or extends past edges."""
    cw, ch = canvas.size
    iw, ih = im.size
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(cw, x + iw), min(ch, y + ih)
    if x1 <= x0 or y1 <= y0:
        return
    crop = im.crop((x0 - x, y0 - y, x1 - x, y1 - y)) if (x0 > x or y0 > y or x1 < x + iw or y1 < y + ih) else im
    canvas.alpha_composite(crop, (x0, y0))


def bob_offset(bob, t):
    if not bob:
        return 0, 0
    age = t - bob["t0"] - bob["start"]
    if age <= 0:
        return 0, 0
    e = min(1.0, age / bob["ease"])
    e = e * e * (3 - 2 * e)
    dx = e * bob["x"] * SCALE * math.sin(2 * math.pi * t / bob["px"] + bob["phase"])
    dy = e * bob["y"] * SCALE * math.sin(2 * math.pi * t / bob["py"] + bob["phase"] * 1.3)
    return int(round(dx)), int(round(dy))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--broll", default="")
    ap.add_argument("--out", default=os.path.join("..", "output", "demo.mp4"))
    args = ap.parse_args()

    M = json.load(open("model.json", encoding="utf-8"))
    clips = json.load(open("clips.json", encoding="utf-8"))
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp_dir:
        base_vid = build_base_timeline(M, clips, args.broll, tmp_dir)
        mix_wav = build_audio_mix(M, clips, tmp_dir)
        overlays = prepare_overlays(M)

        dec = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-i", base_vid, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            stdout=subprocess.PIPE,
        )
        enc = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y",
             "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
             "-i", mix_wav, "-map", "0:v:0", "-map", "1:a:0",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "128k", "-shortest", args.out],
            stdin=subprocess.PIPE,
        )

        frame_bytes = W * H * 3
        fidx = 0
        while True:
            raw = dec.stdout.read(frame_bytes)
            if len(raw) < frame_bytes:
                break
            t = fidx / FPS
            active = [(im, x0, y0, bob) for a, b, im, x0, y0, bob in overlays if a <= t < b]
            if active:
                canvas = Image.frombytes("RGB", (W, H), raw).convert("RGBA")
                for im, x0, y0, bob in active:
                    dx, dy = bob_offset(bob, t)
                    paste_rgba(canvas, im, x0 + dx, y0 + dy)
                enc.stdin.write(canvas.convert("RGB").tobytes())
            else:
                enc.stdin.write(raw)
            fidx += 1

        dec.stdout.close()
        enc.stdin.close()
        if dec.wait() != 0 or enc.wait() != 0:
            raise SystemExit("ffmpeg failed while rendering demo.")

    # Write a compact 4-frame contact strip for optional quick verification.
    os.makedirs("frames", exist_ok=True)
    total = float(M["total"])
    strip = Image.new("RGB", (4 * 270, 480))
    for k, frac in enumerate((0.02, 0.30, 0.62, 0.94)):
        ts = min(max(0.1, total * frac), max(0.1, total - 0.1))
        tmp_jpg = os.path.join("frames", f"_demo_{k}.jpg")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{ts:.2f}", "-i", args.out, "-frames:v", "1", "-vf", "scale=270:480", tmp_jpg], check=True)
        strip.paste(Image.open(tmp_jpg), (k * 270, 0))
        os.remove(tmp_jpg)
    strip.save("demo_strip.jpg", quality=85)
    size_mb = os.path.getsize(args.out) / (1024 * 1024)
    print(f"Demo rendered: {os.path.abspath(args.out)} ({size_mb:.2f} MB), check strip: demo_strip.jpg")


if __name__ == "__main__":
    main()
