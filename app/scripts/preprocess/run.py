"""Shared style-independent pre-processing orchestrator run before the AI agent starts.
Works for every skill (installed skills, newly learned skills, and auto style) without imposing style identity.
"""
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import speech_slips

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable
VIDEO_EXT = (".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi")
SHAKY_JITTER = 1.0  # quality.json jitter of hand-held shake; smooth pans stay under it


def progress(pct, label):
    print(f"[TIEN_DO {pct}% | {label}]", flush=True)


def run_cmd(cmd, cwd=None, show_stderr=False):
    env = {**os.environ, "PYTHONUTF8": "1"}
    res = subprocess.run(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=None if show_stderr else subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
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
    media_ext = (*VIDEO_EXT, ".mp3", ".wav", ".aac", ".m4a")
    out = []
    for p in paths:
        if os.path.isdir(p):
            for entry in sorted(os.listdir(p)):
                full = os.path.join(p, entry)
                if os.path.isfile(full) and entry.lower().endswith(media_ext):
                    out.append(full)
        elif os.path.isfile(p):
            out.append(p)
    return out


def _parse_fps(rate_str):
    if not rate_str or "/" not in str(rate_str):
        try:
            return float(rate_str or 0)
        except ValueError:
            return 0.0
    num, den = str(rate_str).split("/", 1)
    try:
        d = float(den)
        return float(num) / d if d > 0 else 0.0
    except ValueError:
        return 0.0


def probe_video_spec(path):
    """Return displayed video dimensions, fps, pixel format, bitrate, and audio presence."""
    if not os.path.isfile(path) or not path.lower().endswith(VIDEO_EXT):
        return None
    res = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=bit_rate:stream=codec_type,codec_name,pix_fmt,width,height,bit_rate,r_frame_rate,avg_frame_rate:stream_side_data=rotation:stream_tags=rotate",
            "-of", "json", path,
        ],
        capture_output=True, text=True,
    )
    if res.returncode != 0:
        return None
    try:
        info = json.loads(res.stdout or "{}")
    except json.JSONDecodeError:
        return None
    streams = info.get("streams") or []
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not v:
        return None
    w = int(v.get("width") or 0)
    h = int(v.get("height") or 0)
    rot = v.get("tags", {}).get("rotate")
    if rot is None:
        rot = next((sd.get("rotation") for sd in (v.get("side_data_list") or []) if "rotation" in sd), 0)
    try:
        if abs(int(float(rot or 0))) % 180 == 90:
            w, h = h, w
    except ValueError:
        pass
    bit_rate = int(v.get("bit_rate") or (info.get("format") or {}).get("bit_rate") or 0)
    fps = _parse_fps(v.get("avg_frame_rate")) or _parse_fps(v.get("r_frame_rate"))
    return {
        "pix_fmt": str(v.get("pix_fmt") or "").lower(),
        "codec": str(v.get("codec_name") or "").lower(),
        "width": w,
        "height": h,
        "fps": fps,
        "bit_rate": bit_rate,
        "has_audio": any(s.get("codec_type") == "audio" for s in streams),
    }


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
    voice = expand_sources(inp.get("voice", []))
    skill_dir = inp.get("skill_dir") or ""
    skill_id = inp.get("skill_id") or "auto"
    shared_assets_dir = inp.get("shared_assets_dir") or ""

    main_sources = a_roll or voice
    if not main_sources or not probe_valid_media(main_sources[0]):
        print("[SKIP_PREPROCESS] Nguồn không phải file media thực.", flush=True)
        return

    os.environ["CAPCUT_DRAFTS"] = capcut_dir

    # Without A-roll there is no raw draft to seed: the voice files are the clock and plan.json builds the project.
    draft_file = os.path.join(capcut_dir, "project", "draft_content.json")
    if a_roll and not os.path.exists(draft_file):
        progress(8, "Tạo project CapCut mẫu")
        run_cmd(["node", capcut_tool, "seed", capcut_dir, *a_roll], cwd=order_dir)

    progress(14, "Tách audio, giọng đọc và khung hình A-roll" if voice else "Tách audio và khung hình A-roll")
    if not os.path.exists(os.path.join(work_dir, "clips.json")):
        cmd = [PY, os.path.join(HERE, "prepare_media.py"), "--drafts-dir", capcut_dir, "--project", "order"]
        if voice:
            cmd += ["--voice", *voice] + ([] if a_roll else ["--voice-only"])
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
        # The order's glossary steers Whisper toward the right spelling of names, codes and prices.
        os.environ["WHISPER_PROMPT"] = inp.get("glossary") or ""
        run_cmd([PY, os.path.join(HERE, "transcribe_media.py"), "audio.wav", model_name, "--device", device_pref], cwd=work_dir,
                show_stderr=True)  # its queue line tells the agent that the wait is not a hang

    def run_broll_scan():
        qual_path = os.path.join(broll_dir, "quality.json")
        if not os.path.exists(qual_path):
            run_cmd([PY, os.path.join(HERE, "quality_media.py"), *b_roll], cwd=broll_dir)
        if not os.path.exists(os.path.join(broll_dir, "catalog.json")):
            run_cmd([PY, os.path.join(HERE, "catalog_media.py"), *b_roll], cwd=broll_dir)
        if not os.path.isdir(os.path.join(broll_dir, "grids")):
            run_cmd([PY, os.path.join(HERE, "catalog_media.py"), "--grids"], cwd=broll_dir)

    if need_whisper and b_roll:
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
    write_summary(work_dir, order_dir, broll_dir, skill_id, skill_dir, capcut_tool, shared_assets_dir,
                  apply_cmd=inp.get("apply_cmd") or "")
    print("PREPROCESS_DONE", flush=True)


def list_dir_files(d):
    if not d or not os.path.isdir(d):
        return []
    out = []
    for root, _, fs in sorted(os.walk(d)):
        for f in sorted(fs):
            out.append(os.path.relpath(os.path.join(root, f), d).replace("\\", "/"))
    return out


def write_summary(work_dir, order_dir, broll_dir, skill_id, skill_dir, capcut_tool, shared_assets_dir, apply_cmd=""):
    clips = json.load(open(os.path.join(work_dir, "clips.json"), encoding="utf-8"))
    transcript = json.load(open(os.path.join(work_dir, "transcript.json"), encoding="utf-8"))

    aroll_sheets = sorted(f for f in os.listdir(work_dir) if f.startswith("sheet_") and f.endswith(".jpg"))
    broll_sheets = sorted(f"broll/{f}" for f in os.listdir(broll_dir) if (f.startswith("sheet_") or f.startswith("strip_")) and f.endswith(".jpg"))

    has_voice = any(c.get("voice") for c in clips)
    has_aroll = any(not c.get("voice") for c in clips)
    mode = ("A-roll + B-roll + giọng đọc riêng" if has_aroll else "CHỈ B-roll + giọng đọc (không có người dẫn)") if has_voice else "A-roll (+ B-roll)"
    lines = [
        f"# Tóm tắt tiền xử lý — Style: `{skill_id}`",
        "_(Hệ thống đã tiền xử lý xong: KHÔNG chạy lại seed, prepare, transcribe, catalog, footage_quality)_",
        "",
        f"**Dạng video: {mode}.**",
        *( ["_File giọng đọc đã chuẩn hoá âm lượng (-14.5 LUFS, lọc ồn + làm đều) vào `work/voice/` và nối SAU A-roll trên cùng trục raw: `audio.wav`, `transcript.json`, `C(tên_file, giây)` dùng chung cho cả hai. Đoạn `[GIỌNG ĐỌC]` không có hình, B-roll phải phủ kín._"] if has_voice else [] ),
        "",
        "## 1. Danh sách nguồn lời (`clips.json`)",
    ]
    for c in clips:
        tag = " [GIỌNG ĐỌC]" if c.get("voice") else ""
        lines.append(f"- `{c['name']}`{tag}: offset={c['offset']:.2f}s, dur={c['dur']:.2f}s, src={c['src']:.2f}s")

    lines += ["", "## 2. Transcript & Speech Onset (`audio.wav` -> `transcript.json`)"]
    if not transcript:
        lines.append("- *(Không phát hiện lời thoại hoặc video không có giọng nói — nếu style chỉ dùng hình + nhạc thì giữ nguyên A-roll theo nhịp hình.)*")
    else:
        word_lines = []
        for seg in transcript:
            ws = seg.get("w") or []
            if ws:
                os_s = seg.get("onset_s", seg["s"])
                os_e = seg.get("onset_e", seg["e"])
                toks = " ".join(f"{w['w']}({w['s']:.2f}-{w['e']:.2f})" for w in ws)
                word_lines.append(f"[{os_s:.2f}->{os_e:.2f}] {toks}")
        if word_lines:
            open(os.path.join(work_dir, "words.txt"), "w", encoding="utf-8").write("\n".join(word_lines) + "\n")
        lines.append("_`onset_s -> onset_e` đã căn tự động theo ngưỡng -35dB. Khoảng lặng >= 0.35s đánh dấu `[NGẮT]` để lọc take lặp._"
                     + (" _Mốc từng từ chi tiết có sẵn trong `work/words.txt` — đọc trực tiếp thay vì viết script lọc `transcript.json`._" if word_lines else ""))
        lines.append("_Nhãn `[TAKE LẶP]`, `[TAKE DỞ]`, `[NGHI WHISPER BỊA LỜI]`, `[TỪ ĐỆM]`, `[LẶP TỪ]` do máy tự dò từ transcript: chỉ là gợi ý, nghe lại `audio.wav` trước khi cắt._")
        slips = speech_slips.annotate(transcript)
        prev_end = 0.0
        for i, seg in enumerate(transcript):
            os_s = seg.get("onset_s", seg["s"])
            os_e = seg.get("onset_e", seg["e"])
            gap = os_s - prev_end
            if gap >= 0.35 and prev_end > 0:
                lines.append(f"  [NGẮT {gap:.2f}s]")
            notes = slips.get(i, [])
            # The slip tags say more than the generic retake flag, so it shows only when none applies.
            warn = " [NGHI VẤP/NÓI LẠI — kiểm tra & bỏ take dở]" if seg.get("suspect_retake") and not notes else ""
            lines.append(f"- `{os_s:.2f} -> {os_e:.2f}` (whisper {seg['s']:.2f}-{seg['e']:.2f}){warn}: {seg['t']}")
            lines.extend(f"  {n}" for n in notes)
            for a, b in seg.get("noise") or []:
                if [a, b] in (seg.get("foreign_voice") or []):
                    lines.append(f"  [GIỌNG NGƯỜI KHÁC {a:.2f}-{b:.2f}s — ví dụ người quay hô \"quay\"; onset đã đẩy qua, KHÔNG cắt vào đoạn này]")
                else:
                    lines.append(f"  [TIẾNG KHÔNG RÕ LỜI {a:.2f}-{b:.2f}s — có thể là đếm/vỗ tay trước/sau take; KHÔNG cắt vào đoạn này]")
            prev_end = os_e

    cat_file = os.path.join(broll_dir, "catalog.json")
    qual_file = os.path.join(broll_dir, "quality.json")
    if os.path.exists(cat_file):
        cat = json.load(open(cat_file, encoding="utf-8"))
        qual = {q["f"].replace("\\", "/"): q for q in json.load(open(qual_file, encoding="utf-8"))} if os.path.exists(qual_file) else {}
        lines += ["", "## 3. Danh sách B-roll & Chỉ số tham khảo (`broll/catalog.json` + `quality.json`)"]
        lines.append("_Lưu ý: Nhãn `[SHAKY]` / `[SOFT]` chỉ là gợi ý (cảnh xoá phông bokeh hoặc quay tối tự nhiên có sharp thấp vẫn dùng được nếu mắt nhìn `sheet`/`strip` đạt)._")
        lines.append("_`đẹp` = đoạn nét và chắc máy nhất của clip, tốt nhất đứng đầu; `có chuyển động` = lúc tay, người hoặc vật động trong khung (cần cảnh dùng sản phẩm thì xem đoạn này trước, dù `đẹp` chỉ chỗ khác; đôi khi chỉ là máy lia, lùi nhanh); "
                     "`cắt sẵn tại` = clip đã dựng, hình nhảy sang cảnh khác ở các giây đó: đừng lấy đoạn vắt qua; "
                     "`cùng cảnh #N` = quay cùng góc với clip #N nét hơn: đừng đặt hai clip này cạnh nhau, trừ khi hành động khác nhau. Máy chỉ đo hình, không hiểu nội dung: vẫn chọn theo lời đang nói._")
        number = {c["path"]: c["i"] for c in cat}
        for c in cat:
            q = qual.get(c["path"], {})
            sharp = q.get("sharp", "?")
            shake = q.get("shake", "?")
            flag = "OK"
            if q.get("jitter", 0) >= SHAKY_JITTER or ("jitter" not in q and isinstance(shake, (int, float)) and shake >= 3.0):
                flag = "SHAKY"
            elif isinstance(sharp, (int, float)) and sharp < 800:
                flag = "SOFT"
            lines.append(f"- `#{c['i']}` `{c['path']}` | {c['dur']}s | {c['dw']}x{c['dh']} | sharp={sharp}, shake={shake}, jitter={q.get('jitter', '?')} [{flag}]"
                         + "".join(f" | {label}: {', '.join(f'{a:g}-{b:g}s' for a, b in q[key])}" for key, label in (("best", "đẹp"), ("action", "có chuyển động")) if q.get(key))
                         + (f" | cắt sẵn tại: {', '.join(f'{t:g}s' for t in q['cuts'][:12])}{' …' if len(q['cuts']) > 12 else ''}" if q.get("cuts") else "")
                         + (f" | cùng cảnh #{number[q['same']]}" if q.get("same") in number else ""))

    has_grids = os.path.isdir(os.path.join(broll_dir, "grids"))
    lines += [
        "",
        "## 4. Ảnh cần xem (Contact Sheets)",
        f"- A-roll sheets: {', '.join(aroll_sheets) or '(không có)'}",
        *( ["- Ảnh lưới từng clip B-roll (8 khung có ghi giây, dùng để lập `broll_index.json` — KHÔNG cần đọc thêm `broll/sheet_*.jpg` / `broll/strip_*.jpg` để tránh trùng lặp): `broll/grids/clip_NNN.jpg` (NNN = số `#` ở mục 3)."]
           if has_grids else [f"- B-roll sheets/strips: {', '.join(broll_sheets) or '(không có)'}"] ),
        "",
    ]

    skill_assets = list_dir_files(os.path.join(skill_dir, "assets")) if skill_dir else []
    plan_json = os.path.join(order_dir, "capcut", "plan.json")
    demo_mp4 = os.path.join(order_dir, "output", "demo.mp4")
    render_mjs = os.path.normpath(os.path.join(HERE, "..", "..", "renderer", "render.mjs"))
    kit = os.path.normpath(os.path.join(HERE, "..", "skillkit"))
    has_plan_py = os.path.exists(os.path.join(work_dir, "plan.py"))
    lines += [
        *(["## 5. Tài nguyên của chính style đang dùng (ưu tiên theo `SKILL.md`)",
           (f"- Tài nguyên riêng trong `{os.path.join(skill_dir, 'assets')}`: {', '.join(skill_assets)}" if skill_assets
            else f"- Lấy từ kho dùng chung `{shared_assets_dir}`.")]
          if skill_dir else ["## 5. Style", "- Chưa gắn style: theo style bạn chọn hoặc phần mẫu của editor, như hướng dẫn trong yêu cầu."]),
        "",
        f"## 6. Quy trình & lệnh chuẩn của hệ thống (chi tiết: `{os.path.join(kit, 'PIPELINE.md')}`)",
        (f"- Viết `work/plan.py` rồi chạy trong `work/`: `python plan.py` (ghi `{plan_json}`), sửa hết `[WARN]`."
         if has_plan_py else f"- Viết `{plan_json}` theo đúng font, màu sắc, vị trí trong `SKILL.md` của skill này." if skill_dir
         else f"- Dựng bằng plan (không áp dụng khi dựng thẳng trong project CapCut): chạy trong `work/` lệnh `node \"{os.path.normpath(os.path.join(HERE, '..', 'skill.mjs'))}\" use <mã style đã chọn>` để có khung `plan.py` và thông số của style, viết lại các dòng rồi chạy `python plan.py` (ghi `{plan_json}`) và sửa hết `[WARN]`."),
        f"- Đo âm lượng quanh điểm cắt: `python \"{os.path.join(kit, 'onset.py')}\" <giây_đầu> <giây_cuối> ...`",
        f"- Kiểm tra `plan.json` (Safe-Zone, va chạm, tương phản, đè người, khoảng đen; `plan.py` tự chạy sẵn): `python \"{os.path.join(kit, 'audit.py')}\" \"{plan_json}\"`",
        f"- Ảnh xem trước plan trên khung hình thật (chạy trong `work/`, ghi `preview_*.jpg`): `python \"{os.path.join(kit, 'preview.py')}\" \"{plan_json}\"`",
        # The chat builds into the editor's own project instead of a new one.
        (f"- Dựng vào project CapCut của editor (1 lần sau khi QA đạt): `{apply_cmd}`" if apply_cmd
         else f"- Dựng CapCut: `node \"{capcut_tool}\" build \"{plan_json}\"`"),
        f"- Render video demo (Remotion, 1080x1920 30fps như bản xuất) kèm ảnh kiểm duyệt `work/demo_qa_*.jpg`: `node \"{render_mjs}\" \"{plan_json}\" \"{demo_mp4}\" --draft`",
    ]

    open(os.path.join(work_dir, "prep_summary.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
