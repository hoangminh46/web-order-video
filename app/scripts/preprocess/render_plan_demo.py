"""Preview demo renderer from capcut/plan.json (max long side <= 1280px, H.264 CRF 28).

    PYTHONUTF8=1 python render_plan_demo.py <capcut/plan.json> <output/demo.mp4>
"""
import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
import unicodedata

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from audio_master import MASTER_LUFS, MASTER_TP, loudness, master_file, mix_plan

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


def load_template_meta(plan):
    """Load grade values and transition durations from plan['template'] (tpl.json) when present."""
    tpl_path = plan.get("template")
    if not tpl_path or not os.path.exists(tpl_path):
        return {}, {}
    try:
        tpl = json.load(open(tpl_path, encoding="utf-8"))
    except Exception:
        return {}, {}
    grade = {
        k: float(eff["value"])
        for k, eff in (tpl.get("grade") or {}).items()
        if isinstance(eff, dict) and isinstance(eff.get("value"), (int, float))
    }
    trans = {
        name: round(float(tr.get("duration", 450000)) / 1_000_000.0, 3)
        for name, tr in (tpl.get("trans") or {}).items()
        if isinstance(tr, dict)
    }
    return grade, trans


def resolve_grade(chosen, plan, tpl_grade):
    spec = chosen.get("grade") if "grade" in chosen else plan.get("grade")
    if not spec:
        return None
    if spec is True:
        return dict(tpl_grade) if tpl_grade else None
    if isinstance(spec, dict):
        merged = dict(tpl_grade)
        for k, v in spec.items():
            if isinstance(v, (int, float)):
                merged[k] = float(v)
        return merged or None
    return None


def grade_filters(grade):
    if not grade:
        return []
    filters = []
    b_val = max(-0.4, min(0.4, float(grade.get("brightness") or 0.0) * 0.35))
    c_val = max(0.2, min(2.5, 1.0 + float(grade.get("contrast") or 0.0)))
    s_val = max(0.0, min(3.0, 1.0 + float(grade.get("saturation") or 0.0)))
    if abs(b_val) > 1e-3 or abs(c_val - 1.0) > 1e-3 or abs(s_val - 1.0) > 1e-3:
        filters.append(f"eq=brightness={b_val:.3f}:contrast={c_val:.3f}:saturation={s_val:.3f}")
    temp = float(grade.get("temperature") or 0.0)
    if abs(temp) > 1e-3:
        t_shift = max(-0.35, min(0.35, temp * 0.22))
        filters.append(f"colorbalance=rs={t_shift:.3f}:gs={t_shift * 0.2:.3f}:bs={-t_shift:.3f}")
    sharp = float(grade.get("sharpen") or 0.0)
    if sharp > 1e-3:
        amt = max(0.05, min(1.5, sharp * 3.2))
        filters.append(f"unsharp=5:5:{amt:.3f}:5:5:0.0")
    return filters


def _render_affine_segment(chosen, src, chunk_dur, seg_off, spd, out_w, out_h, cw, ch, grade_vf, out_ts):
    """Render a keyframed zoom/pan video chunk with floating-point subpixel sampling (no integer crop jitter)."""
    kf = chosen.get("keyframes") or {}
    kf_sc = kf.get("scale")
    kf_x = kf.get("x")
    kf_y = kf.get("y")

    chain = []
    if abs(spd - 1.0) > 1e-3:
        chain.append(f"setpts=PTS/{spd}")
    chain.extend([
        f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase",
        f"crop={out_w}:{out_h}",
        "setsar=1",
    ])
    chain.extend(grade_vf)
    chain.extend([f"fps={FPS}", "format=rgb24"])

    dec = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-ss", f"{src:.4f}", "-t", f"{chunk_dur * spd:.4f}",
         "-i", chosen["file"], "-an", "-vf", ",".join(chain), "-t", f"{chunk_dur:.4f}",
         "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        stdout=subprocess.PIPE,
    )
    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
         "-s", f"{out_w}x{out_h}", "-r", str(FPS), "-i", "-",
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-pix_fmt", "yuv420p", "-f", "mpegts", out_ts],
        stdin=subprocess.PIPE,
    )

    frame_bytes = out_w * out_h * 3
    base_sc = float(chosen.get("scale") or 1.0)
    base_x = float(chosen.get("x") if "x" in chosen else cw / 2.0)
    base_y = float(chosen.get("y") if "y" in chosen else ch / 2.0)
    sx, sy = out_w / float(cw), out_h / float(ch)
    cx, cy = out_w / 2.0, out_h / 2.0
    fidx = 0
    while True:
        raw = dec.stdout.read(frame_bytes)
        if len(raw) < frame_bytes:
            break
        lt = seg_off + fidx / FPS
        sc = max(0.05, float(interp(kf_sc, lt, base_sc)) if kf_sc else base_sc)
        tx = (float(interp(kf_x, lt, base_x)) - cw / 2.0) * sx if kf_x else (base_x - cw / 2.0) * sx
        ty = (float(interp(kf_y, lt, base_y)) - ch / 2.0) * sy if kf_y else (base_y - ch / 2.0) * sy
        inv = 1.0 / sc
        coeffs = (inv, 0.0, cx - (cx + tx) * inv, 0.0, inv, cy - (cy + ty) * inv)
        im = Image.frombytes("RGB", (out_w, out_h), raw).transform(
            (out_w, out_h), Image.Transform.AFFINE, coeffs, resample=Image.Resampling.BILINEAR,
        )
        enc.stdin.write(im.tobytes())
        fidx += 1

    dec.stdout.close()
    enc.stdin.close()
    if dec.wait() != 0 or enc.wait() != 0:
        raise subprocess.CalledProcessError(1, "ffmpeg affine segment render")


def build_base_video(plan, out_w, out_h, total, tmp_dir, tpl_grade):
    """Build contiguous base video layer from video tracks (upper video track wins)."""
    v_tracks = [t for t in plan.get("tracks", []) if t.get("type") == "video"]
    cuts = {0.0, round(total, 4)}
    for tr in v_tracks:
        for it in tr.get("items", []):
            cuts.add(round(max(0.0, it["at"]), 4))
            cuts.add(round(min(total, it["at"] + it["dur"]), 4))
    pts = sorted(t for t in cuts if 0.0 <= t <= total + 1e-4)

    cw, ch = plan["canvas"]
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
        seg_off = a - float(chosen["at"])
        src = float(chosen.get("from") or 0.0) + seg_off * spd
        kf = chosen.get("keyframes") or {}
        grade_vf = grade_filters(resolve_grade(chosen, plan, tpl_grade))

        if kf.get("scale") or kf.get("x") or kf.get("y"):
            _render_affine_segment(chosen, src, b - a, seg_off, spd, out_w, out_h, cw, ch, grade_vf, out)
            continue

        chain = []
        if abs(spd - 1.0) > 1e-3:
            chain.append(f"setpts=PTS/{spd}")
        sc = max(1.0, float(chosen.get("scale") or 1.0))
        sw, sh = max(out_w, int(round(out_w * sc))), max(out_h, int(round(out_h * sc)))
        chain.append(f"scale={sw}:{sh}:force_original_aspect_ratio=increase")
        chain.append(f"crop={out_w}:{out_h}")
        chain.extend(grade_vf)
        chain.extend([f"fps={FPS}", "format=yuv420p"])
        vf = ",".join(chain)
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


# CapCut sizes text so the font's ascent+descent equals this share of the plan size (measured with scripts/calib_text.py).
CAPCUT_LINE = 0.922
_em_per_line = {}


def capcut_font(path, size_px):
    """PIL font at the em size CapCut renders for `size_px`, so every font matches regardless of its metrics."""
    if path not in _em_per_line:
        a, d = ImageFont.truetype(path, 1000).getmetrics()
        _em_per_line[path] = 1000.0 / (a + d)
    em = max(8.0, size_px * CAPCUT_LINE * _em_per_line[path])
    return ImageFont.truetype(path, em), em


def _measure_part(font_obj, text_part, tracking_px):
    if not text_part:
        return 0.0
    if abs(tracking_px) < 0.05:
        return font_obj.getlength(text_part)
    nfc = unicodedata.normalize("NFC", text_part)
    return sum(font_obj.getlength(ch) + tracking_px for ch in nfc) - tracking_px


def _draw_part(draw_ctx, x, y, text_part, font_obj, fill, sw, scol, tracking_px):
    if not text_part:
        return
    kwargs = {"font": font_obj, "fill": fill, "anchor": "lm"}
    if sw and scol:
        kwargs["stroke_width"] = sw
        kwargs["stroke_fill"] = scol
    if abs(tracking_px) < 0.05:
        draw_ctx.text((x, y), text_part, **kwargs)
        return
    cx = x
    for ch in unicodedata.normalize("NFC", text_part):
        draw_ctx.text((cx, y), ch, **kwargs)
        cx += font_obj.getlength(ch) + tracking_px


def _resolve_shadow(shadow_spec):
    if shadow_spec is False or shadow_spec is None or shadow_spec == 0:
        return None
    if isinstance(shadow_spec, (int, float)):
        return max(0.0, min(1.0, float(shadow_spec))), "#000000"
    if isinstance(shadow_spec, dict):
        return max(0.0, min(1.0, float(shadow_spec.get("alpha", 0.45)))), shadow_spec.get("color", "#000000")
    return None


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
                base_sc = float(it.get("scale") or 1.0)
                w_px = (it.get("width") or im.width) * base_sc * scale
                nw = max(1, int(round(w_px)))
                nh = max(1, int(round(im.height * nw / max(1, im.width))))
                im = im.resize((nw, nh), Image.LANCZOS)
                cx = float(it.get("x", cw / 2)) * scale
                cy = float(it.get("y", ch / 2)) * scale
                items.append({
                    "a": it["at"],
                    "b": it["at"] + it["dur"],
                    "dur": it["dur"],
                    "im": im,
                    "cx": cx,
                    "cy": cy,
                    "base_sc": base_sc,
                    "raw_x": float(it.get("x", cw / 2)),
                    "raw_y": float(it.get("y", ch / 2)),
                    "scale": scale,
                    "opacity": float(it.get("opacity", 1.0)),
                    "kf": it.get("keyframes", {}),
                    "in": it.get("in"),
                    "out": it.get("out"),
                    "loop": it.get("loop"),
                })

        elif tr.get("type") == "text":
            for it in tr.get("items", []):
                font_path = it.get("font") or default_font
                if not font_path or not os.path.exists(font_path):
                    continue
                runs = it.get("runs") or [{"text": it.get("text", ""), "color": it.get("color", "#FFFFFF")}]
                tracking_ratio = float(it.get("tracking") or 0.0)
                run_size = lambda r: (r.get("size") or it.get("size") or 80) * scale  # noqa: E731

                def run_font(r):
                    rf = r.get("font") or font_path
                    return capcut_font(rf if os.path.exists(rf) else font_path, run_size(r))

                full_text = "".join(r.get("text", "") for r in runs)
                lines_txt = full_text.split("\n")
                size_px = max(run_size(r) for r in runs)
                # CapCut (measured): line pitch = CAPCUT_LINE * size, stroke = width * size, bg padding 0.35 * size.
                line_h = size_px * CAPCUT_LINE
                italic = bool(it.get("italic") or any(r.get("italic") for r in runs))

                stroke = it.get("stroke")
                raw_sw = float(stroke.get("width") or 0.07) if stroke else 0.0
                sw = max(1, int(round(raw_sw * size_px if raw_sw <= 1.0 else raw_sw * scale))) if stroke else 0
                scol = hex_rgba(stroke.get("color")) if stroke else None
                shadow = _resolve_shadow(it.get("shadow"))

                bg = it.get("bg")
                bg_pad = size_px * 0.35 if bg else 0.0
                slant = math.tan(math.radians(10)) * len(lines_txt) * line_h if italic else 0.0
                pad_x = int(math.ceil(max(size_px * 0.32, bg_pad + slant / 2))) + sw + (8 if shadow else 0)
                pad_y = int(math.ceil(max(size_px * 0.16, bg_pad))) + sw + (8 if shadow else 0)

                line_widths = [0.0] * len(lines_txt)
                li = 0
                for r in runs:
                    rf, rs = run_font(r)
                    tr_px = tracking_ratio * rs
                    for idx_p, part in enumerate(r.get("text", "").split("\n")):
                        if idx_p > 0:
                            li += 1
                        if li < len(line_widths) and part:
                            line_widths[li] += _measure_part(rf, part, tr_px)
                max_w = max(line_widths, default=20)
                pw = max(16, int(math.ceil(max_w)) + pad_x * 2)
                ph = max(16, int(math.ceil(len(lines_txt) * line_h)) + pad_y * 2)

                patch = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
                if bg:
                    bg_obj = bg if isinstance(bg, dict) else {}
                    bg_alpha = max(0, min(255, int(round(float(bg_obj.get("alpha", 0.4)) * 255))))
                    bg_col = hex_rgba(bg_obj.get("color", "#000000"), bg_alpha)
                    half_w = (max_w + slant) / 2 + size_px * 0.30  # CapCut pads the sides less than top/bottom
                    box = (pw / 2 - half_w, pad_y - bg_pad, pw / 2 + half_w, pad_y + len(lines_txt) * line_h + bg_pad)
                    rad = max(1, int(round(float(bg_obj.get("radius", 0.15)) * (box[3] - box[1]) * 0.4)))
                    ImageDraw.Draw(patch).rounded_rectangle(tuple(int(round(v)) for v in box), radius=rad, fill=bg_col)

                text_layer = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
                d = ImageDraw.Draw(text_layer)
                cur_line = 0
                align = it.get("align", "center")
                x_cursor = pad_x if align == "left" else (pw - pad_x - line_widths[0] if align == "right" else (pw - line_widths[0]) / 2)
                for r in runs:
                    rf, rs = run_font(r)
                    tr_px = tracking_ratio * rs
                    col = hex_rgba(r.get("color") or it.get("color") or "#FFFFFF")
                    parts = r.get("text", "").split("\n")
                    for p_idx, part in enumerate(parts):
                        if p_idx > 0:
                            cur_line += 1
                            ln_w = line_widths[cur_line] if cur_line < len(line_widths) else 0
                            x_cursor = pad_x if align == "left" else (pw - pad_x - ln_w if align == "right" else (pw - ln_w) / 2)
                        y_pos = pad_y + cur_line * line_h + line_h * 0.5
                        if part:
                            _draw_part(d, x_cursor, y_pos, part, rf, col, sw, scol, tr_px)
                            x_cursor += _measure_part(rf, part, tr_px)

                if it.get("italic") or any(r.get("italic") for r in runs):
                    # CapCut italic = 10 degree slant around the text block's vertical centre.
                    k = math.tan(math.radians(10))
                    text_layer = text_layer.transform(
                        text_layer.size, Image.Transform.AFFINE, (1, k, -k * ph / 2.0, 0, 1, 0), resample=Image.Resampling.BICUBIC
                    )

                if shadow:
                    sh_alpha, sh_hex = shadow
                    alpha_mask = text_layer.getchannel("A").point(lambda v: int(v * sh_alpha))
                    sh_rgb = hex_rgba(sh_hex)[:3]
                    sh_img = Image.new("RGBA", (pw, ph), (*sh_rgb, 0))
                    sh_img.putalpha(alpha_mask)
                    blur_r = max(1.2, size_px * 0.03)
                    sh_img = sh_img.filter(ImageFilter.GaussianBlur(radius=blur_r))
                    dx_sh = max(2, int(round(3 * scale)))
                    dy_sh = max(2, int(round(4 * scale)))
                    patch.alpha_composite(sh_img, (dx_sh, dy_sh))

                patch.alpha_composite(text_layer)
                cx = float(it.get("x", cw / 2)) * scale
                cy = float(it.get("y", ch / 2)) * scale
                items.append({
                    "a": it["at"],
                    "b": it["at"] + it["dur"],
                    "dur": it["dur"],
                    "im": patch,
                    "cx": cx,
                    "cy": cy,
                    "base_sc": 1.0,
                    "raw_x": float(it.get("x", cw / 2)),
                    "raw_y": float(it.get("y", ch / 2)),
                    "scale": scale,
                    "opacity": float(it.get("opacity", 1.0)),
                    "kf": it.get("keyframes", {}),
                    "in": it.get("in"),
                    "out": it.get("out"),
                    "loop": it.get("loop"),
                })
    return items


def collect_transitions(plan, tpl_trans):
    """Collect video transition cut points [(cut_t, dur, kind), ...]."""
    out = []
    for tr in plan.get("tracks", []):
        if tr.get("type") != "video":
            continue
        for it in tr.get("items", []):
            spec = it.get("transition")
            if not spec:
                continue
            name = spec if isinstance(spec, str) else spec.get("name", "")
            dur = float(spec.get("dur")) if isinstance(spec, dict) and spec.get("dur") else tpl_trans.get(name, 0.45)
            cut_t = float(it["at"]) + float(it["dur"])
            low = name.lower()
            kind = "flash" if any(k in low for k in ("chói", "lòa", "flash", "glare", "sáng")) else "fade"
            out.append((cut_t, max(0.1, dur), kind))
    return out


def _ease_out_cubic(p):
    return 1.0 - (1.0 - max(0.0, min(1.0, p))) ** 3


def _ease_out_back(p):
    p = max(0.0, min(1.0, p))
    c1 = 1.70158
    c3 = c1 + 1.0
    return 1.0 + c3 * ((p - 1.0) ** 3) + c1 * ((p - 1.0) ** 2)


def eval_overlay_anim(ov, lt, scale):
    """Approximate CapCut in/out/loop animations: returns (scale_mul, dx_px, dy_px, alpha_mul)."""
    sc = 1.0
    dx = 0.0
    dy = 0.0
    alpha = 1.0
    dur = max(0.05, ov["dur"])

    in_name = (ov.get("in") or "").lower()
    if in_name:
        in_dur = min(0.45, dur * 0.45)
        if lt < in_dur:
            p = lt / max(1e-4, in_dur)
            e = _ease_out_cubic(p)
            alpha *= min(1.0, p / 0.55)
            if any(k in in_name for k in ("burbujeante", "bật", "nhảy ra")):
                sc *= max(0.25, 0.35 + 0.65 * _ease_out_back(p))
            elif any(k in in_name for k in ("thu phóng nhỏ", "thu nhỏ", "mini zoom")):
                sc *= 1.32 - 0.32 * e
            elif "glitch" in in_name:
                dx += (9.0 if int(lt * 30) % 2 else -9.0) * scale * (1.0 - p)
                alpha = 1.0 if int(lt * 30) % 3 else 0.55
            elif "showing right" in in_name:
                dx += -60.0 * scale * (1.0 - e)
                alpha *= e
            elif "showing up" in in_name:
                dy += 45.0 * scale * (1.0 - e)
            elif any(k in in_name for k in ("phóng to",)):
                sc *= 0.72 + 0.28 * e
            elif any(k in in_name for k in ("rebote a la izquierda", "sang phải", "vào phải", "bên phải", "vuốt")):
                dx += -110.0 * scale * (1.0 - _ease_out_back(p))
            elif any(k in in_name for k in ("hacia abajo", "tiếp xúc xuống", "rơi")):
                dy += -70.0 * scale * (1.0 - e)
            elif any(k in in_name for k in ("lên trên", "trượt lên", "hacia arriba", "cartel", "hiện ra")):
                dy += 70.0 * scale * (1.0 - e)
            elif "jogar" in in_name:
                sc *= 1.35 - 0.35 * e
                dy += -30.0 * scale * (1.0 - e)
            elif any(k in in_name for k in ("fade", "mờ", "rõ dần")):
                alpha *= e
            else:
                sc *= 0.88 + 0.12 * e

    out_name = (ov.get("out") or "").lower()
    if out_name:
        out_dur = min(0.30, dur * 0.30)
        rem = dur - lt
        if rem < out_dur:
            p = max(0.0, rem / max(1e-4, out_dur))
            alpha *= p
            if "thu" in out_name or "nhỏ" in out_name:
                sc *= 0.75 + 0.25 * p

    loop_name = (ov.get("loop") or "").lower()
    if loop_name:
        if "lắc" in loop_name:
            dx += 5.0 * scale * math.sin(2 * math.pi * lt * 2.2)
        elif "enlarge" in loop_name:
            sc *= 1.0 + 0.045 * (0.5 - 0.5 * math.cos(2 * math.pi * lt / 1.43))
        elif "nhảy" in loop_name or "nhịp" in loop_name:
            sc *= 1.0 + 0.03 * math.sin(2 * math.pi * lt * 2.0)

    return sc, dx, dy, alpha


def apply_transition_flash(canvas, transitions, t):
    for cut_t, tdur, kind in transitions:
        half = tdur * 0.5
        if abs(t - cut_t) <= half:
            u = 1.0 - abs(t - cut_t) / max(1e-4, half)
            if kind == "flash":
                alpha = int(round((u ** 1.6) * 225))
                if alpha > 2:
                    flash = Image.new("RGBA", canvas.size, (255, 255, 255, alpha))
                    canvas.alpha_composite(flash)
            else:
                alpha = int(round((u ** 1.4) * 90))
                if alpha > 2:
                    veil = Image.new("RGBA", canvas.size, (0, 0, 0, alpha))
                    canvas.alpha_composite(veil)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("plan_json")
    ap.add_argument("out_mp4")
    args = ap.parse_args()

    plan = json.load(open(args.plan_json, encoding="utf-8"))
    tpl_grade, tpl_trans = load_template_meta(plan)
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
        base_vid = build_base_video(plan, out_w, out_h, total, tmp_dir, tpl_grade)
        mix_wav = mix_plan(plan, total, os.path.join(tmp_dir, "mix.wav"))
        # The un-mastered mix is what CapCut exports (it has no master bus), so report it as well as the demo master.
        raw_i, _, raw_pk = loudness(mix_wav)
        mix_wav = master_file(mix_wav, os.path.join(tmp_dir, "master.wav"))
        out_i, _, out_pk = loudness(mix_wav)
        fmt = lambda v: "?" if v is None else f"{v:.1f}"
        print(f"Âm thanh: bản CapCut ~{fmt(raw_i)} LUFS (peak {fmt(raw_pk)} dBFS) | demo {fmt(out_i)} LUFS (peak {fmt(out_pk)} dBFS), "
              f"chuẩn {MASTER_LUFS:.0f} LUFS / {MASTER_TP:.0f} dBTP")
        if raw_i is not None and abs(raw_i - MASTER_LUFS) > 1.5:
            print(f"  [WARN] Bản CapCut lệch chuẩn {raw_i - MASTER_LUFS:+.1f} LU: plan chưa qua audio_master hoặc volume bị sửa tay.")
        if raw_pk is not None and raw_pk > -0.1:
            print("  [WARN] Bản CapCut chạm 0 dBFS (sẽ vỡ tiếng khi xuất từ CapCut): giảm SFX/nhạc ở chỗ đỉnh.")
        overlays = prepare_overlays(plan, out_w, out_h)
        transitions = collect_transitions(plan, tpl_trans)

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
            active = [ov for ov in overlays if ov["a"] <= t < ov["b"]]
            has_trans = any(abs(t - cut_t) <= tdur * 0.5 for cut_t, tdur, _ in transitions)
            if active or has_trans:
                canvas = Image.frombytes("RGB", (out_w, out_h), raw).convert("RGBA")
                if has_trans:
                    apply_transition_flash(canvas, transitions, t)
                for ov in active:
                    lt = t - ov["a"]
                    kf = ov["kf"]
                    im = ov["im"]
                    anim_sc, anim_dx, anim_dy, anim_alpha = eval_overlay_anim(ov, lt, scale)
                    cx = (interp(kf.get("x"), lt, ov["raw_x"]) * ov["scale"] if kf.get("x") else ov["cx"]) + anim_dx
                    cy = (interp(kf.get("y"), lt, ov["raw_y"]) * ov["scale"] if kf.get("y") else ov["cy"]) + anim_dy
                    kf_sc = (float(interp(kf.get("scale"), lt, ov["base_sc"])) / max(1e-6, ov["base_sc"])) if kf.get("scale") else 1.0
                    rel_sc = max(0.05, kf_sc * anim_sc)
                    if abs(rel_sc - 1.0) > 0.015:
                        im = im.resize((max(1, int(round(im.width * rel_sc))), max(1, int(round(im.height * rel_sc)))), Image.BILINEAR)
                    op = (float(interp(kf.get("opacity"), lt, ov["opacity"])) if kf.get("opacity") else ov["opacity"]) * anim_alpha
                    if op < 0.99:
                        im = im.copy()
                        alpha_ch = im.getchannel("A").point(lambda v: int(v * max(0.0, min(1.0, op))))
                        im.putalpha(alpha_ch)
                    paste_rgba(canvas, im, int(round(cx - im.width / 2)), int(round(cy - im.height / 2)))
                enc.stdin.write(canvas.convert("RGB").tobytes())
            else:
                enc.stdin.write(raw)
            fidx += 1

        dec.stdout.close()
        enc.stdin.close()
        if dec.wait() != 0 or enc.wait() != 0:
            raise SystemExit("ffmpeg failed while rendering plan demo.")

    times = qa_times(plan, total)
    sheets = qa_sheets(args.out_mp4, times)
    print(f"Plan demo rendered: {os.path.abspath(args.out_mp4)}")
    print(f"Ảnh kiểm tra thành phẩm ({len(times)} khung, TEXT = lúc chữ vào, CUT = nhịp cắt): "
          + ", ".join(os.path.abspath(s) for s in sheets))


def qa_times(plan, total, gap=0.6, text_gap=0.25):
    """Seconds worth checking in the render: just after each text/image entry (TEXT) and each video cut (CUT)."""
    marks = []
    for tr in plan.get("tracks", []):
        kind = {"text": "TEXT", "image": "TEXT", "video": "CUT"}.get(tr.get("type"))
        for it in tr.get("items", []) if kind else []:
            # Text animates in, so look once it has settled; a cut is checked right after it lands.
            off = min(0.45, it["dur"] / 2) if kind == "TEXT" else min(0.15, it["dur"] / 2)
            marks.append((min(max(0.05, it["at"] + off), max(0.05, total - 0.05)), kind))
    out = []
    for t, kind in sorted(marks):
        if out:
            dt = t - out[-1][0]
            # Staggered pills/lines enter 0.25-0.6s apart; keep each step so the full group state is visible.
            min_gap = text_gap if (kind == "TEXT" and out[-1][1] == "TEXT") else gap
            if dt < min_gap:
                if kind == "TEXT" and out[-1][1] == "CUT":
                    out[-1] = (t, kind)  # text over a face is the main thing to catch, so it wins a near-tie
                continue
        out.append((t, kind))
    return out


def qa_sheets(mp4, times, per=8, cols=4, fw=360, fh=640):
    """Contact sheets of the rendered demo (4x2 frames) saved as demo_qa_N.jpg in the cwd."""
    for old in os.listdir("."):
        if old.startswith("demo_qa_") and old.endswith(".jpg"):
            os.remove(old)
    paths = []
    with tempfile.TemporaryDirectory() as sdir:
        for n in range(0, len(times), per):
            part = times[n:n + per]
            sheet = Image.new("RGB", (cols * fw, ((len(part) + cols - 1) // cols) * fh))
            draw = ImageDraw.Draw(sheet)
            for k, (ts, kind) in enumerate(part):
                tmp_jpg = os.path.join(sdir, f"{n + k}.jpg")
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{ts:.2f}", "-i", mp4, "-frames:v", "1", "-vf",
                                f"scale={fw}:{fh}:force_original_aspect_ratio=decrease,pad={fw}:{fh}:(ow-iw)/2:(oh-ih)/2", tmp_jpg], check=True)
                x, y = (k % cols) * fw, (k // cols) * fh
                sheet.paste(Image.open(tmp_jpg), (x, y))
                draw.rectangle((x, y, x + 108, y + 20), fill="black")
                draw.text((x + 4, y + 4), f"{ts:.2f}s {kind}", fill="yellow")
            paths.append(f"demo_qa_{n // per}.jpg")
            sheet.save(paths[-1], quality=90)
    return paths


if __name__ == "__main__":
    main()
