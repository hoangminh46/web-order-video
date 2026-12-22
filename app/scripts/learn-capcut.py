"""Inspect CapCut projects and extract a reusable skill template + quantitative style analysis.

Usage:
  python learn-capcut.py --list "<capcut_drafts_dir>"
  python learn-capcut.py --learn --project-dir "<project_dir>" [--project-dir "<another>"] --out-dir "<skill_dir>" --skill-id "<id>"
"""
import argparse
import copy
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile

from style_profile import (
    PX_PER_SIZE, build_profile, draft_events, index_materials, sound_key, resolve_media_path, rgb_to_hex, rules_markdown, to_px_size, to_px_xy,
    walk_segments,
)

sys.stdout.reconfigure(encoding="utf-8")

_DEFAULT_SHARED_DIR = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "shared"))


ADJUST_TYPES = {
    "brightness", "contrast", "saturation", "temperature", "tone", "sharpen", "shadow", "highlight", "white", "black",
    "clear", "light_sensation", "fade", "vignetting", "particle", "filter",
}


def _shared_assets_dir():
    env_dir = os.environ.get("SHARED_ASSETS_DIR", "").strip()
    if env_dir and os.path.isdir(env_dir):
        return os.path.abspath(env_dir)
    return _DEFAULT_SHARED_DIR if os.path.isdir(_DEFAULT_SHARED_DIR) else ""


def _file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _index_shared_audio(kind):
    """Map sha256 -> relative path (e.g. 'sfx/bltk/bonk.mp3') for existing shared audio files."""
    shared_root = _shared_assets_dir()
    if not shared_root:
        return {}
    sub_dir = os.path.join(shared_root, kind)
    if not os.path.isdir(sub_dir):
        return {}
    index = {}
    for root, _, files in os.walk(sub_dir):
        for fname in sorted(files):
            full = os.path.join(root, fname)
            try:
                if os.path.getsize(full) > 0:
                    rel = os.path.relpath(full, shared_root).replace("\\", "/")
                    index.setdefault(_file_sha256(full), rel)
            except OSError:
                pass
    return index

BASIC_EXTRAS = (
    "canvases",
    "speeds",
    "placeholder_infos",
    "sound_channel_mappings",
    "material_colors",
    "vocal_separations",
)


def find_draft_json(project_dir):
    # CapCut on macOS uses draft_info.json; Windows uses draft_content.json.
    names = ("draft_info.json", "draft_content.json") if sys.platform == "darwin" else ("draft_content.json", "draft_info.json")
    # Either copy can be stale (macOS CapCut may only update draft_info.json): newest wins, platform order breaks ties.
    found = [os.path.join(project_dir, n) for n in names if os.path.isfile(os.path.join(project_dir, n))]
    return max(found, key=os.path.getmtime) if found else os.path.join(project_dir, names[0])


def read_draft_json(draft_file):
    if not os.path.exists(draft_file):
        raise ValueError(f"Không tìm thấy draft_content.json / draft_info.json tại: {os.path.dirname(draft_file)}")
    with open(draft_file, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()
    stripped = raw.lstrip()
    if not stripped.startswith("{"):
        raise ValueError(
            "Project này đã bị CapCut mã hoá (file draft JSON không phải JSON thuần). "
            "Hãy dùng bản sao chưa mã hoá hoặc mở project bằng phiên bản CapCut chưa bật mã hoá."
        )
    return json.loads(raw)


def list_projects(drafts_root):
    if not drafts_root or not os.path.isdir(drafts_root):
        return []
    projects = []
    meta_file = os.path.join(drafts_root, "root_meta_info.json")
    seen_dirs = set()

    def inspect_project(name, folder, tm_duration=0, tm_modified=0):
        norm = os.path.normpath(folder)
        if norm in seen_dirs or not os.path.isdir(folder):
            return
        draft_file = find_draft_json(folder)
        if not os.path.isfile(draft_file):
            return
        seen_dirs.add(norm)
        encrypted = False
        duration_s = round((tm_duration or 0) / 1e6, 2)
        width = 0
        height = 0
        fps = 0
        try:
            with open(draft_file, "r", encoding="utf-8", errors="replace") as f:
                head = f.read(64).lstrip()
            if not head.startswith("{"):
                encrypted = True
            else:
                with open(draft_file, "r", encoding="utf-8") as f:
                    d = json.load(f)
                duration_s = round((d.get("duration") or tm_duration or 0) / 1e6, 2)
                cc = d.get("canvas_config") or {}
                width = cc.get("width") or 0
                height = cc.get("height") or 0
                fps = d.get("fps") or 0
        except Exception:
            encrypted = True
        mtime_ms = int(os.path.getmtime(draft_file) * 1000)
        projects.append({
            "name": name,
            "path": folder,
            "durationSeconds": duration_s,
            "width": width,
            "height": height,
            "fps": fps,
            "encrypted": encrypted,
            "modifiedMs": max(mtime_ms, int((tm_modified or 0) / 1000)),
        })

    if os.path.isfile(meta_file):
        try:
            with open(meta_file, "r", encoding="utf-8") as f:
                meta = json.load(f)
            for entry in meta.get("all_draft_store", []):
                folder = entry.get("draft_fold_path") or ""
                if not os.path.isdir(folder):
                    candidate = os.path.join(drafts_root, entry.get("draft_name", ""))
                    if os.path.isdir(candidate):
                        folder = candidate
                inspect_project(
                    entry.get("draft_name") or os.path.basename(folder),
                    folder,
                    entry.get("tm_duration", 0),
                    entry.get("tm_draft_modified", 0),
                )
        except Exception:
            pass

    for entry in os.scandir(drafts_root):
        if entry.is_dir():
            inspect_project(entry.name, entry.path)

    projects.sort(key=lambda p: p["modifiedMs"], reverse=True)
    return projects


def collect_extras(idx, seg, kinds):
    out = []
    for ref in seg.get("extra_material_refs", []):
        if ref in idx and idx[ref][0] in kinds:
            out.append((idx[ref][0], copy.deepcopy(idx[ref][1])))
    return out


def neutralize_voice_separation(obj):
    if isinstance(obj, dict):
        if obj.get("type") == "vocal_separation":
            obj.update(
                choice=0,
                enter_from="",
                final_algorithm="",
                production_path="",
                removed_sounds=[],
                time_range=None,
            )
        for v in obj.values():
            neutralize_voice_separation(v)
    elif isinstance(obj, list):
        for v in obj:
            neutralize_voice_separation(v)


def sanitize_effect_paths(tpl):
    """Strip non-existent OS-specific cache paths from extracted animations, transitions, and grade."""
    def _clean(node):
        if isinstance(node, dict):
            p = node.get("path")
            if isinstance(p, str) and p and not os.path.exists(p):
                node["path"] = ""
            for v in node.values():
                _clean(v)
        elif isinstance(node, list):
            for v in node:
                _clean(v)

    for section in ("anim", "trans", "grade", "effect"):
        if section in tpl:
            _clean(tpl[section])


_FONT_INDEX = None


def _norm_font_stem(name):
    return re.sub(r"[^a-z0-9]+", "", os.path.splitext(os.path.basename(name))[0].lower())


def _local_font_index():
    global _FONT_INDEX
    if _FONT_INDEX is not None:
        return _FONT_INDEX
    exact = {}
    norm = {}
    search_dirs = []
    env_dirs = os.environ.get("CAPCUT_FONT_DIRS", "")
    if env_dirs:
        search_dirs.extend(p for p in env_dirs.split(os.pathsep) if p)
    app_skills = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "skills"))
    if os.path.isdir(app_skills):
        for entry in os.scandir(app_skills):
            fdir = os.path.join(entry.path, "assets", "fonts")
            if entry.is_dir() and os.path.isdir(fdir):
                search_dirs.append(fdir)
    if sys.platform == "win32":
        win_dir = os.environ.get("WINDIR") or r"C:\Windows"
        search_dirs.append(os.path.join(win_dir, "Fonts"))
        local_app = os.environ.get("LOCALAPPDATA", "")
        if local_app:
            search_dirs.append(os.path.join(local_app, "Microsoft", "Windows", "Fonts"))
    elif sys.platform == "darwin":
        search_dirs.extend(["/Library/Fonts", "/System/Library/Fonts", os.path.expanduser("~/Library/Fonts")])
    else:
        search_dirs.extend(["/usr/share/fonts", os.path.expanduser("~/.local/share/fonts")])

    for root in search_dirs:
        if not root or not os.path.isdir(root):
            continue
        for cur, _, files in os.walk(root):
            for fname in files:
                if not fname.lower().endswith((".ttf", ".otf")):
                    continue
                full = os.path.join(cur, fname)
                exact.setdefault(fname.lower(), full)
                stem = _norm_font_stem(fname)
                if stem:
                    norm.setdefault(stem, full)
    _FONT_INDEX = (exact, norm)
    return _FONT_INDEX


def find_fallback_font(raw_font_path):
    if not raw_font_path:
        return None
    base = os.path.basename(raw_font_path.replace("\\", "/"))
    if not base:
        return None
    exact, norm = _local_font_index()
    hit = exact.get(base.lower())
    if hit and os.path.isfile(hit):
        return hit
    stem = _norm_font_stem(base)
    if stem and stem != "font":
        hit = norm.get(stem)
        if hit and os.path.isfile(hit):
            return hit
    return None


def inspect_image_alpha(path):
    try:
        from PIL import Image
        with Image.open(path) as im:
            return im.mode in ("RGBA", "LA", "PA") or ("transparency" in im.info)
    except Exception:
        return None


def safe_asset_name(src_path, used_names, forced_ext=None, fallback_stem="asset"):
    base = os.path.basename(src_path)
    stem, ext = os.path.splitext(base)
    if forced_ext:
        ext = forced_ext
    stem_clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", stem).strip("_") or fallback_stem
    ext_clean = re.sub(r"[^a-zA-Z0-9.]+", "", ext)
    name = f"{stem_clean}{ext_clean}"
    n = 2
    while name in used_names:
        name = f"{stem_clean}_{n}{ext_clean}"
        n += 1
    used_names.add(name)
    return name


def detect_font_ext(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".ttf", ".otf"):
        return ext
    try:
        with open(path, "rb") as f:
            head = f.read(4)
        if head in (b"\x00\x01\x00\x00", b"true", b"typ1"):
            return ".ttf"
        if head == b"OTTO":
            return ".otf"
    except OSError:
        pass
    return None


def detect_audio_ext(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"):
        return ext
    try:
        with open(path, "rb") as f:
            head = f.read(12)
        if head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
            return ".mp3"
        if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
            return ".wav"
        if head[4:8] == b"ftyp":
            return ".m4a"
        if head.startswith(b"OggS"):
            return ".ogg"
        if head.startswith(b"fLaC"):
            return ".flac"
    except OSError:
        pass
    return ".mp3"


def expand_video_track_durs(draft_obj, track, start_offset_us=0, acc=None):
    """Expand compound clips inside a video track to measure actual cutting rhythm."""
    if acc is None:
        acc = []
    idx = index_materials(draft_obj)
    for s in sorted(track.get("segments", []), key=lambda g: g.get("target_timerange", {}).get("start", 0)):
        if s.get("visible", True) is False:
            continue
        tr = s.get("target_timerange", {})
        dur_us = tr.get("duration", 0)
        seg_start = start_offset_us + tr.get("start", 0)
        kind, mat = idx.get(s.get("material_id"), ("", {}))
        if kind == "drafts" and isinstance(mat.get("draft"), dict):
            sub_d = mat["draft"]
            sub_video_tracks = [st for st in sub_d.get("tracks", []) if st.get("type") == "video"]
            if sub_video_tracks:
                expand_video_track_durs(sub_d, sub_video_tracks[0], seg_start, acc)
                continue
        if dur_us > 0:
            acc.append(round(dur_us / 1e6, 2))
    return acc


def build_reference_sheet(video_path, timeline_clips, refs_dir):
    if not shutil.which("ffmpeg"):
        return ""
    sheet_out = os.path.join(refs_dir, "reference_sheet.jpg")

    if video_path and os.path.isfile(video_path):
        dur = 0.0
        try:
            res = subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video_path],
                capture_output=True, text=True, timeout=15,
            )
            dur = float((res.stdout or "0").strip() or 0)
        except Exception:
            dur = 0.0
        fps_expr = f"fps=16/{max(4.0, dur):.2f}" if dur > 0 else "fps=1/2"
        try:
            subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-y", "-i", video_path,
                    "-vf", f"{fps_expr},scale=480:-2,tile=4x4",
                    "-frames:v", "1", sheet_out,
                ],
                check=True,
                timeout=60,
            )
            if os.path.isfile(sheet_out):
                return sheet_out
        except Exception:
            pass

    # Fallback: sample frames directly from timeline source clips when no rendered MP4 was given.
    if not timeline_clips:
        return ""
    timeline_clips.sort(key=lambda item: item[0])
    max_frames = 12
    if len(timeline_clips) > max_frames:
        step = len(timeline_clips) / max_frames
        picks = [timeline_clips[int(i * step)] for i in range(max_frames)]
    else:
        picks = timeline_clips

    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        return ""

    with tempfile.TemporaryDirectory() as tmp:
        tiles = []
        for idx, (at_s, src_file, src_s) in enumerate(picks):
            frame_jpg = os.path.join(tmp, f"{idx:02d}.jpg")
            try:
                subprocess.run(
                    [
                        "ffmpeg", "-v", "error", "-y", "-ss", f"{max(0.0, src_s):.2f}",
                        "-i", src_file, "-frames:v", "1", "-vf", "scale=360:-2", frame_jpg,
                    ],
                    check=True,
                    timeout=15,
                )
                if os.path.isfile(frame_jpg):
                    im = Image.open(frame_jpg).convert("RGB")
                    dr = ImageDraw.Draw(im)
                    try:
                        font = ImageFont.truetype("arial.ttf", 20)
                    except Exception:
                        font = ImageFont.load_default()
                    dr.rectangle((0, 0, 82, 26), fill="black")
                    dr.text((4, 2), f"{at_s:.1f}s", fill="yellow", font=font)
                    tiles.append(im)
            except Exception:
                continue
        if not tiles:
            return ""
        cols = 4
        rows = (len(tiles) + cols - 1) // cols
        tw = max(t.width for t in tiles)
        th = max(t.height for t in tiles)
        sheet = Image.new("RGB", (cols * tw, rows * th), "#111111")
        for i, im in enumerate(tiles):
            sheet.paste(im, ((i % cols) * tw, (i // cols) * th))
        sheet.save(sheet_out, quality=85)
        return sheet_out if os.path.isfile(sheet_out) else ""


def learn_project(project_dirs, out_dir, skill_id, label="", hint="", video_path="", notes="", fixed_rules="",
                  whisper_model="", enabled=False, learned_hash=""):
    """Learn one style from one or more CapCut projects: assets and template from all, rules from what they share."""
    project_dirs = [project_dirs] if isinstance(project_dirs, str) else list(project_dirs)
    drafts = [(os.path.basename(os.path.normpath(p)), p, read_draft_json(find_draft_json(p))) for p in project_dirs]
    d = drafts[0][2]

    assets_dir = os.path.join(out_dir, "assets")
    el_dir = os.path.join(assets_dir, "el")
    fonts_dir = os.path.join(assets_dir, "fonts")
    music_dir = os.path.join(assets_dir, "music")
    sfx_dir = os.path.join(assets_dir, "sfx")
    refs_dir = os.path.join(out_dir, "references")
    for folder in (el_dir, fonts_dir, music_dir, sfx_dir, refs_dir):
        os.makedirs(folder, exist_ok=True)

    cc = d.get("canvas_config") or {}
    canvas_w = int(cc.get("width") or 1080)
    canvas_h = int(cc.get("height") or 1920)
    fps = float(d.get("fps") or 30.0)
    duration_s = round(sum((dd.get("duration") or 0) for _, _, dd in drafts) / 1e6, 2)

    tpl = {"anim": {}, "trans": {}, "sfx": {}, "grade": {}, "effect": {}}
    sfx_rename = {}  # draft SFX path -> name of the file the skill copied it to, so the style check compares like with like
    copied_el = {}
    el_usage = {}
    copied_fonts = {}
    copied_music = {}
    copied_sfx = {}
    shared_fonts_index = _index_shared_audio("fonts")
    shared_music_index = _index_shared_audio("music")
    shared_sfx_index = _index_shared_audio("sfx")
    used_el_names = set()
    used_font_names = set()
    used_music_names = set()
    used_sfx_names = set()

    video_tracks_summary = []
    main_cuts_dur = []
    overlay_durs = []
    text_samples = []
    text_style_buckets = {}
    fonts_used = {}
    anim_counts = {}
    trans_counts = {}
    kf_props = {}
    effect_counts = {}
    sticker_names = {}
    text_template_count = 0
    hidden_text_count = 0
    mask_count = 0
    audio_stats = {"music": [], "sfx": [], "voice": []}
    timeline_clips = []
    compound_count = sum(len(dd.get("materials", {}).get("drafts", [])) for _, _, dd in drafts)

    for _, project_dir, d in drafts:
        # Voice-over, music and SFX all come as "extract_music"/"sound"; their use on the timeline tells them apart.
        audio_roles = {(e.get("file") or e.get("name")): e["k"] for e in draft_events(d, project_dir)[0] if e["k"] in ("voice", "music", "sfx")}
        for t in d.get("materials", {}).get("transitions", []):
            name = t.get("name")
            if name:
                tpl["trans"].setdefault(name, copy.deepcopy(t))

        seen_main = False
        for track_idx, t in enumerate(d.get("tracks", [])):
            if t.get("type") == "video":
                segs = sorted(
                    (s for s in t.get("segments", []) if s.get("visible", True) is not False),
                    key=lambda s: s.get("target_timerange", {}).get("start", 0),
                )
                durs = [round(s.get("target_timerange", {}).get("duration", 0) / 1e6, 2) for s in segs]
                expanded_durs = expand_video_track_durs(d, t)
                is_main_track = (not seen_main and t.get("flag", 0) == 0) or (not seen_main and track_idx == 0)
                video_tracks_summary.append({
                    "trackIndex": track_idx,
                    "flag": t.get("flag", 0),
                    "segmentCount": len(segs),
                    "effectiveSegmentCount": len(expanded_durs),
                    "totalDurationS": round(sum(durs), 2),
                    "isMain": is_main_track,
                })
                if is_main_track:
                    seen_main = True
                    main_cuts_dur = expanded_durs
                else:
                    overlay_durs.extend(expanded_durs)

        for cur_d, t, s, depth, _ in walk_segments(d, include_hidden=True):
            if s.get("visible", True) is False:
                idx_h = index_materials(cur_d)
                if idx_h.get(s.get("material_id"), ("", {}))[0] == "texts":
                    hidden_text_count += 1

        for cur_d, t, s, depth, abs_start_us in walk_segments(d):
            idx = index_materials(cur_d)
            kind, mat = idx.get(s.get("material_id"), ("", {}))
            tr = s.get("target_timerange", {})
            seg_at_s = round(max(0, abs_start_us) / 1e6, 2)

            for kf in s.get("common_keyframes", []):
                prop = kf.get("property_type")
                if prop:
                    kf_props[prop] = kf_props.get(prop, 0) + 1

            seg_in_anims = []
            seg_out_anims = []
            seg_loop_anims = []
            seg_has_mask = False
            for ref in s.get("extra_material_refs", []):
                ek, ex = idx.get(ref, ("", {}))
                if ek == "material_animations":
                    for a in ex.get("animations", []):
                        aname = a.get("name")
                        if aname and (kind == "texts" or a.get("material_type") != "video"):
                            anim_counts[aname] = anim_counts.get(aname, 0) + 1
                            atype = a.get("type", "in")
                            if atype == "out":
                                seg_out_anims.append(aname)
                            elif atype == "loop":
                                seg_loop_anims.append(aname)
                            else:
                                seg_in_anims.append(aname)
                            if aname not in tpl["anim"]:
                                rec = copy.deepcopy(ex)
                                rec["animations"] = [copy.deepcopy(a)]
                                tpl["anim"][aname] = rec
                elif ek == "transitions":
                    tname = ex.get("name")
                    if tname:
                        trans_counts[tname] = trans_counts.get(tname, 0) + 1
                        tpl["trans"].setdefault(tname, copy.deepcopy(ex))
                elif ek == "common_mask":
                    mask_count += 1
                    seg_has_mask = True
                elif ek == "effects":
                    etype = ex.get("type")
                    ename = ex.get("name") or etype
                    if ename:
                        effect_counts[ename] = effect_counts.get(ename, 0) + 1
                    # The whole Adjust layer and filters; never beauty (face_*, figure, makeup), which the system leaves out.
                    if etype in ADJUST_TYPES and isinstance(ex.get("value"), (int, float)):
                        tpl["grade"].setdefault(etype, copy.deepcopy(ex))

            if kind == "video_effects":
                if mat.get("name"):
                    tpl["effect"].setdefault(mat["name"], {"mat": copy.deepcopy(mat), "seg": copy.deepcopy(s)})
                continue

            if kind == "stickers":
                sname = mat.get("name") or mat.get("sticker_id") or "sticker"
                sticker_names[sname] = sticker_names.get(sname, 0) + 1
                continue

            if kind == "text_templates":
                text_template_count += 1
                continue

            if kind == "videos":
                mtype = mat.get("type", "video")
                if mtype == "photo":
                    if "photo_seg" not in tpl:
                        tpl["photo_seg"] = copy.deepcopy(s)
                        tpl["photo_mat"] = copy.deepcopy(mat)
                        tpl["photo_extras"] = collect_extras(idx, s, BASIC_EXTRAS)
                    src_file = resolve_media_path(mat.get("path"), project_dir)
                    asset_rel = copied_el.get(src_file) if src_file else None
                    if src_file and not asset_rel and len(copied_el) < 40:
                        try:
                            if os.path.getsize(src_file) <= 25 * 1024 * 1024:
                                aname = safe_asset_name(src_file, used_el_names)
                                shutil.copy2(src_file, os.path.join(el_dir, aname))
                                asset_rel = f"assets/el/{aname}"
                                copied_el[src_file] = asset_rel
                        except OSError:
                            pass
                    if asset_rel:
                        tf = (s.get("clip") or {}).get("transform") or {}
                        sc = (s.get("clip") or {}).get("scale") or {}
                        x_px, y_px = to_px_xy(tf.get("x", 0.0), tf.get("y", 0.0), canvas_w, canvas_h)
                        mw = int(mat.get("width") or 0)
                        mh = int(mat.get("height") or 0)
                        fit = min(canvas_w / mw, canvas_h / mh) if mw and mh else 1.0
                        disp_w = round(mw * fit * float(sc.get("x", 1.0))) if mw else None
                        dur_s_item = round(tr.get("duration", 0) / 1e6, 2)
                        has_alpha = inspect_image_alpha(os.path.join(out_dir, asset_rel))
                        rec = el_usage.setdefault(asset_rel, {
                            "path": asset_rel,
                            "count": 0,
                            "totalDurS": 0.0,
                            "xPx": x_px,
                            "yPx": y_px,
                            "widthPx": disp_w,
                            "hasAlpha": has_alpha,
                            "hasMask": seg_has_mask,
                        })
                        rec["count"] += 1
                        rec["totalDurS"] = round(rec["totalDurS"] + dur_s_item, 2)
                        if seg_has_mask:
                            rec["hasMask"] = True
                else:
                    src_file = resolve_media_path(mat.get("path"), project_dir)
                    if src_file:
                        sr = s.get("source_timerange") or {}
                        timeline_clips.append((
                            seg_at_s,
                            src_file,
                            round(sr.get("start", 0) / 1e6, 2),
                        ))
                    if "video_seg" not in tpl:
                        seg_copy = copy.deepcopy(s)
                        seg_copy.pop("common_keyframes", None)
                        mat_copy = copy.deepcopy(mat)
                        mat_copy.pop("common_keyframes", None)
                        tpl["video_seg"] = seg_copy
                        tpl["video_mat"] = mat_copy
                        tpl["video_extras"] = collect_extras(idx, s, BASIC_EXTRAS)

            elif kind == "texts":
                if "text_seg" not in tpl:
                    tpl["text_seg"] = copy.deepcopy(s)
                    tpl["text_mat"] = copy.deepcopy(mat)
                    tpl["text_extras"] = collect_extras(
                        idx,
                        s,
                        ("sound_channel_mappings", "placeholder_infos", "speeds", "vocal_separations", "material_colors"),
                    )
                try:
                    content = json.loads(mat.get("content") or "{}")
                except Exception:
                    content = {}
                txt = (content.get("text") or "").strip()
                styles = content.get("styles") or []
                st0 = styles[0] if styles else {}
                font_path = (st0.get("font") or {}).get("path") or mat.get("font_path") or ""
                font_size = st0.get("size") or mat.get("font_size") or 0
                fill_rgb = (((st0.get("fill") or {}).get("content") or {}).get("solid") or {}).get("color") or []
                hex_color = rgb_to_hex(fill_rgb, mat.get("text_color") or "#FFFFFF")

                resolved_font = (resolve_media_path(font_path, project_dir) or find_fallback_font(font_path)) if font_path else None
                copied_font_rel = None
                if resolved_font:
                    if resolved_font in copied_fonts:
                        copied_font_rel = copied_fonts[resolved_font]
                    else:
                        fext = detect_font_ext(resolved_font)
                        if fext:
                            try:
                                shared_rel = shared_fonts_index.get(_file_sha256(resolved_font))
                                if shared_rel:
                                    copied_font_rel = f"shared/{shared_rel}"
                                else:
                                    fname = safe_asset_name(resolved_font, used_font_names, forced_ext=fext)
                                    shutil.copy2(resolved_font, os.path.join(fonts_dir, fname))
                                    copied_font_rel = f"assets/fonts/{fname}"
                                copied_fonts[resolved_font] = copied_font_rel
                            except OSError:
                                pass

                if font_path:
                    f_info = fonts_used.setdefault(font_path, {
                        "path": font_path,
                        "name": os.path.basename(font_path.replace("\\", "/")),
                        "exists": bool(resolved_font),
                        "copiedPath": copied_font_rel,
                        "count": 0,
                        "sizes": [],
                    })
                    f_info["count"] += 1
                    if font_size:
                        f_info["sizes"].append(round(float(font_size), 2))

                if txt:
                    tf = (s.get("clip") or {}).get("transform") or {}
                    sc = (s.get("clip") or {}).get("scale") or {}
                    scale_x = round(float(sc.get("x", 1.0)), 2)
                    size_px = to_px_size(font_size) if font_size else None
                    eff_size_px = round(size_px * scale_x, 1) if size_px else None
                    x_px, y_px = to_px_xy(tf.get("x", 0.0), tf.get("y", 0.0), canvas_w, canvas_h)
                    has_bg = bool((mat.get("background_style", 0) > 0 or mat.get("background_color")) and mat.get("background_alpha", 0) > 0)
                    bg_color = mat.get("background_color") or ""
                    bg_alpha = round(float(mat.get("background_alpha", 0.0)), 2) if has_bg else 0.0
                    align_val = {0: "left", 1: "center", 2: "right"}.get(mat.get("alignment", 1), "center")
                    strokes = st0.get("strokes") or []
                    stroke_info = None
                    if strokes:
                        scol = (((strokes[0].get("content") or {}).get("solid") or {}).get("color")) or []
                        stroke_info = {"color": rgb_to_hex(scol, "#000000"), "width": round(float(strokes[0].get("width", 0.07)), 3)}

                    run_summaries = []
                    if len(styles) > 1:
                        for st in styles[:8]:
                            rng = st.get("range") or [0, 0]
                            part = txt[rng[0]:rng[1]]
                            if not part:
                                continue
                            s_rgb = (((st.get("fill") or {}).get("content") or {}).get("solid") or {}).get("color") or []
                            s_font = (st.get("font") or {}).get("path") or font_path
                            run_summaries.append({
                                "text": part[:40],
                                "color": rgb_to_hex(s_rgb, hex_color),
                                "sizePx": to_px_size(st.get("size") or font_size) if (st.get("size") or font_size) else None,
                                "font": os.path.basename(s_font) if s_font else "",
                            })

                    sample = {
                        "text": txt[:120],
                        "atS": seg_at_s,
                        "durS": round(tr.get("duration", 0) / 1e6, 2),
                        "font": os.path.basename(font_path) if font_path else "",
                        "copiedFont": copied_font_rel,
                        "size": round(float(font_size), 2) if font_size else None,
                        "sizePx": size_px,
                        "effectiveSizePx": eff_size_px,
                        "color": hex_color,
                        "x": round(float(tf.get("x", 0.0)), 3),
                        "y": round(float(tf.get("y", 0.0)), 3),
                        "xPx": x_px,
                        "yPx": y_px,
                        "scale": scale_x,
                        "align": align_val,
                        "hasBg": has_bg,
                        "bgColor": bg_color,
                        "bgAlpha": bg_alpha,
                        "shadowAlpha": round(float(mat.get("shadow_alpha", 0.0)), 2) if mat.get("has_shadow") else 0.0,
                        "letterSpacing": round(float(mat.get("letter_spacing", 0.0)), 3),
                        "stroke": stroke_info,
                        "in": seg_in_anims[0] if seg_in_anims else None,
                        "out": seg_out_anims[0] if seg_out_anims else None,
                        "loop": seg_loop_anims[0] if seg_loop_anims else None,
                    }
                    if run_summaries:
                        sample["runs"] = run_summaries
                    if len(text_samples) < 120:
                        text_samples.append(sample)

                    bkey = (
                        os.path.basename(font_path) if font_path else "(mặc định CapCut)",
                        copied_font_rel or "",
                        round(eff_size_px or 0, -1),
                        hex_color,
                        has_bg,
                        align_val,
                    )
                    bucket = text_style_buckets.setdefault(bkey, {
                        "font": bkey[0],
                        "copiedFont": copied_font_rel,
                        "approxSizePx": eff_size_px,
                        "color": hex_color,
                        "hasBg": has_bg,
                        "bgColor": bg_color,
                        "bgAlpha": bg_alpha,
                        "align": align_val,
                        "count": 0,
                        "yPxList": [],
                        "inAnims": {},
                        "outAnims": {},
                        "loopAnims": {},
                        "examples": [],
                    })
                    bucket["count"] += 1
                    bucket["yPxList"].append(y_px)
                    for a in seg_in_anims:
                        bucket["inAnims"][a] = bucket["inAnims"].get(a, 0) + 1
                    for a in seg_out_anims:
                        bucket["outAnims"][a] = bucket["outAnims"].get(a, 0) + 1
                    for a in seg_loop_anims:
                        bucket["loopAnims"][a] = bucket["loopAnims"].get(a, 0) + 1
                    if len(bucket["examples"]) < 4:
                        bucket["examples"].append(txt[:50])

            elif kind == "audios":
                mname = (mat.get("name") or os.path.basename(mat.get("path") or "")).split("##")[0]
                mtype = mat.get("type", "sound")
                vol = round(float(s.get("volume", 1.0)), 2)
                raw_audio_path = mat.get("path") or ""
                resolved_audio = resolve_media_path(raw_audio_path, project_dir)
                role = audio_roles.get(raw_audio_path or mat.get("name") or "", "sfx")
                if role == "voice":
                    audio_stats["voice"].append(vol)
                    tpl.setdefault("voice_seg", copy.deepcopy(s))
                elif role == "music":
                    copied_m_rel = copied_music.get(resolved_audio) if resolved_audio else None
                    if resolved_audio and not copied_m_rel:
                        try:
                            if os.path.getsize(resolved_audio) <= 50 * 1024 * 1024:
                                shared_rel = shared_music_index.get(_file_sha256(resolved_audio))
                                if shared_rel:
                                    copied_m_rel = f"shared/{shared_rel}"
                                else:
                                    mext = detect_audio_ext(resolved_audio)
                                    mfile = safe_asset_name(resolved_audio, used_music_names, forced_ext=mext, fallback_stem="bgm")
                                    shutil.copy2(resolved_audio, os.path.join(music_dir, mfile))
                                    copied_m_rel = f"assets/music/{mfile}"
                                copied_music[resolved_audio] = copied_m_rel
                        except OSError:
                            pass
                    audio_stats["music"].append({
                        "name": mname,
                        "volume": vol,
                        "atS": seg_at_s,
                        "durS": round(tr.get("duration", 0) / 1e6, 2),
                        "copiedPath": copied_m_rel,
                    })
                    if "music" not in tpl:
                        tpl["music"] = {
                            "seg": copy.deepcopy(s),
                            "mat": copy.deepcopy(mat),
                            "assetPath": copied_m_rel,
                            "extras": collect_extras(
                                idx,
                                s,
                                ("sound_channel_mappings", "speeds", "beats", "loudnesses", "vocal_separations", "placeholder_infos"),
                            ),
                        }
                else:
                    copied_s_rel = copied_sfx.get(resolved_audio) if resolved_audio else None
                    stored_path = raw_audio_path
                    if resolved_audio and not copied_s_rel and len(copied_sfx) < 60:
                        try:
                            if os.path.getsize(resolved_audio) <= 15 * 1024 * 1024:
                                shared_rel = shared_sfx_index.get(_file_sha256(resolved_audio))
                                if shared_rel:
                                    copied_s_rel = f"shared/{shared_rel}"
                                else:
                                    sext = detect_audio_ext(resolved_audio)
                                    sname = safe_asset_name(resolved_audio, used_sfx_names, forced_ext=sext, fallback_stem="sfx")
                                    shutil.copy2(resolved_audio, os.path.join(sfx_dir, sname))
                                    copied_s_rel = f"assets/sfx/{sname}"
                                copied_sfx[resolved_audio] = copied_s_rel
                        except OSError:
                            pass
                    if copied_s_rel:
                        sfx_rename[raw_audio_path] = sound_key(copied_s_rel)
                    if copied_s_rel:
                        if copied_s_rel.startswith("shared/"):
                            stored_path = f"SHARED:{copied_s_rel[7:]}"
                        else:
                            stored_path = f"ASSET:{copied_s_rel[7:]}"  # strip leading assets/
                    audio_stats["sfx"].append({"name": mname, "volume": vol, "copiedPath": copied_s_rel})
                    if mname:
                        tpl["sfx"].setdefault(
                            mname,
                            {
                                "path": stored_path,
                                "assetPath": copied_s_rel,
                                "dur": round((s.get("source_timerange") or s.get("target_timerange") or {}).get("duration", 0) / 1e6, 3),
                                "kind": mtype,
                                "volume": vol,
                            },
                        )
                    tpl.setdefault(
                        "sfx_proto",
                        {
                            "seg": copy.deepcopy(s),
                            "mat": copy.deepcopy(mat),
                            "extras": collect_extras(
                                idx,
                                s,
                                ("sound_channel_mappings", "speeds", "beats", "loudnesses", "vocal_separations", "placeholder_infos"),
                            ),
                        },
                    )

    neutralize_voice_separation(tpl)
    sanitize_effect_paths(tpl)
    with open(os.path.join(assets_dir, "tpl.json"), "w", encoding="utf-8") as f:
        json.dump(tpl, f, ensure_ascii=False, indent=2)

    for info in fonts_used.values():
        sizes = info.pop("sizes", [])
        info["sizeMin"] = min(sizes) if sizes else None
        info["sizeMax"] = max(sizes) if sizes else None
        info["sizeMinPx"] = to_px_size(info["sizeMin"]) if info["sizeMin"] else None
        info["sizeMaxPx"] = to_px_size(info["sizeMax"]) if info["sizeMax"] else None

    text_style_groups = []
    for b in sorted(text_style_buckets.values(), key=lambda item: -item["count"]):
        y_avg = round(statistics.mean(b.pop("yPxList")))
        size_est = b["approxSizePx"] or 0
        if b["count"] >= 4 and y_avg >= canvas_h * 0.58 and size_est <= 115:
            role_guess = "subtitle (phụ đề)"
        elif size_est >= 90 or b["inAnims"] or b["loopAnims"]:
            role_guess = "title / keyword (tiêu đề / từ khoá nhấn)"
        else:
            role_guess = "supporting (chữ phụ / nhãn)"
        b["yPxAvg"] = y_avg
        b["roleGuess"] = role_guess
        b["inAnims"] = sorted(b["inAnims"].items(), key=lambda kv: -kv[1])
        b["outAnims"] = sorted(b["outAnims"].items(), key=lambda kv: -kv[1])
        b["loopAnims"] = sorted(b["loopAnims"].items(), key=lambda kv: -kv[1])
        text_style_groups.append(b)

    elements_info = []
    for rec in sorted(el_usage.values(), key=lambda item: (-item["totalDurS"], -item["count"])):
        is_logo = duration_s > 0 and rec["totalDurS"] >= duration_s * 0.5 and rec["yPx"] <= canvas_h * 0.35
        rec["roleGuess"] = "logo / watermark (gần suốt video)" if is_logo else "overlay / sticker"
        elements_info.append(rec)

    sheet_path = build_reference_sheet(video_path, timeline_clips, refs_dir)

    text_samples.sort(key=lambda item: item["atS"])

    profile = build_profile(drafts, whisper_model or None, rename=sfx_rename)
    tpl["motion"] = profile["motions"]
    with open(os.path.join(assets_dir, "tpl.json"), "w", encoding="utf-8") as f:
        json.dump(tpl, f, ensure_ascii=False, indent=2)
    with open(os.path.join(refs_dir, "style_profile.json"), "w", encoding="utf-8") as f:
        json.dump(profile, f, ensure_ascii=False, indent=1)

    analysis = {
        "projectName": ", ".join(name for name, _, _ in drafts),
        "projectDir": project_dirs[0],
        "projectDirs": project_dirs,
        "styleSamples": [{"name": s["name"], "score": s["score"], "speechSource": s["speechSource"]} for s in profile["samples"]],
        "canvas": {"width": canvas_w, "height": canvas_h, "fps": fps, "durationSeconds": duration_s},
        "hasCompoundClips": compound_count > 0,
        "compoundClipCount": compound_count,
        "hiddenTextCount": hidden_text_count,
        "videoTracks": video_tracks_summary,
        "cutting": {
            "mainSegments": len(main_cuts_dur),
            "avgShotS": round(statistics.mean(main_cuts_dur), 2) if main_cuts_dur else 0,
            "minShotS": min(main_cuts_dur) if main_cuts_dur else 0,
            "maxShotS": max(main_cuts_dur) if main_cuts_dur else 0,
            "overlaySegments": len(overlay_durs),
            "avgOverlayS": round(statistics.mean(overlay_durs), 2) if overlay_durs else 0,
        },
        "fonts": list(fonts_used.values()),
        "copiedFonts": sorted(set(copied_fonts.values())),
        "textStyleGroups": text_style_groups,
        "animations": sorted(anim_counts.items(), key=lambda kv: -kv[1]),
        "transitions": sorted(trans_counts.items(), key=lambda kv: -kv[1]),
        "keyframes": kf_props,
        "effects": sorted(effect_counts.items(), key=lambda kv: -kv[1]),
        "stickers": sorted(sticker_names.items(), key=lambda kv: -kv[1]),
        "textTemplateCount": text_template_count,
        "maskCount": mask_count,
        "grade": {k: round(float(v.get("value")), 3) for k, v in tpl.get("grade", {}).items() if isinstance(v, dict) and v.get("value") is not None},
        "copiedElements": list(copied_el.values()),
        "elementsInfo": elements_info,
        "copiedMusic": sorted(set(copied_music.values())),
        "music": audio_stats["music"][:5],
        "copiedSfx": sorted(set(copied_sfx.values())),
        "sfxNames": sorted(tpl["sfx"].keys()),
        "sfxDetails": tpl["sfx"],
        "sfxCount": len(audio_stats["sfx"]),
        "textSamples": text_samples[:30],
        "referenceSheet": sheet_path,
    }
    analysis_file = os.path.join(refs_dir, "draft_analysis.json")
    with open(analysis_file, "w", encoding="utf-8") as f:
        json.dump(analysis, f, ensure_ascii=False, indent=2)

    display_label = label.strip() or skill_id
    style_hint = hint.strip() or f"Edit theo phong cách học từ project CapCut {analysis['projectName']}."

    skill_meta_file = os.path.join(out_dir, "skill.json")
    if not os.path.isfile(skill_meta_file):
        meta = {
            "id": skill_id,
            "enabled": bool(enabled),
            "adminLabel": display_label,
            "hint": style_hint,
            "capcutMode": "plan",
            "allowWebImages": False,
            "promptNote": "",
            "learnedFrom": analysis["projectName"],
            **({"learnedHash": learned_hash} if learned_hash else {}),
        }
        with open(skill_meta_file, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)

    font_lines = "\n".join(
        f"- `{fn['name']}` ({fn['count']} lần, size {fn['sizeMinPx']}–{fn['sizeMaxPx']} px [CapCut {fn['sizeMin']}–{fn['sizeMax']}])"
        + (f" → đã copy tại `{fn['copiedPath']}`" if fn.get("copiedPath") else f" (path gốc: `{fn['path']}`, chưa copy được .ttf/.otf)")
        for fn in analysis["fonts"]
    ) or "- Chưa phát hiện layer text trong project mẫu."

    style_group_lines = "\n".join(
        f"- **{g['roleGuess']}** ({g['count']} lần): font `{g['font']}`"
        + (f" (`{g['copiedFont']}`)" if g.get("copiedFont") else "")
        + f", cỡ hiệu dụng ~`{g['approxSizePx']} px`, màu `{g['color']}`, căn `{g['align']}`, y trung bình `{g['yPxAvg']} px`"
        + (f", nền `{g['bgColor'] or '#000000'}` alpha {g['bgAlpha']}" if g["hasBg"] else ", không nền")
        + (f", anim vào: {', '.join(a for a, _ in g['inAnims'][:3])}" if g["inAnims"] else "")
        + (f" — VD: {' | '.join(g['examples'][:2])}" if g["examples"] else "")
        for g in analysis["textStyleGroups"][:8]
    ) or "- (chưa có nhóm chữ)"

    anim_lines = ", ".join(f"{name} ({cnt})" for name, cnt in analysis["animations"]) or "(không có)"
    trans_lines = ", ".join(f"{name} ({cnt})" for name, cnt in analysis["transitions"]) or "(không có)"
    sfx_lines = ", ".join(
        f"{name}" + (f" [`{info['assetPath']}`]" if info.get("assetPath") else "")
        for name, info in list(analysis["sfxDetails"].items())[:25]
    ) or "(không có)"
    el_lines = "\n".join(
        f"- `{e['path']}` ({e['roleGuess']}, {e['count']} lần, tổng {e['totalDurS']}s, x={e['xPx']}px, y={e['yPx']}px, rộng={e['widthPx']}px"
        + (", có alpha" if e.get("hasAlpha") is True else (", KHÔNG alpha (nền đặc)" if e.get("hasAlpha") is False else ""))
        + (", dùng mask" if e.get("hasMask") else "")
        + ")"
        for e in analysis["elementsInfo"][:20]
    ) or "- (không có ảnh overlay copy được)"
    music_lines = "\n".join(
        f"- `{m['name']}` (vol={m['volume']}, từ {m['atS']}s dài {m['durS']}s)"
        + (f" → đã copy tại `{m['copiedPath']}`" if m.get("copiedPath") else "")
        for m in analysis["music"]
    ) or "- (không có nhạc nền)"

    sample_lines = "\n".join(
        f"- `{s['atS']}s` ({s['durS']}s) [{s['font']} ~{s['effectiveSizePx']}px {s['color']} x={s['xPx']}px y={s['yPx']}px"
        + (f" in={s['in']}" if s.get("in") else "")
        + f"]: {s['text']}"
        for s in analysis["textSamples"][:15]
    ) or "- (không có mẫu chữ)"

    style_md = f"""# {display_label} (học từ project `{analysis['projectName']}`)

> **Lưu ý đơn vị cho `plan.json`:** Mọi `size`, `x`, `y` ghi theo `px` bên dưới đã được quy đổi từ đơn vị CapCut (`sizePx = capcutSize * {PX_PER_SIZE}`, gốc toạ độ `(0, 0)` ở góc trên-trái khung `{canvas_w}x{canvas_h}`). Khi viết `plan.json`, dùng trực tiếp giá trị `px` và kèm `"template": "<thư_mục_skill>/assets/tpl.json"` để dùng được animation/transition/grade/beauty của project mẫu.

{rules_markdown(profile)}
## Thông số kỹ thuật đo được từ project mẫu
- **Khung hình:** {canvas_w}x{canvas_h}, {fps:g} fps, thời lượng gốc {duration_s}s{f' (có {compound_count} compound clip)' if compound_count else ''}
- **Nhịp cắt A-roll:** {analysis['cutting']['mainSegments']} đoạn, trung bình {analysis['cutting']['avgShotS']}s/đoạn (ngắn nhất {analysis['cutting']['minShotS']}s, dài nhất {analysis['cutting']['maxShotS']}s)
- **B-roll / Overlay:** {analysis['cutting']['overlaySegments']} đoạn, trung bình {analysis['cutting']['avgOverlayS']}s/đoạn
- **Color grade:** {json.dumps(analysis['grade'], ensure_ascii=False)}
- **Keyframes:** {json.dumps(analysis['keyframes'], ensure_ascii=False)}
- **Animations:** {anim_lines}
- **Transitions:** {trans_lines}
- **CapCut Stickers / Text templates / Masks:** {len(analysis['stickers'])} loại sticker, {analysis['textTemplateCount']} text template, {analysis['maskCount']} mask

## Quy chuẩn nhận diện (Fixed)
{fixed_rules.strip() or '- Giữ đúng hệ font đã copy trong `assets/fonts/`, vị trí chữ (theo px), tỷ lệ khung hình, màu nhấn và logo/overlay trong `assets/el/`.'}

## Ghi chú phong cách (Free / Tuỳ biến theo nội dung)
{notes.strip() or '- Điều chỉnh nhịp cắt, B-roll và từ khoá nhấn mạnh theo đúng nội dung A-roll thực tế của từng order.'}

## Font chữ sử dụng
{font_lines}

## Nhóm style chữ đo được (theo px cho `plan.json`)
{style_group_lines}

## Đồ hoạ / Logo / Overlay (`assets/el/`)
{el_lines}

## Nhạc nền (`assets/music/`) & SFX (`assets/sfx/`)
{music_lines}
- **SFX ({len(analysis['sfxNames'])}):** {sfx_lines}

## Một số mẫu chữ tham chiếu
{sample_lines}
"""
    with open(os.path.join(refs_dir, "style.md"), "w", encoding="utf-8") as f:
        f.write(style_md)

    skill_md = f"""---
name: {skill_id}
description: {style_hint}
---

# {skill_id}

Skill được trích xuất từ project CapCut mẫu `{analysis['projectName']}` (`capcutMode: plan`).

Làm theo **quy trình chung của hệ thống** tại `<SKILLKIT>/PIPELINE.md` (đường dẫn in trong `work/prep_summary.md`): đọc dữ liệu tiền xử lý, sửa `work/plan.py` (hệ thống tự chép từ `scripts/plan_template.py`) rồi chạy `python plan.py`, `preview.py`, `capcut.mjs build`, `render.mjs --draft`, tự duyệt và bàn giao. File này chỉ ghi phần riêng của `{skill_id}`.

Đọc kỹ phần **Luật phong cách** ở dưới (luật cố định phải giữ đúng; `references/style_profile.json` là bản số), rồi `references/draft_analysis.json` để bám đúng nhịp cắt ({analysis['cutting']['avgShotS']}s/đoạn), font chữ, kích thước `px`, toạ độ `px`, màu sắc, hiệu ứng và âm thanh của style này.

## Tài nguyên riêng của skill
- `scripts/plan_template.py`: khung `plan.py` dùng `plancore.Plan` của hệ thống, đã khai báo sẵn `tpl.json`, font, nhạc và SFX của skill này.
- `assets/tpl.json`: Template CapCut trích xuất từ project mẫu (`anim`, `trans`, `grade`, `sfx`).
- `assets/fonts/`: Font `.ttf`/`.otf` riêng ({len(analysis['copiedFonts'])} file).
- `assets/el/`: Đồ hoạ/logo/overlay riêng ({len(analysis['copiedElements'])} file).
- `assets/music/`: Nhạc nền riêng ({len(analysis['copiedMusic'])} file).
- `assets/sfx/`: SFX riêng ({len(analysis['copiedSfx'])} file).

## Lưu ý dựng theo style `{skill_id}`
- Bước tiền xử lý tự tạo `work/prep_summary.md` và chép `scripts/plan_template.py` thành `work/plan.py`.
- Chạy `node <capcut.mjs> help "<đường_dẫn_tới_skill>/assets/tpl.json"` để xem tên `in`/`out`/`loop` animation và `transition` có sẵn.
- Chuyển động keyframe đã học nằm trong `MOTION` (từ `tpl.json`): `motion(p.image(...), MOTION["image_1"])`, `motion(p.text(...), MOTION["text_1"])`, `motion(item_broll, MOTION["video_1"])`. Đồ hoạ và chữ nào trong mẫu có chuyển động thì bản dựng cũng phải có (xem luật "Tỉ lệ ... có keyframe chuyển động").
- Hiệu ứng video CapCut (`EFFECTS`): `p.effect("Tên", a, b)` đúng nhịp như mẫu; chỉ có trong project CapCut, video xem trên web không có.
- Transition, hiệu ứng, SFX và hiệu ứng chữ chỉ dùng trong bộ đã học (luật "phải thuộc bộ của mẫu").
- Chữ dùng preset theo vai trò trong `STYLE` của `plan_template.py` (`p.text("...", a, b, **STYLE["keyword"])`), đã đặt đúng cỡ, vị trí, màu, font, nền và hiệu ứng đo được.
- Sau `python plan.py`, chạy `style_profile.py check` (lệnh có trong prompt order) và sửa các dòng `[LỆCH]` trước khi render.
- Dùng `p.aroll(...)`, `p.broll(...)`, `p.text(...)`, `p.image(...)`, `p.sfx(...)`, `p.music(...)`, `p.finish()` (trong `work/plan.py`) để tự hưởng đầy đủ `pause_audit`, kiểm tra Safe-Zone/va chạm/tương phản và chuẩn hoá âm thanh; sau đó chạy `capcut.mjs build` và `render.mjs --draft` như `PIPELINE.md`.
"""
    with open(os.path.join(out_dir, "SKILL.md"), "w", encoding="utf-8") as f:
        f.write(skill_md)

    # Generate a minimal plan_template.py powered by skillkit/plancore.Plan so learned skills share the exact same pipeline.
    scripts_dir = os.path.join(out_dir, "scripts")
    os.makedirs(scripts_dir, exist_ok=True)
    primary_font_cand = None
    for cf in analysis["copiedFonts"]:
        primary_font_cand = cf[7:] if cf.startswith("shared/") else (cf[7:] if cf.startswith("assets/") else cf)
        break
    bgm_entries = {}
    for idx_m, cm in enumerate(analysis["copiedMusic"]):
        rel = cm[7:] if cm.startswith(("shared/", "assets/")) else cm
        key = "default" if idx_m == 0 else os.path.splitext(os.path.basename(rel))[0]
        bgm_entries[key] = rel
    sfx_entries = {}
    for sname, sinfo in list(analysis["sfxDetails"].items())[:25]:
        ap_rel = sinfo.get("assetPath") or ""
        if ap_rel:
            rel = ap_rel[7:] if ap_rel.startswith(("shared/", "assets/")) else ap_rel
            sfx_entries[sname] = rel
    grade_val = analysis["grade"] if analysis["grade"] else False
    font_files = {fn["name"]: os.path.basename(fn["copiedPath"]) for fn in analysis["fonts"] if fn.get("copiedPath")}
    style_presets = []
    for role in ("subtitle", "keyword", "label", "text", "brand"):
        rule = lambda key: (profile["rules"].get(f"{role}.{key}") or {}).get("value")
        if rule("size") is None:
            continue
        args = [f"size={rule('size')}", f"y={round(rule('y'))}", f"color={json.dumps(rule('color'))}"]
        if rule("font"):
            args.append(f"font=find_font([{json.dumps(font_files.get(rule('font'), rule('font')), ensure_ascii=False)}], ROOTS)")
        if (rule("bg") or 0) >= 0.5:
            args.append(f"bg={{'color': {json.dumps(rule('bg_color') or '#000000')}, 'alpha': 1.0}}")
        if (rule("stroke") or 0) >= 0.5:
            args.append("stroke={'color': '#000000', 'width': 0.08}")
        if rule("anim") and rule("anim") in tpl["anim"]:
            args.append(f"anim={json.dumps(rule('anim'), ensure_ascii=False)}")
        style_presets.append(f"    {json.dumps(role)}: dict({', '.join(args)}),")
    style_block = "\n".join(style_presets)
    skill_dir_norm = os.path.abspath(out_dir).replace("\\", "/")

    plan_tpl = f'''"""Plan template for {skill_id} (built on skillkit/plancore.Plan).

Replace the placeholder rows with this order's clips, B-roll and texts from work/prep_summary.md, then run inside work/:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py
"""
import os
import sys

SKILL_DIR = {json.dumps(skill_dir_norm, ensure_ascii=False)}
SKILLKIT = {json.dumps(os.path.join(os.path.dirname(os.path.abspath(__file__)), "skillkit").replace(chr(92), "/"), ensure_ascii=False)}
sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or SKILLKIT)
from plancore import *  # noqa: E402,F401,F403

ROOTS = asset_roots(f"{{SKILL_DIR}}/assets")
TPL = f"{{SKILL_DIR}}/assets/tpl.json"
FONT = find_font([{json.dumps(os.path.basename(primary_font_cand) if primary_font_cand else "SVN-Product Sans Bold.otf", ensure_ascii=False)}, "SVN-Product Sans Bold.otf", "arial.ttf"], ROOTS)
MOTION = load_motions(TPL)  # learned keyframe motions: {json.dumps({k: v["desc"] for k, v in profile["motions"].items()}, ensure_ascii=False)}
EFFECTS = {json.dumps(sorted(tpl["effect"]), ensure_ascii=False)}
BGM = {{{", ".join(f"{json.dumps(k, ensure_ascii=False)}: find_asset(ROOTS, {json.dumps(v, ensure_ascii=False)})" for k, v in bgm_entries.items())}}}
SFX = {{{", ".join(f"{json.dumps(k, ensure_ascii=False)}: find_asset(ROOTS, {json.dumps(v, ensure_ascii=False)})" for k, v in sfx_entries.items())}}}

# Text presets per role, measured from the sample projects (SKILL.md, "Luật phong cách").
STYLE = {{
{style_block}
}}

p = Plan(template=TPL, font=FONT, grade={grade_val!r}, sfx_map=SFX, bgm_map=BGM)

A = CLIPS[0]["name"]  # main clip from clips.json
# 1) Kept speech / voice cuts: use C(clip, sec) for raw time, T(raw) for timeline time.
p.aroll([
    (C(A, 0.0), C(A, 3.0)),
])

# 2) B-roll shots, text overlays, images, SFX (follow SKILL.md)
# p.broll("<full path from broll/catalog.json>", src=0.0, a=0.0, b=1.5)
# p.text("TỪ KHOÁ", a=0.2, b=2.5, max_w=900, **STYLE["keyword"])  # roles: see STYLE above
# motion(p.image("<png>", a=1.0, b=3.0, x=540, y=900, width=600), MOTION["image_1"])  # learned keyframe motion
# p.effect(EFFECTS[0], a=4.0, b=4.7)  # CapCut video effect, CapCut project only
# if BGM: p.music("default", vol=0.25)

p.finish("../capcut/plan.json")
'''
    with open(os.path.join(scripts_dir, "plan_template.py"), "w", encoding="utf-8") as f:
        f.write(plan_tpl)

    print(json.dumps({"ok": True, "skillId": skill_id, "outDir": out_dir, "analysis": analysis}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", dest="list_dir", help="List CapCut projects in drafts directory")
    ap.add_argument("--learn", action="store_true", help="Learn a skill from a CapCut project")
    ap.add_argument("--project-dir", action="append", help="CapCut project folder; repeat to learn one style from several")
    ap.add_argument("--out-dir", help="Target skill output directory")
    ap.add_argument("--skill-id", help="Skill id")
    ap.add_argument("--label", default="")
    ap.add_argument("--hint", default="")
    ap.add_argument("--video", default="")
    ap.add_argument("--notes", default="")
    ap.add_argument("--fixed", default="")
    ap.add_argument("--whisper-model", default="", help="Transcribe the samples' voice when they have no CapCut captions")
    ap.add_argument("--enabled", action="store_true", help="Save the skill already enabled (shown on the order form)")
    ap.add_argument("--learned-hash", default="", help="Hash of the sample drafts, to reuse the skill for the same projects")
    args = ap.parse_args()

    if args.list_dir:
        print(json.dumps(list_projects(args.list_dir), ensure_ascii=False))
        return

    if args.learn:
        if not args.project_dir or not args.out_dir or not args.skill_id:
            raise SystemExit("Thiếu --project-dir, --out-dir hoặc --skill-id")
        try:
            learn_project(
                args.project_dir,
                args.out_dir,
                args.skill_id,
                label=args.label,
                hint=args.hint,
                video_path=args.video,
                notes=args.notes,
                fixed_rules=args.fixed,
                whisper_model=args.whisper_model,
                enabled=args.enabled,
                learned_hash=args.learned_hash,
            )
        except ValueError as err:
            print(str(err), file=sys.stderr)
            raise SystemExit(2)
        return

    ap.print_help()


if __name__ == "__main__":
    main()
