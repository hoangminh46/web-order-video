"""Shared visual, layout, contrast, face-overlap, and timing audit directly on capcut/plan.json.

Works identically for every skill (built-in, handcrafted, or learned from CapCut) and after web editor edits.

    PYTHONUTF8=1 python audit.py [../capcut/plan.json] [--no-frames]
"""
import argparse
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from plancore import (  # noqa: E402
    SAFE_BOT,
    SAFE_RIGHT_X,
    SAFE_RIGHT_Y,
    SAFE_TOP,
    image_box,
    text_box,
)

sys.stdout.reconfigure(encoding="utf-8")


def _clean_text(item):
    txt = item.get("text") or "".join(str(r.get("text", "")) for r in item.get("runs", []))
    return " ".join(str(txt).split())


def _text_luma(item):
    color = item.get("color")
    if not color and item.get("runs"):
        color = item["runs"][0].get("color")
    h = str(color or "#FFFFFF").lstrip("#")
    if len(h) != 6:
        return 255.0
    try:
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
        return 0.299 * r + 0.587 * g + 0.114 * b
    except ValueError:
        return 255.0


def _is_cover(item):
    return float(item.get("at", 0.0)) <= 0.01 and float(item.get("dur", 0.0)) <= 0.12


def _is_backdrop_image(item, track_name, cw):
    if item.get("backdrop"):
        return True
    w = float(item.get("width") or 0.0)
    if w >= cw * 0.90:
        return True
    fpath = str(item.get("file") or "").replace("\\", "/").lower()
    tname = str(track_name or "").lower()
    return "/assets/glass/" in fpath or "red_line" in os.path.basename(fpath) or "vạch gạch" in tname or "shade" in tname


def _boxes_overlap(b1, b2, pad=0.0):
    return not (b1[2] + pad <= b2[0] or b2[2] + pad <= b1[0] or b1[3] + pad <= b2[1] or b2[3] + pad <= b1[1])


def _point_in_box(x, y, box):
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


def _visible_video_at(v_tracks, t):
    for tr in reversed(v_tracks):
        for it in tr.get("items", []):
            a = float(it.get("at", 0.0))
            d = float(it.get("dur", 0.0))
            if a <= t < a + d:
                src = float(it.get("from", 0.0)) + (t - a) * float(it.get("speed", 1.0))
                return it.get("file"), src
    return None, 0.0


def _fills_frame(it):
    """False for a picture that lets the one below show: scaled down, faded, or marked partial (draft_audit.py)."""
    return not it.get("partial") and float(it.get("scale") or 1.0) >= 0.98 and "opacity" not in (it.get("keyframes") or {})


def _transition(it, plan):
    """(name, seconds) of the transition at the end of a clip, or None."""
    spec = it.get("transition")
    if not spec:
        return None
    if isinstance(spec, dict) and spec.get("dur"):
        return spec.get("name"), float(spec["dur"])
    name = spec.get("name") if isinstance(spec, dict) else spec
    try:
        with open(plan["template"], encoding="utf-8") as f:
            return name, json.load(f)["trans"][name]["duration"] / 1e6
    except (KeyError, TypeError, OSError, ValueError):
        return name, 0.5


def _covered_by_hidden_video(hidden_v_tracks, t):
    for tr in hidden_v_tracks:
        for it in tr.get("items", []):
            a = float(it.get("at", 0.0))
            d = float(it.get("dur", 0.0))
            if a <= t < a + d:
                return True
    return False


def audit_plan(plan, check_frames=True, skip_cover=True, check_audio=True):
    """Run all generic visual, layout, contrast, face-overlap, and pacing checks on a plan.json dict.

    Returns a list of dicts: {"kind", "at", "detail", "warn"}.
    """
    cw, ch = plan.get("canvas", [1080, 1920])
    default_font = plan.get("font")
    tracks = plan.get("tracks", [])
    issues = []

    def add(kind, at, detail, warn=None):
        issues.append({"kind": kind, "at": round(float(at), 2), "detail": detail, "warn": warn or detail})

    shown = [tr for tr in tracks if not tr.get("hidden")]
    v_tracks = [tr for tr in shown if tr.get("type") == "video"]
    hidden_v_tracks = [tr for tr in tracks if tr.get("hidden") and tr.get("type") == "video"]
    i_tracks = [tr for tr in shown if tr.get("type") == "image"]
    t_tracks = [tr for tr in shown if tr.get("type") == "text"]
    a_tracks = [tr for tr in shown if tr.get("type") == "audio"]

    total = max(
        (float(it.get("at", 0.0)) + float(it.get("dur", 0.0)) for tr in tracks for it in tr.get("items", [])),
        default=0.0,
    )

    # 1. Video gaps (black frames), micro-gap frame flashes & same-track overlaps
    vspans = []
    track_sorted = []
    for tr in v_tracks:
        track_items = sorted(tr.get("items", []), key=lambda i: float(i.get("at", 0.0)))
        track_sorted.append((tr, track_items))
        for prev, cur in zip(track_items, track_items[1:]):
            p_end = float(prev.get("at", 0.0)) + float(prev.get("dur", 0.0))
            c_at = float(cur.get("at", 0.0))
            if c_at < p_end - 0.04:
                name = os.path.basename(str(cur.get("file", "")))
                add("video-overlap", c_at, f"Hai clip chồng nhau trên track '{tr.get('name', 'video')}' tại {c_at:.2f}s ({name})",
                    f"PICTURE OVERLAP at {c_at:.2f}s ({name}).")
        for it in track_items:
            a = float(it.get("at", 0.0))
            d = float(it.get("dur", 0.0))
            if d > 0:
                vspans.append((a, a + d))

    black_gaps = []
    if vspans:
        vspans.sort()
        cur_end = vspans[0][1]
        if vspans[0][0] > 0.015:
            black_gaps.append((0.0, vspans[0][0]))
            add("video-gap", 0.0, f"Khoảng đen đầu video: 0.00s → {vspans[0][0]:.2f}s",
                f"PICTURE GAP 0.00-{vspans[0][0]:.2f}s — cover with video/broll.")
        for s, e in vspans[1:]:
            if s - cur_end > 0.015:
                black_gaps.append((cur_end, s))
                add("video-gap", cur_end, f"Khoảng đen giữa clip: {cur_end:.2f}s → {s:.2f}s",
                    f"PICTURE GAP {cur_end:.2f}-{s:.2f}s — cover with video/broll.")
            cur_end = max(cur_end, e)
        if total > 0 and cur_end < total - 0.05:
            add("video-gap", cur_end, f"Hình kết thúc sớm tại {cur_end:.2f}s < {total:.2f}s",
                f"PICTURE ENDS at {cur_end:.2f}s < {total:.2f}s.")

    # Catch brief gaps on an overlay picture track (e.g. B-roll / Hình chính) that flash the underlying A-roll for 1+ frames.
    if len(track_sorted) > 1:
        for idx, (tr, track_items) in enumerate(track_sorted):
            if idx == 0:
                continue  # base track gaps without an overlay are already caught as black video-gap above
            tname = tr.get("name", "video")
            is_full_pic = any(k in tname.lower() for k in ("hình chính", "video chính"))
            above_items = [it for _, its in track_sorted[idx + 1:] for it in its]
            for prev, cur in zip(track_items, track_items[1:]):
                p_end = float(prev.get("at", 0.0)) + float(prev.get("dur", 0.0))
                c_at = float(cur.get("at", 0.0))
                gap = c_at - p_end
                if gap <= 0.01:
                    continue
                if not is_full_pic and gap > 0.35:
                    continue  # longer openings on a B-roll track are intentional A-roll speaker beats
                mid = (p_end + c_at) / 2.0
                if any(bs <= mid <= be for bs, be in black_gaps):
                    continue
                if any(float(it.get("at", 0.0)) <= mid <= float(it.get("at", 0.0)) + float(it.get("dur", 0.0)) for it in above_items):
                    continue
                add("video-flash", p_end, f"Nháy khung hình {gap:.2f}s trên track '{tname}' ({p_end:.2f}s → {c_at:.2f}s)",
                    f"FRAME FLASH ({gap:.2f}s gap on '{tname}' {p_end:.2f}-{c_at:.2f}s) — close gap between clips.")

    # Scale safe-zone bounds proportionally for non-1080x1920 canvases
    safe_top = ch * (SAFE_TOP / 1920.0)
    safe_bot = ch * (SAFE_BOT / 1920.0)
    safe_rx = cw * (SAFE_RIGHT_X / 1080.0)
    safe_ry = ch * (SAFE_RIGHT_Y / 1920.0)

    # 2. Collect boxes for texts and images, checking width, safe-zone, reading speed
    entries = []
    backdrop_images = []

    for tr in i_tracks:
        tname = tr.get("name", "")
        for it in tr.get("items", []):
            a = float(it.get("at", 0.0))
            d = float(it.get("dur", 0.0))
            if d <= 0:
                continue
            box = image_box(it)
            w = box[2] - box[0]
            is_bg = _is_backdrop_image(it, tname, cw)
            entry = {
                "kind": "image",
                "label": os.path.basename(str(it.get("file", "image"))),
                "a": a,
                "b": a + d,
                "box": box,
                "backdrop": is_bg,
                "cover": _is_cover(it),
                "item": it,
            }
            if is_bg:
                backdrop_images.append(entry)
            if w >= cw * 0.90:
                continue  # full-frame shade / vignette / wide glass card: keep as backdrop, skip collision
            entries.append(entry)

    text_entries = []
    for tr in t_tracks:
        for it in tr.get("items", []):
            a = float(it.get("at", 0.0))
            d = float(it.get("dur", 0.0))
            label = _clean_text(it)
            box = text_box(it, default_font)
            x0, y0, x1, y1 = box
            cov = _is_cover(it)

            if x0 < 10 or x1 > cw - 10:
                add("too-wide", a, f'Chữ "{label[:28]}" tràn mép ngang ({x0:.0f}..{x1:.0f}px)',
                    f"TOO WIDE ({x1 - x0:.0f}px at x={it.get('x', cw / 2):.0f}, {a:.2f}s): {label[:40]}")

            if y0 < safe_top or y1 > safe_bot:
                add("safe-zone", a, f'Chữ "{label[:24]}" vượt Safe-Zone dọc (y={y0:.0f}-{y1:.0f})',
                    f"SAFE_ZONE y={y0:.0f}-{y1:.0f} at {a:.2f}s: {label[:40]}")
            elif not (skip_cover and cov) and x1 > safe_rx and y1 > safe_ry:
                add("safe-zone", a, f'Chữ "{label[:24]}" đè cột nút phải HUD (x1={x1:.0f}, y1={y1:.0f})',
                    f"SAFE_ZONE RIGHT-UI at {a:.2f}s: {label[:40]}")

            if not (skip_cover and cov):
                if label and d > 0:
                    if d < 0.45:
                        add("too-short", a, f'Chữ "{label[:24]}" chỉ hiện {d:.2f}s (<0.45s)',
                            f"TOO_SHORT ({d:.2f}s at {a:.2f}s): {label[:40]}")
                    elif len(label) >= 10 and (len(label) / d) > 26:
                        add("fast-read", a, f'Chữ "{label[:24]}" đọc nhanh ({len(label) / d:.0f} ký tự/s)',
                            f"FAST_READ ({len(label) / d:.0f} ch/s at {a:.2f}s): {label[:40]}")

            entry = {
                "kind": "text",
                "label": label or "(empty)",
                "a": a,
                "b": a + d,
                "box": box,
                "backdrop": False,
                "cover": cov,
                "caption": str(tr.get("name") or "").lower().startswith("phụ đề") or bool(it.get("sub")),  # follows the speech, not the cuts
                "item": it,
            }
            entries.append(entry)
            text_entries.append(entry)

    # 3. Pairwise collisions: Text<->Text, Image<->Image, and Text<->non-backdrop Image
    for i, e1 in enumerate(entries):
        for e2 in entries[i + 1:]:
            if min(e1["b"], e2["b"]) - max(e1["a"], e2["a"]) <= 0.02:
                continue
            if e1["kind"] != e2["kind"] and (e1["backdrop"] or e2["backdrop"]):
                continue
            if _boxes_overlap(e1["box"], e2["box"], pad=0.0):
                t_hit = max(e1["a"], e2["a"])
                add("collision", t_hit, f"Hai lớp chồng lên nhau: '{e1['label'][:24]}' <-> '{e2['label'][:24]}'",
                    f"COLLISION at {t_hit:.2f}s: '{e1['label'][:32]}' <-> '{e2['label'][:32]}'")

    # 4. Contrast & speaker face-overlap checks on real video frames
    if check_frames and v_tracks and text_entries:
        try:
            from scan_zones import analyze_crop, grab_frame
        except ImportError:
            analyze_crop = grab_frame = None
        if analyze_crop is not None:
            to_check = []
            unique_frames = {}
            for e in text_entries:
                it = e["item"]
                if it.get("bg") or (skip_cover and e["cover"]) or e["b"] <= e["a"]:
                    continue
                sample_t = min(e["a"] + 0.35, (e["a"] + e["b"]) / 2.0)
                vp, vs = _visible_video_at(v_tracks, sample_t)
                if not vp or not os.path.exists(vp):
                    continue
                to_check.append((e, sample_t, vp, vs))
                unique_frames.setdefault((os.path.abspath(vp), round(float(vs) * 5) / 5.0), (vp, vs))

            if len(unique_frames) > 1:
                workers = min(8, max(2, os.cpu_count() or 4))
                with ThreadPoolExecutor(max_workers=workers) as pool:
                    list(pool.map(lambda args: grab_frame(*args), unique_frames.values()))

            for e, sample_t, vp, vs in to_check:
                it = e["item"]
                cx = (e["box"][0] + e["box"][2]) / 2.0
                cy = (e["box"][1] + e["box"][3]) / 2.0
                on_backdrop = any(
                    bg["a"] <= sample_t < bg["b"] and _point_in_box(cx, cy, bg["box"])
                    for bg in backdrop_images
                )
                st = analyze_crop(vp, vs, *e["box"])
                if not st:
                    continue
                if not on_backdrop:
                    tluma = _text_luma(it)
                    if tluma >= 170 and (st["luma"] > 180 or st["bright_pct"] > 0.55):
                        add("low-contrast", e["a"], f'Chữ sáng "{e["label"][:24]}" chìm trên nền sáng (luma={st["luma"]:.0f})',
                            f"LOW_CONTRAST LIGHT at {e['a']:.2f}s (luma={st['luma']:.0f}): '{e['label'][:36]}' — use dark text, bg box, or darker zone.")
                    elif tluma <= 85 and st["luma"] < 105:
                        add("low-contrast", e["a"], f'Chữ tối "{e["label"][:24]}" chìm trên nền tối (luma={st["luma"]:.0f})',
                            f"LOW_CONTRAST DARK at {e['a']:.2f}s (luma={st['luma']:.0f}): '{e['label'][:36]}' — use light text or bg box.")
                share = st.get("person_pct")
                if share is not None and share > 0.12 and not _covered_by_hidden_video(hidden_v_tracks, sample_t):
                    add("person-overlap", e["a"], f'Chữ "{e["label"][:24]}" đè lên người nói ({share * 100:.0f}%)',
                        f"PERSON_OVERLAP at {e['a']:.2f}s ({share * 100:.0f}%): '{e['label'][:36]}' — move to clean side or upper zone.")

    # 5. SFX stacking (< 0.10s apart on non-music, non-voice audio tracks)
    sfx_stamps = []
    for tr in a_tracks:
        if tr.get("music"):
            continue
        tname = str(tr.get("name") or "").lower()
        if tname.startswith(("giọng", "voice")):
            continue
        for it in tr.get("items", []):
            sfx_stamps.append(float(it.get("at", 0.0)))
    sfx_stamps.sort()
    for p, q in zip(sfx_stamps, sfx_stamps[1:]):
        if q - p < 0.10:
            add("sfx-stack", q, f"Hai SFX chồng sát nhau tại {q:.2f}s",
                f"SFX STACK at {q:.2f}s — two sounds overlap; drop one.")

    # 6. Transitions nobody sees, and text that hangs over a visible one
    for idx, (_, track_items) in enumerate(track_sorted):
        above = [it for _, its in track_sorted[idx + 1:] for it in its if _fills_frame(it)]
        for it in track_items:
            trans = _transition(it, plan)
            if not trans:
                continue
            name, dur = trans
            cut = float(it.get("at", 0.0)) + float(it.get("dur", 0.0))
            covered = [any(float(o.get("at", 0.0)) <= t < float(o.get("at", 0.0)) + float(o.get("dur", 0.0)) for o in above)
                       for t in (cut - 0.04, cut + 0.04)]
            if all(covered):
                add("hidden-transition", cut, f"Chuyển cảnh '{name}' tại {cut:.2f}s bị clip ở lớp trên che kín: bỏ chuyển cảnh này (tiếng đi kèm chỉ giữ khi lớp trên cũng chuyển cảnh lúc đó), hoặc dời clip che",
                    f"HIDDEN TRANSITION '{name}' at {cut:.2f}s — a clip on an upper track covers it; drop it (keep its sound only if the upper track also cuts with a transition there), or move that clip.")
                continue
            if not any(a <= cut + 0.04 < b for a, b in vspans):
                continue  # end of the video
            # Text held well past the cut on both sides spans two shots on purpose; a short leftover is a mistake.
            hanging = [e["label"] for e in text_entries if not e["cover"] and not e["caption"]
                       and dur / 2 + 0.03 < min(cut - e["a"], e["b"] - cut) < 0.59]
            if hanging:
                names = ", ".join(f'"{h[:24]}"' for h in hanging[:3])
                add("text-over-cut", cut, f"Chữ {names} lấn qua chuyển cảnh '{name}' tại {cut:.2f}s một đoạn ngắn: cho chữ vào/ra ngay tại {cut:.2f}s",
                    f"TEXT OVER CUT at {cut:.2f}s ('{name}'): {names} hangs briefly on the other shot — start or end it at the cut.")

    # 7. Another person's voice at the edge of a speech piece
    if check_audio:
        voice = [it for tr in a_tracks if not tr.get("music") and str(tr.get("name") or "").lower().startswith(("giọng", "voice"))
                 for it in tr.get("items", [])]
        issues += voice_edge_issues(voice)

    return issues


def _decode(path, sr):
    """Whole file as 16 kHz mono floats; None when ffmpeg is missing or cannot read it."""
    import subprocess

    import numpy as np
    try:
        res = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                             capture_output=True)
    except FileNotFoundError:
        return None
    return np.frombuffer(res.stdout, np.float32) if res.returncode == 0 and res.stdout else None


def voice_edge_issues(pieces):
    """Speech pieces ({file, at, dur, from, speed}) that start or end on someone else's voice, such as the camera
    operator's "quay" left before the line. The speaker's usual pitch comes from all pieces cut from the same file."""
    import numpy as np
    from voice_edge import foreign_edges, voice_range

    sr, out, by_file = 16000, [], {}
    for p in pieces:
        if p.get("file") and os.path.isfile(p["file"]) and float(p.get("volume", 1.0)) > 0.01 and float(p.get("dur", 0)) > 0.3:
            by_file.setdefault(p["file"], []).append(p)
    for path, ps in by_file.items():
        x = _decode(path, sr)
        if x is None:
            continue
        spans = []
        for p in ps:
            speed = float(p.get("speed", 1.0)) or 1.0
            a = float(p.get("from", 0.0))
            spans.append((p, speed, a, a + float(p["dur"]) * speed))
        usual = voice_range(np.concatenate([x[int(a * sr):int(b * sr)] for _, _, a, b in spans]), sr)
        for p, speed, a, b in spans:
            start, end = foreign_edges(x, sr, a, b, usual=usual)
            at = float(p.get("at", 0.0))
            to_tl = lambda t: at + (t - a) / speed  # noqa: E731
            if start is not None:
                out.append({"kind": "foreign-voice", "at": round(at, 2),
                            "detail": f"Giọng người khác (ví dụ người quay hô \"quay\") ở đầu đoạn thoại {at:.2f}s: cắt bỏ {at:.2f}–{to_tl(start) - 0.05:.2f}s",
                            "warn": f"FOREIGN VOICE at {at:.2f}-{to_tl(start) - 0.05:.2f}s — another person before the line; trim the piece start."})
            if end is not None:
                tail = at + float(p["dur"])
                out.append({"kind": "foreign-voice", "at": round(to_tl(end), 2),
                            "detail": f"Giọng người khác ở cuối đoạn thoại: cắt bỏ {to_tl(end) + 0.05:.2f}–{tail:.2f}s",
                            "warn": f"FOREIGN VOICE at {to_tl(end) + 0.05:.2f}-{tail:.2f}s — another person after the line; trim the piece end."})
    return out


def main():
    ap = argparse.ArgumentParser(description="Audit capcut/plan.json for Safe-Zone, collisions, contrast, face overlap, and gaps.")
    ap.add_argument("plan", nargs="?", default="../capcut/plan.json")
    ap.add_argument("--no-frames", action="store_true", help="Skip frame decoding (contrast and face-overlap checks)")
    ap.add_argument("--include-cover", action="store_true", help="Do not skip 3-frame cover cards at t=0")
    ap.add_argument("--json", help="Also write the issues to this file")
    args = ap.parse_args()

    plan = json.load(open(args.plan, encoding="utf-8"))
    issues = audit_plan(plan, check_frames=not args.no_frames, skip_cover=not args.include_cover)
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(issues, f, ensure_ascii=False)
    if not issues:
        print("AUDIT OK (0 warnings)")
        return
    print(f"AUDIT: {len(issues)} warning(s)")
    for iss in issues:
        print(f"  [WARN] {iss['warn']}")


if __name__ == "__main__":
    main()
