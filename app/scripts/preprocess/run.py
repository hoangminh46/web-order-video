"""Shared style-independent pre-processing orchestrator run before the AI agent starts.
Works for every skill (editnamkhanh, newly learned skills, and auto style) without imposing style identity.
"""
import json
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable


def progress(pct, label):
    print(f"[TIEN_DO {pct}% | {label}]", flush=True)


def run_cmd(cmd, cwd=None):
    env = {**os.environ, "PYTHONUTF8": "1"}
    res = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd)}\n{res.stderr or res.stdout}")
    return res.stdout


def probe_valid_media(path):
    if not os.path.exists(path) or os.path.getsize(path) < 1024:
        return False
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    try:
        return res.returncode == 0 and float((res.stdout or "").strip()) > 0
    except ValueError:
        return False


def expand_sources(paths):
    video_ext = (".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mp3", ".wav", ".aac", ".m4a")
    out = []
    for p in paths:
        if os.path.isdir(p):
            for entry in sorted(os.listdir(p)):
                full = os.path.join(p, entry)
                if os.path.isfile(full) and entry.lower().endswith(video_ext):
                    out.append(full)
        elif os.path.isfile(p):
            out.append(p)
    return out


def main():
    work_dir = os.getcwd()
    inp_path = os.path.join(work_dir, "prep_input.json")
    if not os.path.exists(inp_path):
        raise SystemExit("Missing prep_input.json")
    inp = json.load(open(inp_path, encoding="utf-8"))

    order_dir = inp["order_dir"]
    capcut_dir = os.path.join(order_dir, "capcut")
    capcut_tool = inp["capcut_tool"]
    a_roll = expand_sources(inp.get("a_roll", []))
    b_roll = inp.get("b_roll", [])
    skill_dir = inp.get("skill_dir") or ""
    skill_id = inp.get("skill_id") or "auto"
    shared_assets_dir = inp.get("shared_assets_dir") or ""

    if not a_roll or not probe_valid_media(a_roll[0]):
        print("[SKIP_PREPROCESS] Nguồn không phải file media thực.", flush=True)
        return

    os.environ["CAPCUT_DRAFTS"] = capcut_dir

    progress(8, "Tạo project CapCut mẫu")
    draft_file = os.path.join(capcut_dir, "project", "draft_content.json")
    if not os.path.exists(draft_file):
        run_cmd(["node", capcut_tool, "seed", capcut_dir, *a_roll], cwd=order_dir)

    progress(14, "Tách audio và khung hình A-roll")
    plan_tpl = os.path.join(skill_dir, "scripts", "plan_template.py") if skill_dir else ""
    skill_scripts = os.path.join(skill_dir, "scripts") if skill_dir else ""
    if not os.path.exists(os.path.join(work_dir, "clips.json")):
        cmd = [PY, os.path.join(HERE, "prepare_media.py"), "--drafts-dir", capcut_dir, "--project", "order"]
        if plan_tpl and os.path.exists(plan_tpl):
            cmd += ["--plan-template", plan_tpl, "--scripts-dir", skill_scripts]
        run_cmd(cmd, cwd=work_dir)

    audio_wav = os.path.join(work_dir, "audio.wav")
    transcript_json = os.path.join(work_dir, "transcript.json")
    need_whisper = os.path.exists(audio_wav) and not os.path.exists(transcript_json)
    if not os.path.exists(audio_wav) and not os.path.exists(transcript_json):
        json.dump([], open(transcript_json, "w", encoding="utf-8"))

    broll_dir = os.path.join(work_dir, "broll")
    os.makedirs(broll_dir, exist_ok=True)

    def run_whisper():
        model_name = inp.get("whisper_model", "large-v3")
        device_pref = inp.get("whisper_device", "auto")
        run_cmd([PY, os.path.join(HERE, "transcribe_media.py"), "audio.wav", model_name, "--device", device_pref], cwd=work_dir)

    def run_broll_scan():
        if not os.path.exists(os.path.join(broll_dir, "catalog.json")):
            run_cmd([PY, os.path.join(HERE, "catalog_media.py"), *b_roll], cwd=broll_dir)
        if not os.path.exists(os.path.join(broll_dir, "quality.json")):
            run_cmd([PY, os.path.join(HERE, "quality_media.py"), *b_roll], cwd=broll_dir)

    if need_whisper and b_roll:
        from concurrent.futures import ThreadPoolExecutor
        progress(22, "Phân tích lời thoại (Whisper) & quét B-roll")
        with ThreadPoolExecutor(max_workers=2) as pool:
            f_whisper = pool.submit(run_whisper)
            f_broll = pool.submit(run_broll_scan)
            f_whisper.result()
            f_broll.result()
    elif need_whisper:
        progress(22, "Phân tích lời thoại (Whisper)")
        run_whisper()
    elif b_roll:
        progress(36, "Quét B-roll và đo độ nét")
        run_broll_scan()

    if b_roll:
        cat_file = os.path.join(broll_dir, "catalog.json")
        qual_file = os.path.join(broll_dir, "quality.json")
        if os.path.exists(cat_file) and os.path.exists(qual_file):
            cat = json.load(open(cat_file, encoding="utf-8"))
            qual = {q["f"].replace("\\", "/"): q for q in json.load(open(qual_file, encoding="utf-8"))}
            steady = [
                c["i"] for c in cat
                if (qual.get(c["path"], {}).get("shake", 99) < 2.5 and qual.get(c["path"], {}).get("sharp", 0) >= 800)
            ]
            picks = steady[:15] if steady else [c["i"] for c in cat[:15]]
            if picks and not os.path.exists(os.path.join(broll_dir, "strip_0.jpg")):
                run_cmd([PY, os.path.join(HERE, "catalog_media.py"), "--strips", *(str(i) for i in picks)], cwd=broll_dir)

    progress(44, "Tổng hợp dữ liệu tiền xử lý")
    write_summary(work_dir, order_dir, broll_dir, skill_id, skill_dir, capcut_tool, shared_assets_dir)
    print("PREPROCESS_DONE", flush=True)


def list_dir_files(d):
    if not d or not os.path.isdir(d):
        return []
    out = []
    for root, _, fs in sorted(os.walk(d)):
        for f in sorted(fs):
            out.append(os.path.relpath(os.path.join(root, f), d).replace("\\", "/"))
    return out


def write_summary(work_dir, order_dir, broll_dir, skill_id, skill_dir, capcut_tool, shared_assets_dir):
    clips = json.load(open(os.path.join(work_dir, "clips.json"), encoding="utf-8"))
    transcript = json.load(open(os.path.join(work_dir, "transcript.json"), encoding="utf-8"))

    aroll_sheets = sorted(f for f in os.listdir(work_dir) if f.startswith("sheet_") and f.endswith(".jpg"))
    broll_sheets = sorted(f"broll/{f}" for f in os.listdir(broll_dir) if (f.startswith("sheet_") or f.startswith("strip_")) and f.endswith(".jpg"))

    lines = [
        f"# Tóm tắt tiền xử lý — Style: `{skill_id}`",
        "_(Hệ thống đã tiền xử lý xong: KHÔNG chạy lại seed, prepare, transcribe, catalog, footage_quality)_",
        "",
        "## 1. Danh sách A-roll (`clips.json`)",
    ]
    for c in clips:
        lines.append(f"- `{c['name']}`: offset={c['offset']:.2f}s, dur={c['dur']:.2f}s, src={c['src']:.2f}s")

    lines += ["", "## 2. Transcript & Speech Onset (`audio.wav` -> `transcript.json`)"]
    if not transcript:
        lines.append("- *(Không phát hiện lời thoại hoặc video không có giọng nói — nếu style chỉ dùng hình + nhạc thì giữ nguyên A-roll theo nhịp hình.)*")
    else:
        lines.append("_`onset_s -> onset_e` đã căn tự động theo ngưỡng -35dB. Khoảng lặng >= 0.35s đánh dấu `[NGẮT]` để lọc take lặp._")
        prev_end = 0.0
        for seg in transcript:
            os_s = seg.get("onset_s", seg["s"])
            os_e = seg.get("onset_e", seg["e"])
            gap = os_s - prev_end
            if gap >= 0.35 and prev_end > 0:
                lines.append(f"  [NGẮT {gap:.2f}s]")
            lines.append(f"- `{os_s:.2f} -> {os_e:.2f}` (whisper {seg['s']:.2f}-{seg['e']:.2f}): {seg['t']}")
            prev_end = os_e

    cat_file = os.path.join(broll_dir, "catalog.json")
    qual_file = os.path.join(broll_dir, "quality.json")
    if os.path.exists(cat_file):
        cat = json.load(open(cat_file, encoding="utf-8"))
        qual = {q["f"].replace("\\", "/"): q for q in json.load(open(qual_file, encoding="utf-8"))} if os.path.exists(qual_file) else {}
        lines += ["", "## 3. Danh sách B-roll & Chỉ số tham khảo (`broll/catalog.json` + `quality.json`)"]
        lines.append("_Lưu ý: Nhãn `[SHAKY]` / `[SOFT]` chỉ là gợi ý (cảnh xoá phông bokeh hoặc quay tối tự nhiên có sharp thấp vẫn dùng được nếu mắt nhìn `sheet`/`strip` đạt)._")
        for c in cat:
            q = qual.get(c["path"], {})
            sharp = q.get("sharp", "?")
            shake = q.get("shake", "?")
            flag = "OK"
            if isinstance(shake, (int, float)) and shake >= 3.0:
                flag = "SHAKY"
            elif isinstance(sharp, (int, float)) and sharp < 800:
                flag = "SOFT"
            lines.append(f"- `#{c['i']}` `{c['path']}` | {c['dur']}s | {c['dw']}x{c['dh']} | sharp={sharp}, shake={shake} [{flag}]")

    lines += [
        "",
        "## 4. Ảnh cần xem (Contact Sheets)",
        f"- A-roll sheets: {', '.join(aroll_sheets) or '(không có)'}",
        f"- B-roll sheets/strips: {', '.join(broll_sheets) or '(không có)'}",
        "",
    ]

    run_edit_py = os.path.join(skill_dir, "scripts", "run_edit.py") if skill_dir else ""
    if run_edit_py and os.path.exists(run_edit_py):
        assets_dir = os.path.join(skill_dir, "assets")
        stickers = sorted({*list_dir_files(os.path.join(assets_dir, "stickers")), *list_dir_files(os.path.join(shared_assets_dir, "stickers"))})
        sfx_files = sorted({*list_dir_files(os.path.join(assets_dir, "sfx")), *list_dir_files(os.path.join(shared_assets_dir, "sfx"))})
        lines += [
            "## 5. Tài nguyên tích hợp sẵn trong skill (`planlib.py`)",
            "- `FONTS`, `S` (SFX dùng chung), `music()` (`bgm.mp3`), `MONEY`, `LENS`, `RED_LINE` đã tự trỏ sẵn.",
            f"- `STICKERS` có sẵn (`planlib.STICKERS['tên']`): {', '.join(os.path.splitext(s)[0] for s in stickers) or '(trống)'} ({len(sfx_files)} SFX).",
            "",
            "## 6. Lệnh thực thi sau khi viết `plan.py`",
            f"- Kiểm tra & tạo ảnh preview: `python \"{run_edit_py}\" --check`",
            f"- Xuất CapCut + render demo: `python \"{run_edit_py}\" --export --project order`",
        ]
    else:
        skill_assets = list_dir_files(os.path.join(skill_dir, "assets")) if skill_dir else []
        shared_sfx = list_dir_files(os.path.join(shared_assets_dir, "sfx")) if shared_assets_dir else []
        shared_stickers = list_dir_files(os.path.join(shared_assets_dir, "stickers")) if shared_assets_dir else []
        plan_json = os.path.join(order_dir, "capcut", "plan.json")
        demo_mp4 = os.path.join(order_dir, "output", "demo.mp4")
        render_plan = os.path.join(HERE, "render_plan_demo.py")
        lines += [
            "## 5. Tài nguyên của chính skill đang dùng (ƯU TIÊN TUYỆT ĐỐI theo `style.md`)",
            f"- Tài nguyên trong `{os.path.join(skill_dir, 'assets') if skill_dir else '(auto)'}`: {', '.join(skill_assets) or '(xem mô tả trong SKILL.md / draft_analysis.json)'}",
        ]
        if shared_sfx or shared_stickers:
            lines.append(f"- Kho dự phòng chung tại `{shared_assets_dir}` (CHỈ dùng khi skill thiếu SFX hoặc cần thêm iOS sticker): sfx ({len(shared_sfx)} file), stickers ({', '.join(shared_stickers)})")
        lines += [
            "",
            "## 6. Lệnh xuất CapCut & Render Demo chuẩn (`plan.json`)",
            f"- Viết `{plan_json}` theo đúng font, màu sắc, vị trí trong `style.md` của skill này.",
            f"- Dựng CapCut: `node \"{capcut_tool}\" build \"{plan_json}\"`",
            f"- Render video demo nhẹ (<=1280px, H.264): `python \"{render_plan}\" \"{plan_json}\" \"{demo_mp4}\"`",
        ]

    open(os.path.join(work_dir, "prep_summary.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
