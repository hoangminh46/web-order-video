"""Inspect CapCut projects and extract a reusable skill template + quantitative style analysis.

Usage:
  python learn-capcut.py --list "<capcut_drafts_dir>"
  python learn-capcut.py --learn --project-dir "<project_dir>" --out-dir "<skill_dir>" --skill-id "<id>"
"""
import argparse
import copy
import json
import os
import re
import shutil
import statistics
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")

BASIC_EXTRAS = (
    "canvases",
    "speeds",
    "placeholder_infos",
    "sound_channel_mappings",
    "material_colors",
    "vocal_separations",
)


def read_draft_json(draft_file):
    if not os.path.exists(draft_file):
        raise ValueError(f"Không tìm thấy draft_content.json tại: {draft_file}")
    with open(draft_file, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()
    stripped = raw.lstrip()
    if not stripped.startswith("{"):
        raise ValueError(
            "Project này đã bị CapCut mã hoá (draft_content.json không phải JSON thuần). "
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
        draft_file = os.path.join(folder, "draft_content.json")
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
                d = json.loads(open(draft_file, "r", encoding="utf-8").read())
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
            meta = json.load(open(meta_file, "r", encoding="utf-8"))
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


def index_materials(d):
    return {
        x["id"]: (k, x)
        for k, v in d.get("materials", {}).items()
        if isinstance(v, list)
        for x in v
        if isinstance(x, dict) and "id" in x
    }


def walk_segments(d):
    for t in d.get("tracks", []):
        for s in t.get("segments", []):
            yield d, t, s
    for m in d.get("materials", {}).get("drafts", []):
        if isinstance(m.get("draft"), dict):
            yield from walk_segments(m["draft"])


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


def resolve_media_path(raw_path, project_dir):
    if not raw_path:
        return None
    resolved = re.sub(r"##_draftpath_placeholder_[^#]*_##", lambda _: project_dir, raw_path)
    if os.path.isfile(resolved):
        return resolved
    return None


def safe_asset_name(src_path, used_names):
    base = re.sub(r"[^a-zA-Z0-9._-]+", "_", os.path.basename(src_path)).strip("_") or "asset"
    name = base
    stem, ext = os.path.splitext(base)
    n = 2
    while name in used_names:
        name = f"{stem}_{n}{ext}"
        n += 1
    used_names.add(name)
    return name


def learn_project(project_dir, out_dir, skill_id, label="", hint="", video_path="", notes="", fixed_rules=""):
    draft_file = os.path.join(project_dir, "draft_content.json")
    d = read_draft_json(draft_file)

    assets_dir = os.path.join(out_dir, "assets")
    el_dir = os.path.join(assets_dir, "el")
    sfx_dir = os.path.join(assets_dir, "sfx")
    refs_dir = os.path.join(out_dir, "references")
    os.makedirs(el_dir, exist_ok=True)
    os.makedirs(sfx_dir, exist_ok=True)
    os.makedirs(refs_dir, exist_ok=True)

    cc = d.get("canvas_config") or {}
    canvas_w = int(cc.get("width") or 1080)
    canvas_h = int(cc.get("height") or 1920)
    fps = float(d.get("fps") or 30.0)
    duration_s = round((d.get("duration") or 0) / 1e6, 2)

    tpl = {"anim": {}, "trans": {}, "sfx": {}, "grade": {}, "beauty": []}
    copied_el = {}
    used_el_names = set()
    used_sfx_names = set()

    video_tracks_summary = []
    main_cuts_dur = []
    overlay_durs = []
    text_samples = []
    fonts_used = {}
    anim_counts = {}
    trans_counts = {}
    kf_props = {}
    audio_stats = {"music": [], "sfx": [], "voice": []}

    top_idx = index_materials(d)
    for t in d.get("materials", {}).get("transitions", []):
        name = t.get("name")
        if name:
            tpl["trans"].setdefault(name, copy.deepcopy(t))

    for track_idx, t in enumerate(d.get("tracks", [])):
        if t.get("type") == "video":
            segs = sorted(t.get("segments", []), key=lambda s: s.get("target_timerange", {}).get("start", 0))
            durs = [round(s.get("target_timerange", {}).get("duration", 0) / 1e6, 2) for s in segs]
            video_tracks_summary.append({
                "trackIndex": track_idx,
                "flag": t.get("flag", 0),
                "segmentCount": len(segs),
                "totalDurationS": round(sum(durs), 2),
            })
            if track_idx == 0:
                main_cuts_dur = durs
            else:
                overlay_durs.extend(durs)

    for cur_d, t, s in walk_segments(d):
        idx = index_materials(cur_d)
        kind, mat = idx.get(s.get("material_id"), ("", {}))

        for kf in s.get("common_keyframes", []):
            prop = kf.get("property_type")
            if prop:
                kf_props[prop] = kf_props.get(prop, 0) + 1

        for ref in s.get("extra_material_refs", []):
            ek, ex = idx.get(ref, ("", {}))
            if ek == "material_animations":
                for a in ex.get("animations", []):
                    aname = a.get("name")
                    if aname:
                        anim_counts[aname] = anim_counts.get(aname, 0) + 1
                        if aname not in tpl["anim"]:
                            rec = copy.deepcopy(ex)
                            rec["animations"] = [copy.deepcopy(a)]
                            tpl["anim"][aname] = rec
            elif ek == "transitions":
                tname = ex.get("name")
                if tname:
                    trans_counts[tname] = trans_counts.get(tname, 0) + 1
                    tpl["trans"].setdefault(tname, copy.deepcopy(ex))

        if kind == "videos":
            mtype = mat.get("type", "video")
            if mtype == "photo":
                if "photo_seg" not in tpl:
                    tpl["photo_seg"] = copy.deepcopy(s)
                    tpl["photo_mat"] = copy.deepcopy(mat)
                    tpl["photo_extras"] = collect_extras(idx, s, BASIC_EXTRAS)
                src_file = resolve_media_path(mat.get("path"), project_dir)
                if src_file and src_file not in copied_el and len(copied_el) < 30:
                    try:
                        if os.path.getsize(src_file) <= 25 * 1024 * 1024:
                            aname = safe_asset_name(src_file, used_el_names)
                            shutil.copy2(src_file, os.path.join(el_dir, aname))
                            copied_el[src_file] = f"assets/el/{aname}"
                    except OSError:
                        pass
            else:
                if "video_seg" not in tpl:
                    seg_copy = copy.deepcopy(s)
                    seg_copy.pop("common_keyframes", None)
                    mat_copy = copy.deepcopy(mat)
                    mat_copy.pop("common_keyframes", None)
                    tpl["video_seg"] = seg_copy
                    tpl["video_mat"] = mat_copy
                    tpl["video_extras"] = collect_extras(idx, s, BASIC_EXTRAS)
                    for _, eff in collect_extras(idx, s, ("effects",)):
                        etype = eff.get("type")
                        if etype in ("contrast", "saturation"):
                            tpl["grade"][etype] = eff
                        elif etype:
                            tpl["beauty"].append(eff)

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
            hex_color = (
                "#" + "".join(f"{max(0, min(255, int(round(c * 255)))):02X}" for c in fill_rgb[:3])
                if len(fill_rgb) >= 3
                else (mat.get("text_color") or "#FFFFFF")
            )
            if font_path:
                f_info = fonts_used.setdefault(font_path, {
                    "path": font_path,
                    "name": os.path.basename(font_path),
                    "exists": os.path.isfile(font_path),
                    "count": 0,
                    "sizes": [],
                })
                f_info["count"] += 1
                if font_size:
                    f_info["sizes"].append(round(float(font_size), 2))
            if txt and len(text_samples) < 80:
                tr = s.get("target_timerange", {})
                tf = (s.get("clip") or {}).get("transform") or {}
                sc = (s.get("clip") or {}).get("scale") or {}
                text_samples.append({
                    "text": txt[:120],
                    "atS": round(tr.get("start", 0) / 1e6, 2),
                    "durS": round(tr.get("duration", 0) / 1e6, 2),
                    "font": os.path.basename(font_path) if font_path else "",
                    "size": round(float(font_size), 2) if font_size else None,
                    "color": hex_color,
                    "x": round(float(tf.get("x", 0.0)), 3),
                    "y": round(float(tf.get("y", 0.0)), 3),
                    "scale": round(float(sc.get("x", 1.0)), 2),
                    "hasBg": bool(mat.get("background_alpha", 0) > 0 or mat.get("has_background")),
                    "letterSpacing": mat.get("letter_spacing", 0),
                })

        elif kind == "audios":
            mname = (mat.get("name") or os.path.basename(mat.get("path") or "")).split("##")[0]
            mtype = mat.get("type", "sound")
            vol = round(float(s.get("volume", 1.0)), 2)
            raw_audio_path = mat.get("path") or ""
            resolved_audio = resolve_media_path(raw_audio_path, project_dir)
            if mname.startswith("Giọng hát"):
                audio_stats["voice"].append(vol)
                tpl.setdefault("voice_seg", copy.deepcopy(s))
            elif mtype in ("music", "extract_music"):
                audio_stats["music"].append({"name": mname, "volume": vol})
                if "music" not in tpl:
                    tpl["music"] = {
                        "seg": copy.deepcopy(s),
                        "mat": copy.deepcopy(mat),
                        "extras": collect_extras(
                            idx,
                            s,
                            ("sound_channel_mappings", "speeds", "beats", "loudnesses", "vocal_separations", "placeholder_infos"),
                        ),
                    }
            else:
                audio_stats["sfx"].append({"name": mname, "volume": vol})
                stored_path = raw_audio_path
                if "##_draftpath_placeholder_" in raw_audio_path and resolved_audio:
                    sname = safe_asset_name(resolved_audio, used_sfx_names)
                    shutil.copy2(resolved_audio, os.path.join(sfx_dir, sname))
                    stored_path = f"ASSET:sfx/{sname}"
                if mname:
                    tpl["sfx"].setdefault(
                        mname,
                        {
                            "path": stored_path,
                            "dur": round((s.get("source_timerange") or s.get("target_timerange") or {}).get("duration", 0) / 1e6, 3),
                            "kind": mtype,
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
    with open(os.path.join(assets_dir, "tpl.json"), "w", encoding="utf-8") as f:
        json.dump(tpl, f, ensure_ascii=False, indent=2)

    for info in fonts_used.values():
        sizes = info.pop("sizes", [])
        info["sizeMin"] = min(sizes) if sizes else None
        info["sizeMax"] = max(sizes) if sizes else None

    sheet_path = ""
    if video_path and os.path.isfile(video_path) and shutil.which("ffmpeg"):
        sheet_out = os.path.join(refs_dir, "reference_sheet.jpg")
        try:
            subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-y",
                    "-i",
                    video_path,
                    "-vf",
                    "fps=1/3,scale=320:-2,tile=4x3",
                    "-frames:v",
                    "1",
                    sheet_out,
                ],
                check=True,
                timeout=60,
            )
            if os.path.isfile(sheet_out):
                sheet_path = sheet_out
        except Exception:
            pass

    analysis = {
        "projectName": os.path.basename(project_dir),
        "projectDir": project_dir,
        "canvas": {"width": canvas_w, "height": canvas_h, "fps": fps, "durationSeconds": duration_s},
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
        "animations": sorted(anim_counts.items(), key=lambda kv: -kv[1]),
        "transitions": sorted(trans_counts.items(), key=lambda kv: -kv[1]),
        "keyframes": kf_props,
        "grade": {k: v.get("value") for k, v in tpl.get("grade", {}).items() if isinstance(v, dict)},
        "beautyCount": len(tpl.get("beauty", [])),
        "copiedElements": list(copied_el.values()),
        "sfxNames": sorted(tpl["sfx"].keys()),
        "music": audio_stats["music"][:5],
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
            "enabled": False,
            "adminLabel": display_label,
            "clientLabel": display_label,
            "hint": style_hint,
            "capcutMode": "native",
            "allowWebImages": False,
            "promptNote": "",
            "learnedFrom": analysis["projectName"],
        }
        with open(skill_meta_file, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)

    font_lines = "\n".join(
        f"- `{fn['name']}` ({fn['count']} lần, size {fn['sizeMin']}–{fn['sizeMax']}, path `{fn['path']}`)"
        for fn in analysis["fonts"]
    ) or "- Chưa phát hiện layer text trong project mẫu."
    anim_lines = ", ".join(f"{name} ({cnt})" for name, cnt in analysis["animations"]) or "(không có)"
    trans_lines = ", ".join(f"{name} ({cnt})" for name, cnt in analysis["transitions"]) or "(không có)"
    sfx_lines = ", ".join(analysis["sfxNames"][:25]) or "(không có)"
    sample_lines = "\n".join(
        f"- `{s['atS']}s` ({s['durS']}s) [{s['font']} size {s['size']} {s['color']} y={s['y']}]: {s['text']}"
        for s in analysis["textSamples"][:15]
    ) or "- (không có mẫu chữ)"

    style_md = f"""# {display_label} (học từ project `{analysis['projectName']}`)

## Thông số kỹ thuật đo được từ project mẫu
- **Khung hình:** {canvas_w}x{canvas_h}, {fps:g} fps, thời lượng gốc {duration_s}s
- **Nhịp cắt A-roll:** {analysis['cutting']['mainSegments']} đoạn, trung bình {analysis['cutting']['avgShotS']}s/đoạn (ngắn nhất {analysis['cutting']['minShotS']}s, dài nhất {analysis['cutting']['maxShotS']}s)
- **B-roll / Overlay:** {analysis['cutting']['overlaySegments']} đoạn, trung bình {analysis['cutting']['avgOverlayS']}s/đoạn
- **Color grade:** {json.dumps(analysis['grade'], ensure_ascii=False)}
- **Beauty filter:** {analysis['beautyCount']} bộ lọc
- **Animations:** {anim_lines}
- **Transitions:** {trans_lines}
- **SFX có sẵn ({len(analysis['sfxNames'])}):** {sfx_lines}

## Quy chuẩn nhận diện (Fixed)
{fixed_rules.strip() or '- Giữ đúng hệ font, vị trí chữ, tỷ lệ khung hình và các asset trong `assets/el/` đã trích xuất từ project mẫu.'}

## Ghi chú phong cách (Free / Tuỳ biến theo nội dung)
{notes.strip() or '- Điều chỉnh nhịp cắt, B-roll và từ khoá nhấn mạnh theo đúng nội dung A-roll thực tế của từng order.'}

## Font chữ sử dụng
{font_lines}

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

Skill được trích xuất từ project CapCut mẫu `{analysis['projectName']}`. Xuất video demo xem trước và dựng project CapCut nhiều layer có thể chỉnh sửa từng phần.

Trước khi dựng timeline, đọc kỹ `references/style.md` và `references/draft_analysis.json` để bám đúng nhịp cắt, font chữ, vị trí layer, hiệu ứng và âm thanh của style này.

## Tài nguyên đã có sẵn trong skill
- `assets/tpl.json`: Template CapCut gốc đã trích xuất sẵn segment mẫu, animations, transitions, grade, beauty và SFX.
- `assets/el/`: Các file đồ hoạ/ảnh overlay trích từ project mẫu ({len(analysis['copiedElements'])} file).
- `assets/sfx/`: Các file SFX nội bộ trích từ project mẫu.

## Quy trình thực hiện
0. **Đường chạy nhanh khi đã tiền xử lý:** Kiểm tra `work/prep_summary.md` trước tiên. Nếu file này tồn tại, hệ thống đã seed CapCut, tách `audio.wav`, chạy Whisper (kèm onset -35 dB) và quét B-roll sẵn — **bỏ qua bước 1** bên dưới, chỉ cần đọc `prep_summary.md` và xem các ảnh `sheet_*.jpg` / `broll/strip_*.jpg` để dựng ngay. Không tự tạo `.venv` mới và không đọc mã nguồn backend.
1. **Phân tích nguồn A-roll & B-roll (chỉ khi chưa có `prep_summary.md`):** Tách âm thanh và chép lời (Whisper / ffmpeg) từ A-roll trong order, kiểm tra nội dung các file B-roll.
2. **Dựng cấu trúc theo `references/style.md`:** Cắt bỏ khoảng lặng thừa theo đúng nhịp cắt ({analysis['cutting']['avgShotS']}s/đoạn), đặt phụ đề/tiêu đề đúng font, màu sắc & toạ độ trong `references/draft_analysis.json`, chèn B-roll, đồ hoạ và SFX của chính skill này (`assets/el/`, `assets/sfx/`). Chỉ dùng kho dự phòng chung trong `prep_summary.md` nếu thiếu SFX/icon.
3. **Xuất project CapCut & Video demo:**
   - Sử dụng công cụ `capcut.mjs` được chỉ định để ghi toàn bộ track rời vào `capcut/` của order qua `plan.json` (và tham khảo `assets/tpl.json` nếu cần).
   - Đảm bảo không tự ghi thẳng vào thư mục CapCut của máy, và giữ mọi asset tham chiếu trong thư mục `work/` hoặc `assets/` của skill.
   - Render video demo nhẹ (tối đa 1280px, H.264) bằng lệnh `render_plan_demo.py` được liệt kê trong `prep_summary.md` vào thư mục `output/` của order.
"""
    with open(os.path.join(out_dir, "SKILL.md"), "w", encoding="utf-8") as f:
        f.write(skill_md)

    print(json.dumps({"ok": True, "skillId": skill_id, "outDir": out_dir, "analysis": analysis}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", dest="list_dir", help="List CapCut projects in drafts directory")
    ap.add_argument("--learn", action="store_true", help="Learn a skill from a CapCut project")
    ap.add_argument("--project-dir", help="Path to CapCut project folder")
    ap.add_argument("--out-dir", help="Target skill output directory")
    ap.add_argument("--skill-id", help="Skill id")
    ap.add_argument("--label", default="")
    ap.add_argument("--hint", default="")
    ap.add_argument("--video", default="")
    ap.add_argument("--notes", default="")
    ap.add_argument("--fixed", default="")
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
            )
        except ValueError as err:
            print(str(err), file=sys.stderr)
            raise SystemExit(2)
        return

    ap.print_help()


if __name__ == "__main__":
    main()
