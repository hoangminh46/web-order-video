"""Quick visual preview of a CapCut draft at selected timestamps (or auto-sampled text/cut moments).

    PYTHONUTF8=1 python draft-preview.py <project_dir> --out <out_dir> [--draft <file>] [--at 0.5,2.0] [--sheet] [--no-safe-zone]

Renders visible video/photo layers via ffmpeg and composites text layers + 4:5 safe-zone guides with Pillow.
Works identically on macOS and Windows without opening CapCut.
"""
import argparse
import io
import json
import math
import os
import re
import subprocess
import sys
import unicodedata

from PIL import Image, ImageDraw, ImageFont, ImageOps

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

US = 1_000_000
PX_PER_SIZE = 6.8
DRAFT_PLACEHOLDER = re.compile(r"^##_draftpath_placeholder_[^#]+_##[\\/]?")
WIN_ABS = re.compile(r"^[a-zA-Z]:[\\/]|^\\\\")
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SHARED_FONTS_DIR = os.path.normpath(os.path.join(SCRIPT_DIR, "..", "assets", "shared", "fonts"))
FALLBACK_FONT = os.path.join(SHARED_FONTS_DIR, "Montserrat-Bold.otf")
_FONT_INDEX = None


def _subprocess_kwargs():
    kw = {"stdout": subprocess.PIPE, "stderr": subprocess.PIPE}
    if os.name == "nt" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        kw["creationflags"] = subprocess.CREATE_NO_WINDOW
    return kw


def resolve_existing_path(project_dir, raw_path):
    s = str(raw_path or "").strip()
    if not s:
        return None
    if DRAFT_PLACEHOLDER.match(s):
        full = os.path.abspath(os.path.join(project_dir, DRAFT_PLACEHOLDER.sub("", s)))
    elif WIN_ABS.match(s):
        if os.name != "nt":
            return None
        full = s
    elif s.startswith("/") and not s.startswith("//"):
        if os.name == "nt":
            return None
        full = s
    elif os.path.isabs(s):
        full = s
    else:
        full = os.path.abspath(os.path.join(project_dir, s))

    for candidate in (full, unicodedata.normalize("NFC", full), unicodedata.normalize("NFD", full)):
        if os.path.exists(candidate):
            return candidate
    return None


def find_draft_file(project_dir):
    candidates = []
    for name in ("draft_content.json", "draft_info.json"):
        p = os.path.join(project_dir, name)
        if os.path.isfile(p):
            candidates.append(p)
    if not candidates:
        return None
    timelines = os.path.join(project_dir, "Timelines")
    if os.path.isdir(timelines):
        try:
            with open(candidates[0], "r", encoding="utf-8") as f:
                draft_id = json.load(f).get("id")
            if draft_id:
                for name in ("draft_content.json", "draft_info.json"):
                    p = os.path.join(timelines, str(draft_id), name)
                    if os.path.isfile(p):
                        candidates.append(p)
        except Exception:
            pass
    return max(candidates, key=lambda p: os.path.getmtime(p))


def build_material_index(data):
    idx = {}
    for key, items in (data.get("materials") or {}).items():
        if not isinstance(items, list):
            continue
        for m in items:
            if isinstance(m, dict) and m.get("id"):
                idx[m["id"]] = (key, m)
    return idx


def auto_timestamps(data, max_frames=16):
    total = (data.get("duration") or 0) / US
    if total <= 0:
        return [(0.0, "EMPTY")]
    marks = []
    for tr in data.get("tracks") or []:
        ttype = tr.get("type")
        kind = "TEXT" if ttype == "text" else ("CUT" if ttype == "video" else None)
        if not kind:
            continue
        for seg in tr.get("segments") or []:
            if seg.get("visible") is False:
                continue
            trng = seg.get("target_timerange") or {}
            start = (trng.get("start") or 0) / US
            dur = (trng.get("duration") or 0) / US
            if dur <= 0:
                continue
            off = min(0.45, dur / 2) if kind == "TEXT" else min(0.2, dur / 2)
            t = min(max(0.05, start + off), max(0.05, total - 0.05))
            marks.append((t, kind))
    if not marks:
        return [(min(0.1, total / 2), "FRAME")]
    out = []
    for t, kind in sorted(marks):
        if out:
            dt = t - out[-1][0]
            min_gap = 0.35 if (kind == "TEXT" and out[-1][1] == "TEXT") else 0.7
            if dt < min_gap:
                if kind == "TEXT" and out[-1][1] == "CUT":
                    out[-1] = (t, kind)
                continue
        out.append((t, kind))
    if max_frames and len(out) > max_frames:
        step = len(out) / max_frames
        out = [out[int(i * step)] for i in range(max_frames)]
    return out


def extract_video_frame(media_path, source_sec, max_dim):
    cmd = [
        "ffmpeg", "-v", "error",
        "-ss", f"{max(0.0, source_sec):.3f}",
        "-i", media_path,
        "-frames:v", "1",
        "-vf", f"scale='if(gte(iw,ih),min({max_dim},iw),-2)':'if(gte(iw,ih),-2,min({max_dim},ih))'",
        "-f", "image2pipe", "-vcodec", "png", "-",
    ]
    res = subprocess.run(cmd, **_subprocess_kwargs())
    if res.returncode != 0 or not res.stdout:
        return None
    try:
        return Image.open(io.BytesIO(res.stdout)).convert("RGBA")
    except Exception:
        return None


def load_photo(media_path, max_dim):
    try:
        with Image.open(media_path) as im:
            im = ImageOps.exif_transpose(im).convert("RGBA")
            if max(im.width, im.height) > max_dim:
                im.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
            return im
    except Exception:
        return None


def _font_key(filename):
    stem = os.path.splitext(filename)[0].lower()
    return re.sub(r"[\s_\-]+", "", stem)


def _find_font_by_name(raw_path):
    global _FONT_INDEX
    base = os.path.basename(str(raw_path or "").replace("\\", "/")).strip()
    if not base:
        return None
    if _FONT_INDEX is None:
        _FONT_INDEX = {}
        dirs = [SHARED_FONTS_DIR]
        if os.name == "nt":
            win = os.environ.get("WINDIR", r"C:\Windows")
            local = os.environ.get("LOCALAPPDATA", "")
            dirs.append(os.path.join(win, "Fonts"))
            if local:
                dirs.append(os.path.join(local, "Microsoft", "Windows", "Fonts"))
        else:
            dirs.extend([
                os.path.expanduser("~/Library/Fonts"),
                "/Library/Fonts",
                "/System/Library/Fonts",
                "/usr/share/fonts",
            ])
        for d in dirs:
            if not d or not os.path.isdir(d):
                continue
            try:
                for fn in os.listdir(d):
                    if not fn.lower().endswith((".ttf", ".otf", ".ttc")):
                        continue
                    key = _font_key(fn)
                    if key and key not in _FONT_INDEX:
                        _FONT_INDEX[key] = os.path.join(d, fn)
            except OSError:
                continue
    return _FONT_INDEX.get(_font_key(base))


def load_font(font_path, px_size, project_dir):
    px = max(10, int(round(px_size)))
    candidates = []
    if font_path:
        found = resolve_existing_path(project_dir, font_path) or _find_font_by_name(font_path)
        if found:
            candidates.append(found)
    if os.path.isfile(FALLBACK_FONT):
        candidates.append(FALLBACK_FONT)
    for c in candidates:
        try:
            return ImageFont.truetype(c, px)
        except Exception:
            continue
    return ImageFont.load_default()


def rgb_tuple(val, default=(255, 255, 255)):
    if isinstance(val, (list, tuple)) and len(val) >= 3:
        return tuple(max(0, min(255, int(round(float(c) * 255)))) for c in val[:3])
    if isinstance(val, str) and re.match(r"^#[0-9a-fA-F]{6}$", val):
        return (int(val[1:3], 16), int(val[3:5], 16), int(val[5:7], 16))
    return default


def composite_layer(canvas, layer, clip, canvas_w, canvas_h):
    clip = clip or {}
    sx = float((clip.get("scale") or {}).get("x", 1.0))
    sy = float((clip.get("scale") or {}).get("y", sx))
    tx = float((clip.get("transform") or {}).get("x", 0.0))
    ty = float((clip.get("transform") or {}).get("y", 0.0))
    rot = float(clip.get("rotation", 0.0))
    alpha = float(clip.get("alpha", 1.0))
    flip = clip.get("flip") or {}

    if flip.get("horizontal"):
        layer = ImageOps.mirror(layer)
    if flip.get("vertical"):
        layer = ImageOps.flip(layer)

    # CapCut fits media inside the canvas (contain) at scale 1.0.
    fit = min(canvas_w / max(1, layer.width), canvas_h / max(1, layer.height))
    nw = max(1, int(round(layer.width * fit * abs(sx))))
    nh = max(1, int(round(layer.height * fit * abs(sy))))
    layer = layer.resize((nw, nh), Image.Resampling.LANCZOS)

    if abs(rot) > 0.1:
        layer = layer.rotate(-rot, resample=Image.Resampling.BICUBIC, expand=True)

    if 0.0 <= alpha < 0.999:
        r, g, b, a = layer.split()
        a = a.point(lambda p: int(p * alpha))
        layer = Image.merge("RGBA", (r, g, b, a))

    cx = int(round(canvas_w * 0.5 * (1.0 + tx)))
    cy = int(round(canvas_h * 0.5 * (1.0 - ty)))
    x0 = cx - layer.width // 2
    y0 = cy - layer.height // 2
    canvas.alpha_composite(layer, (x0, y0))


def draw_text_segment(canvas, seg, mat, project_dir, orig_w, canvas_w, canvas_h):
    try:
        content = json.loads(mat.get("content") or "{}")
    except Exception:
        content = {}
    text = str(content.get("text") or "").strip()
    if not text:
        return
    styles = content.get("styles") or []
    st0 = styles[0] if styles else {}
    cap_size = float(st0.get("size") or mat.get("font_size") or 8)
    clip = seg.get("clip") or {}
    sx = float((clip.get("scale") or {}).get("x", 1.0))
    tx = float((clip.get("transform") or {}).get("x", 0.0))
    ty = float((clip.get("transform") or {}).get("y", 0.0))
    rot = float(clip.get("rotation", 0.0))

    font_path = (st0.get("font") or {}).get("path") or mat.get("font_path") or ""
    px_size = cap_size * PX_PER_SIZE * (canvas_w / 1080.0) * abs(sx)
    font = load_font(font_path, px_size, project_dir)

    fill_obj = st0.get("fill") or {}
    fill_rgb = rgb_tuple(((fill_obj.get("content") or {}).get("solid") or {}).get("color") or mat.get("text_color"))
    fill_alpha = int(round(255 * float(fill_obj.get("alpha", mat.get("text_alpha", 1.0)))))
    fill_rgba = (*fill_rgb, max(0, min(255, fill_alpha)))

    strokes = st0.get("strokes") or []
    stroke_w = 0
    stroke_rgba = None
    if strokes:
        s0 = strokes[0]
        s_rgb = rgb_tuple(((s0.get("content") or {}).get("solid") or {}).get("color"), (0, 0, 0))
        stroke_w = max(1, int(round(float(s0.get("width", 0.06)) * px_size * 0.45)))
        stroke_rgba = (*s_rgb, fill_rgba[3])

    align_map = {0: "left", 1: "center", 2: "right"}
    align = align_map.get(mat.get("alignment", 1), "center")

    # Measure text on a scratch image so rotation & background box align accurately.
    probe_draw = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    bbox = probe_draw.multiline_textbbox((0, 0), text, font=font, align=align, stroke_width=stroke_w)
    tw = max(1, bbox[2] - bbox[0])
    th = max(1, bbox[3] - bbox[1])
    pad = max(8, int(round(px_size * 0.35)))
    layer = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    # Background pill if enabled (CapCut check_flag bit 16 = background)
    if (int(mat.get("check_flag") or 0) & 16) and mat.get("background_color"):
        bg_rgb = rgb_tuple(mat.get("background_color"), (0, 0, 0))
        bg_a = int(round(255 * float(mat.get("background_alpha", 0.5))))
        radius = int(round(min(layer.width, layer.height) * 0.25))
        draw.rounded_rectangle((0, 0, layer.width - 1, layer.height - 1), radius=radius, fill=(*bg_rgb, max(0, min(255, bg_a))))

    ox = pad - bbox[0]
    oy = pad - bbox[1]

    if mat.get("has_shadow") or st0.get("shadows"):
        sh_a = int(round(180 * float(mat.get("shadow_alpha", 0.6))))
        sh_off = max(1, int(round(px_size * 0.07)))
        draw.multiline_text((ox + sh_off, oy + sh_off), text, font=font, fill=(0, 0, 0, sh_a), align=align)

    draw.multiline_text(
        (ox, oy), text, font=font, fill=fill_rgba, align=align,
        stroke_width=stroke_w, stroke_fill=stroke_rgba,
    )

    if abs(rot) > 0.1:
        layer = layer.rotate(-rot, resample=Image.Resampling.BICUBIC, expand=True)

    cx = int(round(canvas_w * 0.5 * (1.0 + tx)))
    cy = int(round(canvas_h * 0.5 * (1.0 - ty)))
    canvas.alpha_composite(layer, (cx - layer.width // 2, cy - layer.height // 2))


def render_frame(data, index, project_dir, t_sec, fw, fh, safe_zone=True, label=""):
    t_us = int(round(t_sec * US))
    cc = data.get("canvas_config") or {}
    orig_w = int(cc.get("width") or 1080)
    orig_h = int(cc.get("height") or 1920)
    canvas = Image.new("RGBA", (fw, fh), (18, 20, 24, 255))
    max_dim = max(fw, fh)

    for track in data.get("tracks") or []:
        ttype = track.get("type")
        if ttype not in ("video", "text"):
            continue
        for seg in track.get("segments") or []:
            if seg.get("visible") is False:
                continue
            trng = seg.get("target_timerange") or {}
            start = trng.get("start", 0)
            dur = trng.get("duration", 0)
            if not (start <= t_us < start + dur):
                continue
            entry = index.get(seg.get("material_id"))
            if not entry:
                continue
            key, mat = entry
            if key == "videos":
                media_path = resolve_existing_path(project_dir, mat.get("path"))
                if not media_path:
                    continue
                if mat.get("type") == "photo":
                    layer = load_photo(media_path, max_dim)
                else:
                    sr = seg.get("source_timerange") or {"start": 0}
                    speed = float(seg.get("speed") or 1.0)
                    src_sec = (sr.get("start", 0) + (t_us - start) * speed) / US
                    layer = extract_video_frame(media_path, src_sec, max_dim)
                if layer is not None:
                    composite_layer(canvas, layer, seg.get("clip"), fw, fh)
            elif key == "texts":
                draw_text_segment(canvas, seg, mat, project_dir, orig_w, fw, fh)

    out = canvas.convert("RGB")
    draw = ImageDraw.Draw(out)

    # 4:5 safe-zone guides for vertical 9:16 frames (y 285..1635 on 1080x1920)
    if safe_zone and orig_h > orig_w:
        sy0 = int(round(fh * 285 / 1920))
        sy1 = int(round(fh * 1635 / 1920))
        draw.line([(0, sy0), (fw - 1, sy0)], fill=(0, 230, 150), width=1)
        draw.line([(0, sy1), (fw - 1, sy1)], fill=(0, 230, 150), width=1)

    tag = f"{t_sec:.2f}s{(' ' + label) if label else ''}"
    draw.rectangle((0, 0, min(fw, 12 + len(tag) * 7), 20), fill=(0, 0, 0))
    draw.text((5, 4), tag, fill=(255, 235, 90))
    return out


def main():
    parser = argparse.ArgumentParser(description="Render preview frames from a CapCut draft.")
    parser.add_argument("project", help="CapCut project directory")
    parser.add_argument("--draft", help="Explicit draft JSON path")
    parser.add_argument("--out", default=".", help="Output directory")
    parser.add_argument("--at", help="Comma-separated timestamps in seconds (e.g. 0.5,2.3,5.0)")
    parser.add_argument("--sheet", action="store_true", help="Combine frames into contact sheet JPG(s)")
    parser.add_argument("--no-safe-zone", action="store_true", help="Hide 4:5 safe-zone guides")
    parser.add_argument("--qa", action="store_true", help="Every cut and text entry of the whole video, as an order's demo check (no 16-frame cap)")
    args = parser.parse_args()

    project_dir = os.path.abspath(args.project)
    draft_file = os.path.abspath(args.draft) if args.draft else find_draft_file(project_dir)
    if not draft_file or not os.path.isfile(draft_file):
        sys.stderr.write(f"Không tìm thấy file draft trong {project_dir}\n")
        sys.exit(1)

    with open(draft_file, "r", encoding="utf-8") as f:
        data = json.load(f)

    cc = data.get("canvas_config") or {}
    orig_w = max(64, int(cc.get("width") or 1080))
    orig_h = max(64, int(cc.get("height") or 1920))
    target_long = 640 if args.sheet else 960
    scale = target_long / max(orig_w, orig_h)
    fw = max(64, int(round(orig_w * scale)))
    fh = max(64, int(round(orig_h * scale)))

    if args.at:
        times = []
        for tok in str(args.at).split(","):
            tok = tok.strip()
            if not tok:
                continue
            val = float(tok)
            if val < 0:
                raise ValueError(f"Mốc thời gian âm: {tok}")
            times.append((val, ""))
    else:
        times = auto_timestamps(data, max_frames=None if args.qa else 16)

    if not times:
        sys.stderr.write("Không có mốc thời gian hợp lệ để xem trước.\n")
        sys.exit(1)

    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    index = build_material_index(data)
    frames = [
        render_frame(data, index, project_dir, t, fw, fh, safe_zone=not args.no_safe_zone, label=kind)
        for t, kind in times
    ]

    written = []
    if args.sheet:
        per = 8
        cols = min(4, len(frames))
        for start_i in range(0, len(frames), per):
            chunk = frames[start_i:start_i + per]
            rows = math.ceil(len(chunk) / cols)
            sheet = Image.new("RGB", (cols * fw, rows * fh), (12, 14, 18))
            for k, im in enumerate(chunk):
                sheet.paste(im, ((k % cols) * fw, (k // cols) * fh))
            base = "qa_sheet" if args.qa else "preview_sheet"
            name = f"{base}.jpg" if len(frames) <= per else f"{base}_{start_i // per + 1}.jpg"
            dest = os.path.join(out_dir, name)
            sheet.save(dest, quality=88)
            written.append(dest)
    else:
        for idx_f, (im, (t, _)) in enumerate(zip(frames, times), start=1):
            name = f"preview_{idx_f:02d}_{t:.2f}s.jpg"
            dest = os.path.join(out_dir, name)
            im.save(dest, quality=88)
            written.append(dest)

    for p in written:
        print(p)


if __name__ == "__main__":
    main()
