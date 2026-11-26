"""Universal lightweight preview demo renderer from capcut/plan.json (max long side <= 1280px, H.264 CRF 28).

    PYTHONUTF8=1 python render_plan_demo.py <capcut/plan.json> <output/demo.mp4>
"""
import argparse
import json
import math
import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding="utf-8")
FPS = 30


def hex_rgba(h, alpha=255):
    h = (h or "#FFFFFF").lstrip("#")
    if len(h) != 6:
        return (255, 255, 255, alpha)
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def paste_rgba(canvas, im, x, y):
    cw, ch = canvas.size
    iw, ih = im.size
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(cw, x + iw), min(ch, y + ih)
    if x1 <= x0 or y1 <= y0:
        return
    crop = im.crop((x0 - x, y0 - y, x1 - x, y1 - y)) if (x0 > x or y0 > y or x1 < x + iw or y1 < y + ih) else im
    canvas.alpha_composite(crop, (x0, y0))


def interp(pts, t, default=1.0):
    if not pts:
        return default
    if t <= pts[0][0]:
        return pts[0][1]
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if t <= t1:
            return v0 + (v1 - v0) * ((t - t0) / max(1e-6, t1 - t0))
    return pts[-1][1]


def probe_audio(path):
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    return bool(res.stdout.strip())


def build_base_video(plan, out_w, out_h, total, tmp_dir):
    """Build contiguous base video layer from video tracks (upper video track wins)."""
    v_tracks = [t for t in plan.get("tracks", []) if t.get("type") == "video"]
    cuts = {0.0, round(total, 4)}
    for tr in v_tracks:
        for it in tr.get("items", []):
            cuts.add(round(max(0.0, it["at"]), 4))
            cuts.add(round(min(total, it["at"] + it["dur"]), 4))
    pts = sorted(t for t in cuts if 0.0 <= t <= total + 1e-4)

    seg_files = []
    for i, (a, b) in enumerate(zip(pts, pts[1:])):
        if b - a < 1e-3:
            continue
        mid = (a + b) / 2
        chosen = None
        for tr in reversed(v_tracks):
            hit = next((it for it in tr.get("items", []) if it["at"] - 1e-3 <= mid <= it["at"] + it["dur"] + 1e-3), None)
            if hit:
                chosen = hit
                break
        out = os.path.join(tmp_dir, f"v_{i:04d}.ts")
        seg_files.append(out)
        if not chosen:
            subprocess.run([
                "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s={out_w}x{out_h}:r={FPS}",
                "-t", f"{b - a:.4f}", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-pix_fmt", "yuv420p", "-f", "mpegts", out,
            ], check=True)
            continue

        spd = float(chosen.get("speed") or 1.0)
        src = float(chosen.get("from") or 0.0) + (a - chosen["at"]) * spd
        sc = float(chosen.get("scale") or 1.0)
        kf_sc = chosen.get("keyframes", {}).get("scale")
        if kf_sc:
            sc = sum(p[1] for p in kf_sc) / len(kf_sc)
        sw, sh = max(out_w, int(round(out_w * sc))), max(out_h, int(round(out_h * sc)))
        setpts = f"setpts=PTS/{spd}," if abs(spd - 1.0) > 1e-3 else ""
        vf = f"{setpts}scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={out_w}:{out_h},fps={FPS},format=yuv420p"
        subprocess.run([
            "ffmpeg", "-v", "error", "-y", "-ss", f"{src:.4f}", "-t", f"{(b - a) * spd:.4f}",
            "-i", chosen["file"], "-an", "-vf", vf, "-t", f"{b - a:.4f}",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-f", "mpegts", out,
        ], check=True)

    clist = os.path.join(tmp_dir, "vlist.txt")
    with open(clist, "w", encoding="utf-8") as f:
        for sf in seg_files:
            f.write(f"file '{sf.replace(chr(92), '/')}'\n")
    base_vid = os.path.join(tmp_dir, "base.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", clist, "-c", "copy", base_vid], check=True)
    return base_vid


def build_audio_mix(plan, total, tmp_dir):
    """Mix video audio (where volume > 0) + audio tracks."""
    inputs = ["-f", "lavfi", "-i", f"anullsrc=r=44100:cl=stereo"]
    filters = [f"[0:a]atrim=0:{total:.4f}[a0]"]
    labels = ["[a0]"]
    idx = 1

    for tr in plan.get("tracks", []):
        if tr.get("type") not in ("video", "audio"):
            continue
        for it in tr.get("items", []):
            vol = float(it.get("volume") if "volume" in it else (1.0 if tr["type"] == "video" else 0.6))
            if vol <= 0.001 or not os.path.exists(it.get("file", "")):
                continue
            if tr["type"] == "video" and not probe_audio(it["file"]):
                continue
            src = float(it.get("from") or 0.0)
            dur = float(it["dur"])
            ms = max(0, int(round(it["at"] * 1000)))
            spd = float(it.get("speed") or 1.0)
            inputs += ["-ss", f"{src:.4f}", "-t", f"{dur * spd:.4f}", "-i", it["file"]]
            chain = [f"[{idx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo"]
            if abs(spd - 1.0) > 1e-3 and 0.5 <= spd <= 2.0:
                chain.append(f"atempo={spd:.3f}")
            if it.get("fadeIn"):
                chain.append(f"afade=t=in:d={float(it['fadeIn']):.2f}")
            if it.get("fadeOut"):
                st = max(0.0, dur - float(it["fadeOut"]))
                chain.append(f"afade=t=out:st={st:.2f}:d={float(it['fadeOut']):.2f}")
            chain.append(f"volume={vol:.3f}")
            chain.append(f"adelay={ms}|{ms}")
            filters.append(",".join(chain) + f"[a{idx}]")
            labels.append(f"[a{idx}]")
            idx += 1

    mix_wav = os.path.join(tmp_dir, "mix.wav")
    fc = ";".join(filters) + f";{''.join(labels)}amix=inputs={len(labels)}:duration=first:normalize=0[aout]"
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", fc, "-map", "[aout]", "-t", f"{total:.4f}", mix_wav], check=True)
    return mix_wav


def prepare_overlays(plan, out_w, out_h):
    cw, ch = plan["canvas"]
    scale = out_w / float(cw)
    default_font = plan.get("font")
    items = []

    for tr in plan.get("tracks", []):
        if tr.get("type") == "image":
            for it in tr.get("items", []):
                if not os.path.exists(it.get("file", "")):
                    continue
                im = Image.open(it["file"]).convert("RGBA")
                w_px = (it.get("width") or im.width) * float(it.get("scale") or 1.0) * scale
                nw = max(1, int(round(w_px)))
                nh = max(1, int(round(im.height * nw / max(1, im.width))))
                im = im.resize((nw, nh), Image.LANCZOS)
                cx = int(round((it.get("x", cw / 2)) * scale))
                cy = int(round((it.get("y", ch / 2)) * scale))
                items.append((it["at"], it["at"] + it["dur"], im, cx - nw // 2, cy - nh // 2, it.get("keyframes", {})))

        elif tr.get("type") == "text":
            for it in tr.get("items", []):
                font_path = it.get("font") or default_font
                if not font_path or not os.path.exists(font_path):
                    continue
                size_px = max(8, int(round((it.get("size") or 80) * scale)))
                f = ImageFont.truetype(font_path, size_px)
                runs = it.get("runs") or [{"text": it.get("text", ""), "color": it.get("color", "#FFFFFF")}]
                full_text = "".join(r.get("text", "") for r in runs)
                lines_txt = full_text.split("\n")
                pad = 16
                line_h = size_px * 1.2
                max_w = max((f.getlength(ln) for ln in lines_txt), default=20)
                pw = max(16, int(math.ceil(max_w)) + pad * 2)
                ph = max(16, int(math.ceil(len(lines_txt) * line_h)) + pad * 2)
                patch = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
                d = ImageDraw.Draw(patch)
                stroke = it.get("stroke")
                sw = max(1, int(round((stroke.get("width") or 2) * scale))) if stroke else 0
                scol = hex_rgba(stroke.get("color")) if stroke else None

                # Render line by line preserving runs colors
                cur_line = 0
                x_cursor = pad if it.get("align") == "left" else (pw - f.getlength(lines_txt[0])) / 2
                for r in runs:
                    col = hex_rgba(r.get("color") or it.get("color") or "#FFFFFF")
                    parts = r.get("text", "").split("\n")
                    for p_idx, part in enumerate(parts):
                        if p_idx > 0:
                            cur_line += 1
                            ln_w = f.getlength(lines_txt[cur_line]) if cur_line < len(lines_txt) else 0
                            x_cursor = pad if it.get("align") == "left" else (pw - ln_w) / 2
                        y_pos = pad + cur_line * line_h + line_h * 0.5
                        if part:
                            if sw and scol:
                                d.text((x_cursor, y_pos), part, font=f, fill=col, stroke_width=sw, stroke_fill=scol, anchor="lm")
                            else:
                                d.text((x_cursor + 2, y_pos + 2), part, font=f, fill=(0, 0, 0, 120), anchor="lm")
                                d.text((x_cursor, y_pos), part, font=f, fill=col, anchor="lm")
                            x_cursor += f.getlength(part)

                cx = int(round((it.get("x", cw / 2)) * scale))
                cy = int(round((it.get("y", ch / 2)) * scale))
                items.append((it["at"], it["at"] + it["dur"], patch, cx - pw // 2, cy - ph // 2, it.get("keyframes", {})))
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("plan_json")
    ap.add_argument("out_mp4")
    args = ap.parse_args()

    plan = json.load(open(args.plan_json, encoding="utf-8"))
    cw, ch = plan["canvas"]
    scale = min(1.0, 1280.0 / max(cw, ch))
    out_w = max(2, int(round(cw * scale)) & ~1)
    out_h = max(2, int(round(ch * scale)) & ~1)
    total = max(
        (it["at"] + it["dur"] for tr in plan.get("tracks", []) for it in tr.get("items", [])),
        default=1.0,
    )
    os.makedirs(os.path.dirname(os.path.abspath(args.out_mp4)), exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp_dir:
        base_vid = build_base_video(plan, out_w, out_h, total, tmp_dir)
        mix_wav = build_audio_mix(plan, total, tmp_dir)
        overlays = prepare_overlays(plan, out_w, out_h)

        dec = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-i", base_vid, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            stdout=subprocess.PIPE,
        )
        enc = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-y",
             "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{out_w}x{out_h}", "-r", str(FPS), "-i", "-",
             "-i", mix_wav, "-map", "0:v:0", "-map", "1:a:0",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "128k", "-shortest", args.out_mp4],
            stdin=subprocess.PIPE,
        )

        frame_bytes = out_w * out_h * 3
        fidx = 0
        while True:
            raw = dec.stdout.read(frame_bytes)
            if len(raw) < frame_bytes:
                break
            t = fidx / FPS
            active = [(im, x0, y0, kf) for a, b, im, x0, y0, kf in overlays if a <= t < b]
            if active:
                canvas = Image.frombytes("RGB", (out_w, out_h), raw).convert("RGBA")
                for im, x0, y0, kf in active:
                    paste_rgba(canvas, im, x0, y0)
                enc.stdin.write(canvas.convert("RGB").tobytes())
            else:
                enc.stdin.write(raw)
            fidx += 1

        dec.stdout.close()
        enc.stdin.close()
        if dec.wait() != 0 or enc.wait() != 0:
            raise SystemExit("ffmpeg failed while rendering plan demo.")

    strip = Image.new("RGB", (4 * 270, 480))
    with tempfile.TemporaryDirectory() as sdir:
        for k, frac in enumerate((0.02, 0.30, 0.62, 0.94)):
            ts = min(max(0.1, total * frac), max(0.1, total - 0.1))
            tmp_jpg = os.path.join(sdir, f"{k}.jpg")
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{ts:.2f}", "-i", args.out_mp4, "-frames:v", "1", "-vf", "scale=270:480:force_original_aspect_ratio=decrease,pad=270:480:(ow-iw)/2:(oh-ih)/2", tmp_jpg], check=True)
            strip.paste(Image.open(tmp_jpg), (k * 270, 0))
    strip.save("demo_strip.jpg", quality=85)
    print(f"Plan demo rendered: {os.path.abspath(args.out_mp4)}")


if __name__ == "__main__":
    main()
