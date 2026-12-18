"""Measure an edit's style the same way for a CapCut draft and for a plan.json, so a learned style can be checked.

Learning:  build_profile([(project_dir, draft), ...]) -> profile of rules (each marked fixed or free across the samples).
Checking:  python style_profile.py check --profile <skill>/references/style_profile.json --plan ../capcut/plan.json [--work .]
"""
import argparse
import json
import os
import re
import statistics
import sys
from collections import Counter

sys.stdout.reconfigure(encoding="utf-8")

PX_PER_SIZE = 6.8


# --- CapCut draft helpers (shared with learn-capcut.py) ----------------------------------------------------------
def index_materials(d):
    return {
        x["id"]: (k, x)
        for k, v in d.get("materials", {}).items()
        if isinstance(v, list)
        for x in v
        if isinstance(x, dict) and "id" in x
    }


def walk_segments(d, depth=0, offset_us=0, visited=None, include_hidden=False):
    if visited is None:
        visited = set()
    did = d.get("id")
    if did and did in visited:
        return
    if did:
        visited = visited | {did}
    drafts_by_id = {
        m["id"]: m["draft"]
        for m in d.get("materials", {}).get("drafts", [])
        if isinstance(m, dict) and "id" in m and isinstance(m.get("draft"), dict)
    }
    for t in d.get("tracks", []):
        for s in t.get("segments", []):
            if not include_hidden and s.get("visible", True) is False:
                continue
            tr = s.get("target_timerange") or {}
            abs_start_us = offset_us + tr.get("start", 0)
            yield d, t, s, depth, abs_start_us
            mid = s.get("material_id")
            if mid in drafts_by_id:
                sub_src_start = (s.get("source_timerange") or {}).get("start", 0)
                yield from walk_segments(
                    drafts_by_id[mid],
                    depth + 1,
                    abs_start_us - sub_src_start,
                    visited,
                    include_hidden=include_hidden,
                )


def rgb_to_hex(rgb_list, fallback="#FFFFFF"):
    if isinstance(rgb_list, list) and len(rgb_list) >= 3:
        return "#" + "".join(f"{max(0, min(255, int(round(c * 255)))):02X}" for c in rgb_list[:3])
    return fallback


def to_px_size(capcut_size):
    return round(float(capcut_size or 0) * PX_PER_SIZE, 1)


def to_px_xy(nx, ny, canvas_w, canvas_h):
    x_px = round((float(nx or 0.0) + 1.0) * canvas_w / 2.0)
    y_px = round((1.0 - float(ny or 0.0)) * canvas_h / 2.0)
    return x_px, y_px


def resolve_media_path(raw_path, project_dir):
    if not raw_path:
        return None
    resolved = re.sub(r"##_draftpath_placeholder_[^#]*_##", lambda _: project_dir, raw_path)
    return resolved if os.path.isfile(resolved) else None


def norm_font(name):
    return re.sub(r"[^a-z0-9]+", "", os.path.splitext(os.path.basename(str(name or "").replace("\\", "/")))[0].lower())


def tokens(text):
    return [t for t in re.split(r"[^\w]+", str(text or "").lower()) if t]


# --- events: one flat list per edit, whatever it was made in --------------------------------------------------
# k: main (main video track), broll (overlay video), image (photo/sticker), text, sfx, music, voice.

def _kf_values(seg, prop):
    for c in seg.get("common_keyframes") or []:
        if c.get("property_type") == prop:
            return [(k.get("values") or [None])[0] for k in c.get("keyframe_list") or []]
    return []


KF_PROPS = {"KFTypePositionX": "x", "KFTypePositionY": "y", "KFTypeScaleX": "scale", "KFTypeRotation": "rotate",
            "KFTypeGlobalAlpha": "opacity", "KFTypeAlpha": "opacity"}


def motion_of(seg, target, canvas):
    """A segment's keyframed movement as a preset relative to where the item rests, or None if nothing moves.

    keys: {prop: [[t, v]]}, t from the item's start (negative: from its end), x/y px and rotate degrees as offsets,
    scale as a factor, opacity as is. The same shape plancore.motion() applies.
    """
    cw, ch = canvas
    dur = (seg.get("target_timerange") or {}).get("duration", 0) / 1e6
    if dur <= 0:
        return None
    # Video keyframes count in source time; photos and texts from the segment start.
    base = (seg.get("source_timerange") or {}).get("start", 0) if target == "video" else 0
    speed = float(seg.get("speed") or 1.0) if target == "video" else 1.0
    keys = {}
    for c in seg.get("common_keyframes") or []:
        prop = KF_PROPS.get(c.get("property_type"))
        pts = [((k.get("time_offset", 0) - base) / 1e6 / speed, (k.get("values") or [None])[0]) for k in c.get("keyframe_list") or []]
        pts = sorted((t, float(v)) for t, v in pts if isinstance(v, (int, float)))
        if not prop or len(pts) < 2:
            continue
        vals = [v for _, v in pts]
        if max(vals) - min(vals) < (1.0 if prop == "rotate" else 0.01):
            continue
        if prop == "x":
            vals = [(v + 1) * cw / 2 for v in vals]
        elif prop == "y":
            vals = [(1 - v) * ch / 2 for v in vals]
        # The item rests at the end of the move that is closest to normal (on screen, scale 1, upright, visible).
        # A move into that rest starts with the item; a move out of it ends with the item.
        off = {"x": lambda v: abs(v - cw / 2), "y": lambda v: abs(v - ch / 2), "scale": lambda v: abs(v - 1),
               "rotate": abs, "opacity": lambda v: -v}[prop]
        moves_in = off(vals[-1]) <= off(vals[0])
        rest = vals[-1] if moves_in else vals[0]
        t0 = pts[0][0] if moves_in else pts[-1][0]
        out = []
        for (t, _), v in zip(pts, vals):
            if prop == "scale":
                v = v / rest if rest else 1.0
            elif prop != "opacity":
                v = v - rest
            out.append([round(t - t0, 3), round(v, 3)])
        keys[prop] = out
    return {"target": target, "keys": keys} if keys else None


def _signature(preset):
    """Motions that move the same props the same way over about the same time count as one preset."""
    sig = [preset["target"]]
    for prop in sorted(preset["keys"]):
        pts = preset["keys"][prop]
        step = {"x": 100, "y": 100, "rotate": 15, "scale": 0.1, "opacity": 0.25}[prop]
        sig.append((prop, round(pts[0][1] / step), round(pts[-1][1] / step), round((pts[-1][0] - pts[0][0]) * 5), pts[0][0] < 0))
    return tuple(sig)


def describe_motion(preset):
    names = {"x": "ngang", "y": "dọc", "scale": "cỡ", "rotate": "xoay", "opacity": "độ hiện"}
    parts = []
    for prop, pts in preset["keys"].items():
        unit = "px" if prop in ("x", "y") else "°" if prop == "rotate" else ""
        span = pts[-1][0] - pts[0][0]
        when = "cuối" if pts[0][0] < 0 else "đầu"
        parts.append(f"{names[prop]} {pts[0][1]:g}{unit}→{pts[-1][1]:g}{unit} trong {span:.2f}s ở {when} item")
    return "; ".join(parts)


def motion_presets(event_lists, limit=12):
    """The learned motions, most used first: {name: {target, count, desc, keys}}."""
    groups = {}
    for events in event_lists:
        for e in events:
            if isinstance(e.get("motion"), dict):
                g = groups.setdefault(_signature(e["motion"]), {**e["motion"], "count": 0})
                g["count"] += 1
    out = {}
    per_target = Counter()
    for g in sorted(groups.values(), key=lambda g: -g["count"])[:limit]:
        per_target[g["target"]] += 1
        out[f"{g['target']}_{per_target[g['target']]}"] = {"target": g["target"], "count": g["count"], "desc": describe_motion(g), "keys": g["keys"]}
    return out


def _video_events(d, offset_us, main, out, depth=0, canvas=(1080, 1920)):
    idx = index_materials(d)
    main_track = next((t for t in d.get("tracks", []) if t.get("type") == "video" and t.get("flag", 0) == 0), None) if main else None
    for t in d.get("tracks", []):
        if t.get("type") != "video":
            continue
        is_main = t is main_track
        prev = None
        for s in sorted(t.get("segments", []), key=lambda g: (g.get("target_timerange") or {}).get("start", 0)):
            if s.get("visible", True) is False:
                continue
            tr = s.get("target_timerange") or {}
            src_us = (s.get("source_timerange") or {}).get("start", 0)
            kind, mat = idx.get(s.get("material_id"), ("", {}))
            if kind == "drafts" and isinstance(mat.get("draft"), dict):
                if depth < 4:
                    _video_events(mat["draft"], offset_us + tr.get("start", 0) - src_us, is_main, out, depth + 1, canvas)
                continue
            if kind != "videos":
                continue
            path = mat.get("path") or ""
            scale = float(((s.get("clip") or {}).get("scale") or {}).get("x", 1.0))
            kf = [v for v in _kf_values(s, "KFTypeScaleX") if isinstance(v, (int, float))]
            # A jump cut on the same clip at a new scale is a punch-in, a scale change inside the clip a zoom.
            zoom = (len(kf) > 1 and max(kf) - min(kf) >= 0.03) or bool(is_main and prev and prev[0] == path and abs(scale - prev[1]) >= 0.05)
            trans = next((idx[r][1].get("name") for r in s.get("extra_material_refs", []) if idx.get(r, ("",))[0] == "transitions"), None)
            photo = mat.get("type") == "photo"
            out.append({
                "k": "main" if is_main else ("image" if mat.get("type") == "photo" else "broll"),
                "at": (offset_us + tr.get("start", 0)) / 1e6,
                "dur": tr.get("duration", 0) / 1e6,
                "scale": scale,
                "zoom": zoom,
                "file": path,
                "src": src_us / 1e6,
                "speed": float(s.get("speed") or 1.0),
                "vol": float(s.get("volume", 1.0)),
                "trans": trans,
                "motion": motion_of(s, "image" if photo else "video", canvas),
            })
            prev = (path, scale)


def _audio_role(segs, typ, name, total, track=""):
    tot = sum(s["dur"] for s in segs)
    # A track the system or the editor named says what it holds (the system writes "Giọng A-roll", "SFX 1", "BGM").
    track = track.lower()
    if typ in ("record", "text_to_audio") or name.startswith("Giọng") or track.startswith(("giọng", "voice")):
        return "voice"
    if track.startswith("sfx"):
        return "sfx"
    if track.startswith(("bgm", "nhạc", "music")):
        return "music"
    if len(segs) == 1 and tot >= 0.4 * total:
        # A voice-over is usually boosted; background music sits under it.
        return "voice" if segs[0]["vol"] >= 1.5 else "music"
    # An edited voice-over uses different parts of its file; an SFX repeats the same start.
    distinct = len({round(s["src"], 1) for s in segs})
    if len(segs) >= 3 and tot >= 0.2 * total and distinct >= 0.7 * len(segs):
        return "voice"
    return "sfx" if max(s["dur"] for s in segs) <= 4.0 else "music"


def sound_key(path_or_name):
    return os.path.splitext(os.path.basename(str(path_or_name or "").replace("\\", "/")))[0].lower()


def draft_events(d, project_dir="", rename=None):
    """Events of a CapCut draft, compound clips expanded, times in seconds on the main timeline.

    rename: {draft audio path: name} so an SFX is called by the file the learned skill copied it to.
    """
    cc = d.get("canvas_config") or {}
    cw, ch = int(cc.get("width") or 1080), int(cc.get("height") or 1920)
    total = (d.get("duration") or 0) / 1e6
    events = []
    _video_events(d, 0, True, events, canvas=(cw, ch))
    audio = {}
    idx_cache = {}
    for cur_d, t, s, _depth, abs_us in walk_segments(d):
        idx = idx_cache.setdefault(id(cur_d), index_materials(cur_d))
        kind, mat = idx.get(s.get("material_id"), ("", {}))
        tr = s.get("target_timerange") or {}
        at, dur = abs_us / 1e6, tr.get("duration", 0) / 1e6
        if kind == "stickers":
            events.append({"k": "image", "at": at, "dur": dur, "scale": 0.3, "motion": motion_of(s, "image", (cw, ch))})
        elif kind == "video_effects":
            events.append({"k": "effect", "at": at, "dur": dur, "name": mat.get("name") or ""})
        elif kind == "texts":
            try:
                content = json.loads(mat.get("content") or "{}")
            except Exception:
                content = {}
            text = (content.get("text") or "").strip()
            if not text:
                continue
            st0 = (content.get("styles") or [{}])[0]
            size = st0.get("size") or mat.get("font_size") or 0
            tf = (s.get("clip") or {}).get("transform") or {}
            scale = float(((s.get("clip") or {}).get("scale") or {}).get("x", 1.0))
            x, y = to_px_xy(tf.get("x", 0.0), tf.get("y", 0.0), cw, ch)
            fill = (((st0.get("fill") or {}).get("content") or {}).get("solid") or {}).get("color")
            strokes = st0.get("strokes") or []
            anim_in = None
            for ref in s.get("extra_material_refs", []):
                ek, ex = idx.get(ref, ("", {}))
                if ek == "material_animations":
                    anim_in = next((a.get("name") for a in ex.get("animations", []) if a.get("type", "in") == "in" and a.get("name")), anim_in)
            has_bg = bool((mat.get("background_style", 0) > 0 or mat.get("background_color")) and mat.get("background_alpha", 0) > 0)
            events.append({
                "k": "text", "at": at, "dur": dur, "text": text,
                "size": round(to_px_size(size) * scale, 1), "x": x, "y": y,
                "color": rgb_to_hex(fill, mat.get("text_color") or "#FFFFFF"),
                "font": os.path.basename(((st0.get("font") or {}).get("path") or mat.get("font_path") or "").replace("\\", "/")),
                "font_path": (st0.get("font") or {}).get("path") or mat.get("font_path") or "",
                "align": {0: "left", 2: "right"}.get(mat.get("alignment", 1), "center"),
                "bg": has_bg, "bg_color": (mat.get("background_color") or "").upper() if has_bg else "",
                "stroke": bool(strokes),
                "anim": anim_in,
                "sub": mat.get("type") == "subtitle",
                "motion": motion_of(s, "text", (cw, ch)),
            })
        elif kind == "audios":
            key = mat.get("path") or mat.get("name") or s.get("material_id")
            audio.setdefault(key, {"type": mat.get("type", ""), "name": mat.get("name") or "", "path": mat.get("path") or "",
                                   "track": str(t.get("name") or ""), "segs": []})["segs"].append({
                "at": at, "dur": dur, "vol": float(s.get("volume", 1.0)),
                "src": (s.get("source_timerange") or {}).get("start", 0) / 1e6, "speed": float(s.get("speed") or 1.0),
            })
    for info in audio.values():
        role = _audio_role(info["segs"], info["type"], info["name"], total or 1, info["track"])
        key = (rename or {}).get(info["path"]) or sound_key(info["path"] or info["name"])
        for seg in info["segs"]:
            events.append({"k": role, **seg, "file": info["path"], "name": info["name"], "key": key})
    return events, total, (cw, ch)


def plan_events(plan):
    """Events of a plan.json (the system's own edit format)."""
    events = []
    first_video = True
    for t in plan.get("tracks", []):
        typ, name = t.get("type"), str(t.get("name") or "").lower()
        items = t.get("items") or []
        if typ == "video":
            prev = None
            for it in items:
                kf = [p[1] for p in ((it.get("keyframes") or {}).get("scale") or [])]
                scale = float(it.get("scale") or 1.0)
                zoom = bool(it.get("punch")) or it.get("clipFx") == "crash-zoom" or (len(kf) > 1 and max(kf) - min(kf) >= 0.03) \
                    or bool(first_video and prev and prev[0] == it.get("file") and abs(scale - prev[1]) >= 0.05)
                trans = it.get("transition")
                events.append({"k": "main" if first_video else "broll", "at": it["at"], "dur": it["dur"], "scale": scale,
                               "zoom": zoom, "file": it.get("file", ""), "src": float(it.get("from") or 0),
                               "speed": float(it.get("speed") or 1.0), "vol": float(it.get("volume", 1.0)),
                               "trans": trans.get("name") if isinstance(trans, dict) else trans, "motion": bool(it.get("keyframes"))})
                prev = (it.get("file"), scale)
            first_video = False
        elif typ == "image":
            for it in items:
                events.append({"k": "image", "at": it["at"], "dur": it["dur"], "scale": float(it.get("width") or 300) / float((plan.get("canvas") or [1080])[0]),
                               "motion": bool(it.get("keyframes"))})
        elif typ == "text":
            for it in items:
                text = it.get("text") or "".join(r.get("text", "") for r in it.get("runs") or [])
                bg = it.get("bg")
                events.append({
                    "k": "text", "at": it["at"], "dur": it["dur"], "text": text,
                    "size": float(it.get("size") or 0), "x": float(it.get("x") or 0), "y": float(it.get("y") or 0),
                    "color": str(it.get("color") or "#FFFFFF").upper(),
                    "font": os.path.basename(str(it.get("font") or plan.get("font") or "").replace("\\", "/")),
                    "bg": bool(bg), "bg_color": str(bg.get("color") or "").upper() if isinstance(bg, dict) else "",
                    "stroke": bool(it.get("stroke")), "anim": it.get("in"), "sub": bool(it.get("words")),
                    "motion": bool(it.get("keyframes")),
                })
        elif typ == "audio":
            role = "music" if t.get("music") else "sfx" if "sfx" in name else "voice" if ("giọng" in name or "voice" in name) else None
            for it in items:
                events.append({"k": role or ("sfx" if it["dur"] <= 4 else "music"), "at": it["at"], "dur": it["dur"],
                               "vol": float(it.get("volume", 1.0)), "file": it.get("file", ""), "src": float(it.get("from") or 0),
                               "speed": float(it.get("speed") or 1.0), "key": sound_key(it.get("file"))})
    for it in plan.get("effects") or []:
        events.append({"k": "effect", "at": it.get("at", 0), "dur": it.get("dur", 0), "name": it.get("name") or ""})
    total = max((e["at"] + e["dur"] for e in events if e["k"] in ("main", "broll", "voice")), default=0.0)
    canvas = tuple((plan.get("canvas") or [1080, 1920])[:2])
    return events, total, canvas


# --- speech on the timeline ------------------------------------------------------------------------------------
def subtitle_words(events):
    """CapCut auto-captions are the spoken words; spread each caption's words over its time."""
    out = []
    for e in events:
        if e["k"] == "text" and e.get("sub"):
            toks = tokens(e["text"])
            step = e["dur"] / max(1, len(toks))
            out += [{"w": w, "s": e["at"] + i * step} for i, w in enumerate(toks)]
    return out


def _map_words(src_words, sources):
    """Source-time words onto the timeline through each item's (src, at, dur, speed)."""
    out = {}
    for it in sources:
        for w in src_words:
            if it["src"] <= w["s"] < it["src"] + it["dur"] * it["speed"]:
                t = round(it["at"] + (w["s"] - it["src"]) / it["speed"], 2)
                out[(t, w["w"].lower())] = {"w": w["w"].lower(), "s": t}
    return sorted(out.values(), key=lambda w: w["s"])


def whisper_words(events, project_dir, model="large-v3", cache_dir=None):
    """Transcribe the draft's voice (or the speaking main track) when no captions exist. Empty when the media is gone."""
    voice = [e for e in events if e["k"] == "voice"] or [e for e in events if e["k"] == "main" and e.get("vol", 0) > 0]
    by_file = {}
    for e in voice:
        f = resolve_media_path(e.get("file"), project_dir)
        if f:
            by_file.setdefault(f, []).append(e)
    if not by_file:
        return []
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "preprocess"))
    try:
        from transcribe_media import transcribe_file
    except Exception as exc:
        print(f"[style] Không dùng được Whisper ({exc}), bỏ qua nhận dạng lời nói.", file=sys.stderr)
        return []
    import tempfile
    words = []
    cwd = os.getcwd()
    with tempfile.TemporaryDirectory(dir=cache_dir) as tmp:
        os.chdir(tmp)  # transcribe_file writes its 16 kHz wav into the working directory
        try:
            for i, (f, items) in enumerate(by_file.items()):
                try:
                    segs = transcribe_file(f, model, out_path=f"t{i}.json")
                except Exception as exc:
                    print(f"[style] Whisper lỗi với {os.path.basename(f)}: {exc}", file=sys.stderr)
                    continue
                words += _map_words([w for s in segs for w in s.get("w") or []], items)
        finally:
            os.chdir(cwd)
    return sorted(words, key=lambda w: w["s"])


def plan_words(events, work_dir):
    """The order's transcript (work/transcript.json, on the clips.json axis) mapped onto the plan's timeline."""
    try:
        with open(os.path.join(work_dir, "transcript.json"), encoding="utf-8") as f:
            segs = json.load(f)
        with open(os.path.join(work_dir, "clips.json"), encoding="utf-8") as f:
            clips = json.load(f)
    except (OSError, ValueError):
        return []
    stem = lambda p: re.sub(r"_voice$", "", os.path.splitext(os.path.basename(str(p).replace("\\", "/")))[0])
    by_stem = {stem(c.get("path") or c.get("name")): c for c in clips}
    sources = []
    voice = [e for e in events if e["k"] == "voice"] or [e for e in events if e["k"] == "main"]
    for e in voice:
        c = by_stem.get(stem(e.get("file", "")))
        if c:
            sources.append({**e, "src": float(c.get("offset", 0)) + e["src"] - float(c.get("src", 0))})
    raw = [w for s in segs for w in s.get("w") or []]
    return _map_words(raw, sources)


# --- measuring -------------------------------------------------------------------------------------------------
ROLES = ("subtitle", "keyword", "label", "text", "brand")


def _role(e, words, total, has_speech):
    if e.get("sub"):
        return "subtitle"
    if total and e["dur"] >= 0.5 * total:
        return "brand"
    if not has_speech:
        return "text"
    toks = set(tokens(e["text"]))
    spoken = {w["w"] for w in words if e["at"] - 0.6 <= w["s"] <= e["at"] + e["dur"] + 0.6}
    r = len(toks & spoken) / max(1, len(toks))
    if r >= 0.7 and len(toks) >= 4:
        return "subtitle"
    return "keyword" if r >= 0.5 else "label"


def _union(intervals):
    covered, end = 0.0, None
    for a, b in sorted(intervals):
        if end is None or a > end:
            covered += b - a
            end = b
        elif b > end:
            covered += b - end
            end = b
    return covered


def _mode(values):
    values = [v for v in values if v not in (None, "")]
    return Counter(values).most_common(1)[0][0] if values else None


def _near(t, times, tol=0.25):
    return any(abs(t - x) <= tol for x in times)


def measure(events, total, canvas, words=None):
    """Flat {metric: value} for one edit. words=None measures without speech (text roles collapse to 'text')."""
    T = max(float(total or 0), 0.1)
    per10 = lambda n: round(n * 10 / T, 2)
    m = {"duration": round(T, 1)}
    full = [e for e in events if e["k"] == "main" or (e["k"] == "broll" and e.get("scale", 1) >= 0.8)]
    cuts = sorted({round(e["at"], 2) for e in full if 0 <= e["at"] < T})
    merged = [c for i, c in enumerate(cuts) if i == 0 or c - cuts[i - 1] > 0.08]
    shots = [b - a for a, b in zip(merged, merged[1:] + [T]) if b > a]
    if shots:
        m["shot_median"] = round(statistics.median(shots), 2)
        m["cuts_per_10s"] = per10(len(merged))
        m["cover"] = shots[0] < 0.4
    brolls = [e for e in events if e["k"] == "broll" and e.get("scale", 1) >= 0.8]
    m["broll_cover"] = round(_union([(e["at"], min(T, e["at"] + e["dur"])) for e in brolls]) / T, 2)
    mains = [e for e in events if e["k"] == "main"]
    if mains:
        m["zoom_share"] = round(sum(1 for e in mains if e["zoom"]) / len(mains), 2)

    has_speech = bool(words)
    texts = [dict(e, role=_role(e, words or [], T, has_speech)) for e in events if e["k"] == "text"]
    sfx = [e["at"] for e in events if e["k"] == "sfx"]
    m["sfx_per_10s"] = per10(len(sfx))
    shown = [t for t in texts if t["role"] not in ("subtitle", "brand")]
    if shown:
        m["sfx_on_text"] = round(sum(1 for t in shown if _near(t["at"], sfx)) / len(shown), 2)
    if len(merged) > 1:
        m["sfx_on_cut"] = round(sum(1 for c in merged[1:] if _near(c, sfx)) / (len(merged) - 1), 2)
    music = [e for e in events if e["k"] == "music"]
    m["music"] = bool(music)
    if music:
        m["music_vol"] = round(statistics.median(e["vol"] for e in music), 2)
    images = [e for e in events if e["k"] == "image" and e["dur"] < 0.5 * T]
    m["image_per_10s"] = per10(len(images))
    m["brand"] = any(e["k"] in ("image", "text") and e["dur"] >= 0.5 * T for e in events)
    m["hook_text"] = any(t["at"] < 1.0 and t["role"] != "brand" for t in texts)
    m["cta_text"] = any(t["at"] + t["dur"] > T - 3 and t["role"] not in ("subtitle", "brand") for t in texts)
    m["speech"] = has_speech
    # What was used, by name: each must come from what the samples used.
    m["trans_vocab"] = [e["trans"] for e in events if e["k"] in ("main", "broll") and e.get("trans")]
    m["trans_per_10s"] = per10(len(m["trans_vocab"]))
    m["effect_vocab"] = [e["name"] for e in events if e["k"] == "effect" and e.get("name")]
    m["effect_per_10s"] = per10(len(m["effect_vocab"]))
    m["sfx_vocab"] = [e["key"] for e in events if e["k"] == "sfx" and e.get("key")]
    m["anim_vocab"] = [t["anim"] for t in texts if t.get("anim")]
    graphics = [e for e in events if e["k"] == "image"]  # logos included: a logo that flies in is part of the style
    if graphics:
        m["motion_image"] = round(sum(1 for e in graphics if e.get("motion")) / len(graphics), 2)
    if shown:
        m["motion_text"] = round(sum(1 for t in shown if t.get("motion")) / len(shown), 2)

    for role in ROLES:
        group = [t for t in texts if t["role"] == role]
        if role != "brand":
            m[f"{role}.per_10s"] = per10(len(group))
        if not group:
            continue
        m[f"{role}.size"] = round(statistics.median(t["size"] for t in group), 1)
        m[f"{role}.y"] = round(statistics.median(t["y"] for t in group))
        m[f"{role}.color"] = _mode(t["color"] for t in group)
        m[f"{role}.font"] = _mode(t["font"] for t in group)
        m[f"{role}.bg"] = round(sum(t["bg"] for t in group) / len(group), 2)
        m[f"{role}.bg_color"] = _mode(t["bg_color"] for t in group)
        m[f"{role}.stroke"] = round(sum(t["stroke"] for t in group) / len(group), 2)
        m[f"{role}.anim"] = _mode(t["anim"] for t in group)
        m[f"{role}.dur"] = round(statistics.median(t["dur"] for t in group), 2)
    if has_speech:
        lags = []
        for t in texts:
            if t["role"] != "keyword":
                continue
            toks = set(tokens(t["text"]))
            hit = [w["s"] for w in words if w["w"] in toks and t["at"] - 1.5 <= w["s"] <= t["at"] + t["dur"]]
            if hit:
                lags.append(t["at"] - min(hit))
        if lags:
            m["keyword_lag"] = round(statistics.median(lags), 2)
    return m


# --- rules: what to compare and how far apart still counts as the same style -----------------------------------
# kind: rel (relative tolerance with a floor), abs, bool, cat.
SPEC = {
    "shot_median": ("rel", 0.3, 0.3, "Độ dài shot (trung vị, giây)"),
    "cuts_per_10s": ("rel", 0.3, 0.5, "Số lần cắt mỗi 10 giây"),
    "cover": ("bool", 0, 0, "Mở đầu bằng bìa tĩnh vài frame"),
    "broll_cover": ("abs", 0.2, 0, "Tỉ lệ thời lượng phủ B-roll"),
    "zoom_share": ("abs", 0.25, 0, "Tỉ lệ đoạn A-roll có zoom / punch-in"),
    "sfx_per_10s": ("rel", 0.4, 0.5, "Số SFX mỗi 10 giây"),
    "sfx_on_text": ("abs", 0.25, 0, "Tỉ lệ chữ hiện kèm SFX"),
    "sfx_on_cut": ("abs", 0.25, 0, "Tỉ lệ điểm cắt kèm SFX"),
    "music": ("bool", 0, 0, "Có nhạc nền"),
    "music_vol": ("abs", 0.12, 0, "Âm lượng nhạc nền"),
    "image_per_10s": ("rel", 0.4, 0.3, "Đồ hoạ / sticker mỗi 10 giây"),
    "brand": ("bool", 0, 0, "Có logo / chữ thương hiệu suốt video"),
    "hook_text": ("bool", 0, 0, "Có chữ ngay giây đầu (hook)"),
    "cta_text": ("bool", 0, 0, "Có chữ chốt / CTA ở 3 giây cuối"),
    "keyword_lag": ("abs", 0.3, 0, "Từ khoá hiện so với lúc nói (giây, âm là hiện trước)"),
    "trans_per_10s": ("rel", 0.4, 0.3, "Số transition mỗi 10 giây"),
    "trans_vocab": ("set", 0, 0, "Transition dùng (phải thuộc bộ của mẫu)"),
    "effect_per_10s": ("rel", 0.4, 0.3, "Số hiệu ứng video CapCut mỗi 10 giây"),
    "effect_vocab": ("set", 0, 0, "Hiệu ứng video dùng (phải thuộc bộ của mẫu)"),
    "sfx_vocab": ("set", 0, 0, "SFX dùng (phải thuộc bộ của mẫu)"),
    "anim_vocab": ("set", 0, 0, "Hiệu ứng vào của chữ (phải thuộc bộ của mẫu)"),
    "motion_image": ("abs", 0.25, 0, "Tỉ lệ đồ hoạ có keyframe chuyển động"),
    "motion_text": ("abs", 0.25, 0, "Tỉ lệ chữ (không tính phụ đề) có keyframe chuyển động"),
}
ROLE_NAMES = {"subtitle": "Phụ đề", "keyword": "Từ khoá (có trong lời nói)", "label": "Tiêu đề / nhãn (không đọc ra)",
              "text": "Chữ trên hình", "brand": "Chữ thương hiệu cố định"}
for _r, _n in ROLE_NAMES.items():
    SPEC.update({
        f"{_r}.per_10s": ("rel", 0.35, 0.3, f"{_n}: số lần mỗi 10 giây"),
        f"{_r}.size": ("rel", 0.15, 6, f"{_n}: cỡ chữ (px)"),
        f"{_r}.y": ("abs", 120, 0, f"{_n}: vị trí dọc y (px)"),
        f"{_r}.color": ("cat", 0, 0, f"{_n}: màu chữ"),
        f"{_r}.font": ("cat", 0, 0, f"{_n}: font"),
        f"{_r}.bg": ("abs", 0.3, 0, f"{_n}: tỉ lệ có nền"),
        f"{_r}.bg_color": ("cat", 0, 0, f"{_n}: màu nền"),
        f"{_r}.stroke": ("abs", 0.3, 0, f"{_n}: tỉ lệ có viền"),
        f"{_r}.anim": ("cat", 0, 0, f"{_n}: hiệu ứng vào"),
        f"{_r}.dur": ("rel", 0.35, 0.3, f"{_n}: thời gian hiện (giây)"),
    })


def _tol(key, value):
    kind, t, floor, _ = SPEC[key]
    return max(abs(value) * t, floor) if kind == "rel" else t


def _same(key, a, b):
    kind = SPEC[key][0]
    if kind == "cat":
        norm = norm_font if key.endswith(".font") else (lambda v: str(v or "").upper())
        return norm(a) == norm(b)
    if kind == "bool":
        return bool(a) == bool(b)
    return abs(float(a) - float(b)) <= _tol(key, float(b))


def combine(measures):
    """One rule per metric: the samples' typical value, fixed when every sample agrees within tolerance."""
    rules = {}
    for key in SPEC:
        values = [m[key] for m in measures if m.get(key) is not None]
        if not values:
            continue
        kind = SPEC[key][0]
        if kind == "set":
            vocab = sorted({str(v) for vs in values for v in vs})
            if vocab:
                rules[key] = {"value": vocab, "values": [sorted(set(vs)) for vs in values], "fixed": True, "label": SPEC[key][3]}
            continue
        if kind == "bool":
            value = sum(bool(v) for v in values) * 2 >= len(values)
        elif kind == "cat":
            value = _mode(values)
        else:
            value = round(statistics.mean(float(v) for v in values), 2)
        rules[key] = {"value": value, "values": values, "fixed": all(_same(key, v, value) for v in values), "label": SPEC[key][3]}
    return rules


def compare(rules, m):
    """Score 0-100 of one edit against the fixed rules, plus the rules it breaks."""
    scores, misses = [], []
    for key, rule in rules.items():
        if not rule["fixed"]:
            continue
        got = m.get(key)
        if SPEC[key][0] == "set":
            vocab = {v.lower() for v in rule["value"]}
            used = got or []
            foreign = sorted({v for v in used if str(v).lower() not in vocab})
            s = 1 - sum(1 for v in used if str(v).lower() not in vocab) / len(used) if used else 1.0
            scores.append(s)
            if s < 0.8:
                misses.append({"key": key, "label": rule["label"], "got": foreign, "want": rule["value"]})
            continue
        if got is None:
            # A missing text role is already scored by its per_10s count.
            if key.endswith(".per_10s") or SPEC[key][0] == "bool":
                got = 0 if SPEC[key][0] != "bool" else False
            else:
                continue
        kind = SPEC[key][0]
        if kind in ("cat", "bool"):
            s = 1.0 if _same(key, got, rule["value"]) else 0.0
        else:
            s = max(0.0, 1 - abs(float(got) - float(rule["value"])) / (2 * _tol(key, float(rule["value"]))))
        scores.append(s)
        if not _same(key, got, rule["value"]):
            misses.append({"key": key, "label": rule["label"], "got": got, "want": rule["value"]})
    return (round(100 * sum(scores) / len(scores)) if scores else None), misses


def window_events(events, total, window):
    """Events inside window (start, end) seconds, moved to start at 0: one video out of a project that holds several."""
    if not window:
        return events, total
    a, b = window
    b = min(b, total) if b else total
    kept = [dict(e, at=round(e["at"] - a, 3)) for e in events if a - 0.01 <= e["at"] < b]
    return kept, max(0.0, b - a)


def build_profile(samples, whisper_model=None, cache_dir=None, rename=None):
    """samples: [(name, project_dir, draft[, (start, end)])]. Returns the profile written to references/style_profile.json."""
    measured = []
    all_events = []
    for name, project_dir, d, *window in samples:
        events, total, canvas = draft_events(d, project_dir, rename)
        events, total = window_events(events, total, window[0] if window else None)
        all_events.append(events)
        words = subtitle_words(events)
        source = "phụ đề CapCut" if words else ""
        if not words and whisper_model:
            words = whisper_words(events, project_dir, whisper_model, cache_dir)
            source = "Whisper" if words else ""
        measured.append({"name": name, "canvas": list(canvas), "speechSource": source or "không có", "metrics": measure(events, total, canvas, words or None)})
    # Text roles only line up when every sample was measured with speech; otherwise all are measured without it.
    if not all(s["metrics"]["speech"] for s in measured):
        for (name, project_dir, d, *window), s in zip(samples, measured):
            if s["metrics"]["speech"]:
                events, total, canvas = draft_events(d, project_dir, rename)
                events, total = window_events(events, total, window[0] if window else None)
                s["metrics"] = measure(events, total, canvas, None)
    rules = combine([s["metrics"] for s in measured])
    for s in measured:
        s["score"], s["misses"] = compare(rules, s["metrics"])
    return {"version": 2, "speech": all(s["metrics"]["speech"] for s in measured), "samples": measured, "rules": rules,
            "motions": motion_presets(all_events)}


def _fmt(v):
    if isinstance(v, list):
        return ", ".join(f"`{x}`" for x in v[:12]) + (f" (+{len(v) - 12})" if len(v) > 12 else "") if v else "(không có)"
    if isinstance(v, bool):
        return "có" if v else "không"
    if isinstance(v, float):
        return f"{v:g}"
    return f"`{v}`" if isinstance(v, str) else str(v)


def rules_markdown(profile):
    rules = profile["rules"]
    n = len(profile["samples"])
    fixed = [f"- {r['label']}: **{_fmt(r['value'])}**" for k, r in rules.items() if r["fixed"]]
    free = [f"- {r['label']}: thường {_fmt(r['value'])} (các mẫu: {', '.join(_fmt(v) for v in r['values'])})" for k, r in rules.items() if not r["fixed"]]
    samples = "\n".join(f"- `{s['name']}`: lời nói lấy từ {s['speechSource']}; khớp luật chung {s['score']}/100" for s in profile["samples"])
    note = ("Chỉ có 1 project mẫu nên mọi luật được coi là cố định; thêm project cùng style để tách phần cố định và phần tuỳ nội dung."
            if n == 1 else f"Luật **cố định** là luật mà cả {n} project mẫu đều giống nhau (trong sai số); còn lại là **tuỳ nội dung**.")
    return f"""## Luật phong cách đo được ({n} project mẫu)
{note}

Đơn vị: giây, px trên khung {profile['samples'][0]['canvas'][0]}x{profile['samples'][0]['canvas'][1]}. Vai trò chữ: phụ đề (chép lời nói), từ khoá (vài chữ có trong lời nói), tiêu đề/nhãn (không đọc ra), thương hiệu (hiện suốt video).

### Cố định (bắt buộc giữ)
{chr(10).join(fixed) or '- (không có)'}

### Tuỳ nội dung (theo từng video)
{chr(10).join(free) or '- (không có)'}

### Chuyển động keyframe đã học (`MOTION` trong plan_template.py, áp bằng `motion(item, MOTION[tên])`)
{chr(10).join(f"- `{name}` ({m['target']}, {m['count']} lần): {m['desc']}" for name, m in (profile.get('motions') or {}).items()) or '- (mẫu không có chuyển động keyframe)'}

### Project mẫu
{samples}
"""


def parse_spec(spec):
    """'folder@start-end' -> (folder, (start, end)); end 0 means to the end."""
    m = re.match(r"^(.*)@([\d.]+)-([\d.]*)$", spec)
    return (m.group(1), (float(m.group(2)), float(m.group(3) or 0))) if m else (spec, None)


def read_draft(folder):
    folder = os.path.abspath(folder)
    draft = next((os.path.join(folder, n) for n in ("draft_content.json", "draft_info.json") if os.path.isfile(os.path.join(folder, n))), None)
    if not draft:
        raise SystemExit(f"Không thấy file draft trong {folder}")
    with open(draft, encoding="utf-8") as f:
        return folder, json.load(f)


def check(profile_path, plan_path, work_dir, draft_spec=None):
    with open(profile_path, encoding="utf-8") as f:
        profile = json.load(f)
    if draft_spec:
        folder, window = parse_spec(draft_spec)
        folder, d = read_draft(folder)
        events, total, canvas = draft_events(d, folder)
        events, total = window_events(events, total, window)
    else:
        with open(plan_path, encoding="utf-8") as f:
            events, total, canvas = plan_events(json.load(f))
    words = plan_words(events, work_dir) if profile.get("speech") else []
    m = measure(events, total, canvas, words or None)
    score, misses = compare(profile["rules"], m)
    return {"score": score, "misses": misses, "metrics": m, "samples": len(profile["samples"])}


def learn(specs, out, whisper_model=None):
    samples = []
    for spec in specs:
        folder, window = parse_spec(spec)
        folder, d = read_draft(folder)
        samples.append((os.path.basename(folder) + (f" @{spec.rsplit('@', 1)[1]}" if window else ""), folder, d, window))
    profile = build_profile(samples, whisper_model=whisper_model)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(profile, f, ensure_ascii=False, indent=1)
    print(rules_markdown(profile))
    print(f"Đã ghi {out}. Chấm bản dựng: style_profile.py check --profile \"{out}\" --plan <plan.json> --work <work>")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check", help="Score a plan.json against a learned style profile")
    c.add_argument("--profile", required=True)
    c.add_argument("--plan", default="")
    c.add_argument("--draft", default="", help="score a CapCut project folder instead of a plan (append @start-end for a part)")
    c.add_argument("--work", default=".")
    c.add_argument("--out", default="")
    lp = sub.add_parser("learn", help="Measure the style of the editor's sample projects into a profile")
    lp.add_argument("--project", action="append", required=True,
                    help="sample project folder; append @start-end (seconds) to measure only that part, e.g. the sample at the back")
    lp.add_argument("--out", required=True)
    lp.add_argument("--whisper", default="", help="Whisper model to hear speech when the samples have no captions (slower)")
    args = ap.parse_args()
    if args.cmd == "learn":
        learn(args.project, args.out, args.whisper or None)
        return
    if not args.plan and not args.draft:
        ap.error("check needs --plan or --draft")
    res = check(args.profile, args.plan, args.work, args.draft or None)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
    print(f"ĐỐI CHỨNG STYLE: {res['score']}/100 so với luật cố định của {res['samples']} project mẫu")
    for miss in res["misses"]:
        print(f"  [LỆCH] {miss['label']}: bản dựng {_fmt(miss['got'])}, mẫu {_fmt(miss['want'])}")


if __name__ == "__main__":
    main()
