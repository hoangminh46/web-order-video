"""Shared style-independent pre-processing orchestrator run before the AI agent starts.
Works for every skill (installed skills, newly learned skills, and auto style) without imposing style identity.
"""
import hashlib
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import speech_slips
import stabilize_media

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable
VIDEO_EXT = (".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi")
MAX_SHORT_SIDE = 1080
MAX_LONG_SIDE = 1920
MAX_FPS = 31.0
HEAVY_BITRATE_BPS = 20_000_000
_HW_ENCODER = None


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
            "-show_entries", "format=bit_rate:stream=codec_type,codec_name,pix_fmt,width,height,bit_rate,r_frame_rate,avg_frame_rate,color_transfer:stream_side_data=rotation:stream_tags=rotate",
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
        "transfer": str(v.get("color_transfer") or "").lower(),
        "hdr": str(v.get("color_transfer") or "").lower() in HDR_TRANSFERS,
    }


# HDR10 / Dolby Vision (PQ) and iPhone HDR (HLG): shown as-is on an SDR screen they look grey and washed out.
HDR_TRANSFERS = ("smpte2084", "arib-std-b67")


def hdr_to_sdr(transfer):
    """Tone-maps HDR to normal (BT.709) colour; keep in step with hdrToSdr in src/editor.js. Needs ffmpeg's zscale.
    The input is named outright so a file tagged only with its transfer (no primaries/matrix) still converts."""
    return (f"zscale=tin={transfer}:pin=bt2020:min=bt2020nc:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
            "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,")
_HAS_ZSCALE = None


def has_zscale():
    global _HAS_ZSCALE
    if _HAS_ZSCALE is None:
        res = subprocess.run(["ffmpeg", "-hide_banner", "-filters"], capture_output=True, text=True, errors="replace")
        _HAS_ZSCALE = " zscale " in (res.stdout or "")
    return _HAS_ZSCALE


# Codecs the browser (web editor, Remotion render) decodes; anything else must be converted.
BROWSER_CODECS = ("h264", "vp8", "vp9", "av1")


def needs_edit_proxy(spec, full=True):
    """True when footage uses a format the browser cannot play (10-bit, 4:2:2/4:4:4, HEVC, ProRes...),
    or, with full, also when it merely exceeds 1080p/30fps/20Mbps."""
    if not spec or spec["width"] <= 0 or spec["height"] <= 0:
        return False
    if spec.get("hdr"):
        return True
    pix = spec["pix_fmt"]
    if any(tok in pix for tok in ("422", "444", "10", "12", "16")):
        return True
    if spec.get("codec") and spec["codec"] not in BROWSER_CODECS:
        return True
    if not full:
        return False
    if min(spec["width"], spec["height"]) > MAX_SHORT_SIDE or max(spec["width"], spec["height"]) > MAX_LONG_SIDE:
        return True
    if spec.get("fps", 0) > MAX_FPS:
        return True
    return spec["bit_rate"] > HEAVY_BITRATE_BPS


def detect_hw_encoder():
    """Probe platform hardware H.264 encoder once per process (VideoToolbox on macOS, NVENC on Windows/Linux)."""
    global _HW_ENCODER
    if _HW_ENCODER is None:
        if sys.platform == "darwin":
            cand = ("h264_videotoolbox", ["-c:v", "h264_videotoolbox", "-b:v", "8M"])
        else:
            cand = ("h264_nvenc", ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21"])
        res = subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=128x128:d=0.1", "-c:v", cand[0], "-pix_fmt", "yuv420p", "-f", "null", "-"],
            capture_output=True,
        )
        _HW_ENCODER = cand[1] if res.returncode == 0 else []
    return _HW_ENCODER


def transcode_to_edit_mp4(src_path, out_path, hw_vcodec, hdr_transfer=""):
    """Transcode heavy footage to 1080p 30fps 8-bit 4:2:0 H.264/AAC with 1s GOP (no upscaling); HDR is tone-mapped to SDR."""
    if os.path.isfile(out_path) and probe_valid_media(out_path):
        return out_path
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    tmp_path = out_path + ".tmp.mp4"
    cpu_workers = min(6, max(2, (os.cpu_count() or 4) // 2))
    cpu_threads = max(2, (os.cpu_count() or 4) // cpu_workers + 1)
    encoders = ([hw_vcodec] if hw_vcodec else []) + [
        ["-c:v", "libx264", "-preset", "superfast", "-crf", "20", "-threads", str(cpu_threads)]
    ]
    tonemap = ""
    if hdr_transfer:
        if has_zscale():
            tonemap = hdr_to_sdr(hdr_transfer)
        else:
            print(f"[CANH_BAO] ffmpeg thiếu bộ lọc zscale: video HDR {os.path.basename(src_path)} sẽ bị bệt màu. "
                  "Xem mục Kiểm tra hệ thống trong Cài đặt.", flush=True)
    vf = (
        f"{tonemap}fps=30,"
        f"scale='if(gte(ih,iw),min({MAX_SHORT_SIDE},iw),min({MAX_LONG_SIDE},iw))':"
        f"'if(gte(ih,iw),min({MAX_LONG_SIDE},ih),min({MAX_SHORT_SIDE},ih))':"
        f"force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1"
    )

    for vcodec in encoders:
        cmd = [
            "ffmpeg", "-v", "error", "-y", "-i", src_path,
            "-vf", vf,
            "-pix_fmt", "yuv420p", *vcodec, "-g", "30", "-keyint_min", "30",
            *(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"] if tonemap else []),
            "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
            tmp_path,
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode == 0 and probe_valid_media(tmp_path):
            os.replace(tmp_path, out_path)
            return out_path
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    return src_path


def _is_uploaded_input(path, order_dir):
    if not order_dir:
        return False
    input_dir = os.path.abspath(os.path.join(order_dir, "input"))
    abs_p = os.path.abspath(path)
    try:
        return os.path.commonpath([input_dir, abs_p]) == input_dir and abs_p != input_dir
    except ValueError:
        return False


def normalize_heavy_sources(a_roll, b_roll, work_dir, order_dir=None, full=True):
    """Transcode heavy clips to 1080p 30fps in work/edit_media and remove heavy uploaded originals in input/."""
    broll_items = []
    for p in b_roll:
        if os.path.isdir(p):
            dir_videos = [
                os.path.join(d, fn)
                for d, _, fs in sorted(os.walk(p))
                for fn in sorted(fs)
                if fn.lower().endswith(VIDEO_EXT)
            ]
            broll_items.append((p, dir_videos))
        else:
            broll_items.append((p, [p] if os.path.isfile(p) else []))

    candidates = list(dict.fromkeys([*a_roll, *(f for _, fs in broll_items for f in fs)]))
    probe_workers = min(8, max(2, os.cpu_count() or 4))
    with ThreadPoolExecutor(max_workers=probe_workers) as pool:
        specs = dict(zip(candidates, pool.map(probe_video_spec, candidates)))
    heavy = [p for p, sp in specs.items() if needs_edit_proxy(sp, full)]
    if not heavy:
        return a_roll, b_roll, 0

    progress(5, f"Chuẩn hoá {len(heavy)} video nặng về 1080p 30fps")
    edit_dir = os.path.join(work_dir, "edit_media")
    hw_vcodec = detect_hw_encoder()
    targets = {}
    for src in heavy:
        tag = hashlib.sha1(os.path.abspath(src).encode("utf-8")).hexdigest()[:8]
        stem = os.path.splitext(os.path.basename(src))[0]
        targets[src] = os.path.join(edit_dir, f"{tag}-{stem}.mp4")

    mapped = {}
    workers = 3 if hw_vcodec else min(6, max(2, (os.cpu_count() or 4) // 2))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {src: pool.submit(transcode_to_edit_mp4, src, dst, hw_vcodec, specs[src]["transfer"] if specs[src]["hdr"] else "") for src, dst in targets.items()}
        for src, fut in futs.items():
            mapped[src] = fut.result()

    replaced_uploads = {}
    for src, dst in mapped.items():
        if dst != src and probe_valid_media(dst) and _is_uploaded_input(src, order_dir):
            try:
                os.remove(src)
                replaced_uploads[os.path.abspath(src)] = os.path.abspath(dst)
            except OSError:
                pass
    if replaced_uploads:
        with open(os.path.join(work_dir, "replaced_uploads.json"), "w", encoding="utf-8") as f:
            json.dump(replaced_uploads, f, ensure_ascii=False, indent=2)

    norm_a = [mapped.get(p, p) for p in a_roll]
    norm_b = []
    for orig, files in broll_items:
        if any(f in mapped for f in files):
            norm_b.extend(mapped.get(f, f) for f in files)
        else:
            norm_b.append(orig)
    converted = sum(1 for src, dst in mapped.items() if dst != src)
    return norm_a, norm_b, converted


def _key(path):
    return os.path.normcase(os.path.abspath(path))


def remap_sources(roots, mapped):
    """roots (files or folders) with mapped files swapped in; a folder holding one is listed file by file."""
    out = []
    for root in roots:
        if os.path.isdir(root):
            files = [os.path.join(d, f) for d, _, fs in sorted(os.walk(root)) for f in sorted(fs) if f.lower().endswith(VIDEO_EXT)]
            if any(_key(f) in mapped for f in files):
                out.extend(mapped.get(_key(f), f) for f in files)
                continue
        out.append(mapped.get(_key(root), root))
    return out


def stabilize_shaky(qual_path, out_dir):
    """Stabilize every B-roll clip quality.json rates shaky; its row then points at the copy and keeps the source in orig."""
    rows = json.load(open(qual_path, encoding="utf-8"))
    shaky = [q for q in rows if q.get("jitter", 0) >= stabilize_media.SHAKY_JITTER]
    if not shaky:
        return
    progress(30, f"Chống rung {len(shaky)} clip B-roll")
    vcodec = detect_hw_encoder()
    with ThreadPoolExecutor(max_workers=2) as pool:
        done = list(pool.map(lambda q: stabilize_media.stabilize(q["f"], stabilize_media.stable_path(q["f"], out_dir), vcodec), shaky))
    for q, dst in zip(shaky, done):
        if _key(dst) != _key(q["f"]):
            q["orig"], q["f"], q["stabilized"] = q["f"], dst.replace("\\", "/"), True
    json.dump(rows, open(qual_path, "w", encoding="utf-8"), ensure_ascii=False, indent=0)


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

    a_roll, b_roll, converted_count = normalize_heavy_sources(a_roll, b_roll, work_dir, order_dir, bool(inp.get("edit_proxy")))
    os.environ["CAPCUT_DRAFTS"] = capcut_dir

    # Without A-roll there is no raw draft to seed: the voice files are the clock and plan.json builds the project.
    draft_file = os.path.join(capcut_dir, "project", "draft_content.json")
    if a_roll and not os.path.exists(draft_file):
        progress(8, "Tạo project CapCut mẫu")
        run_cmd(["node", capcut_tool, "seed", capcut_dir, *a_roll], cwd=order_dir)

    progress(14, "Tách audio, giọng đọc và khung hình A-roll" if voice else "Tách audio và khung hình A-roll")
    plan_tpl = os.path.join(skill_dir, "scripts", "plan_template.py") if skill_dir else ""
    skill_scripts = os.path.join(skill_dir, "scripts") if skill_dir else ""
    if not os.path.exists(os.path.join(work_dir, "clips.json")):
        cmd = [PY, os.path.join(HERE, "prepare_media.py"), "--drafts-dir", capcut_dir, "--project", "order"]
        if voice:
            cmd += ["--voice", *voice] + ([] if a_roll else ["--voice-only"])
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
        # The order's glossary steers Whisper toward the right spelling of names, codes and prices.
        os.environ["WHISPER_PROMPT"] = inp.get("glossary") or ""
        run_cmd([PY, os.path.join(HERE, "transcribe_media.py"), "audio.wav", model_name, "--device", device_pref], cwd=work_dir)

    def run_broll_scan():
        # Shake is measured first so the catalog, grids and plan all point at the stabilized copies.
        qual_path = os.path.join(broll_dir, "quality.json")
        if not os.path.exists(qual_path):
            run_cmd([PY, os.path.join(HERE, "quality_media.py"), *b_roll], cwd=broll_dir)
            stabilize_shaky(qual_path, os.path.join(broll_dir, "stable"))
        if not os.path.exists(os.path.join(broll_dir, "catalog.json")):
            stable = {_key(q["orig"]): q["f"] for q in json.load(open(qual_path, encoding="utf-8")) if q.get("orig")}
            run_cmd([PY, os.path.join(HERE, "catalog_media.py"), *remap_sources(b_roll, stable)], cwd=broll_dir)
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
    write_summary(work_dir, order_dir, broll_dir, skill_id, skill_dir, capcut_tool, shared_assets_dir, converted_count,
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


def write_summary(work_dir, order_dir, broll_dir, skill_id, skill_dir, capcut_tool, shared_assets_dir, converted_count=0, apply_cmd=""):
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
        *( [f"_(Đã chuẩn hoá {converted_count} video nguồn nặng về chuẩn 1080p 30fps H.264 8-bit trong `work/edit_media/` để CapCut dựng mượt.)_"] if converted_count else [] ),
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
        for c in cat:
            q = qual.get(c["path"], {})
            sharp = q.get("sharp", "?")
            shake = q.get("shake", "?")
            flag = "OK"
            if q.get("stabilized"):
                flag = f"ĐÃ CHỐNG RUNG, gốc: {q['orig']}"
            elif q.get("jitter", 0) >= stabilize_media.SHAKY_JITTER or ("jitter" not in q and isinstance(shake, (int, float)) and shake >= 3.0):
                flag = "SHAKY"
            elif isinstance(sharp, (int, float)) and sharp < 800:
                flag = "SOFT"
            lines.append(f"- `#{c['i']}` `{c['path']}` | {c['dur']}s | {c['dw']}x{c['dh']} | sharp={sharp}, shake={shake}, jitter={q.get('jitter', '?')} [{flag}]")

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
        *(["## 5. Tài nguyên của chính style đang dùng (ƯU TIÊN TUYỆT ĐỐI theo `style.md`)",
           f"- Tài nguyên trong `{os.path.join(skill_dir, 'assets')}`: {', '.join(skill_assets) or '(xem mô tả trong SKILL.md / draft_analysis.json)'}"]
          if skill_dir else ["## 5. Style", "- Chưa gắn style: theo style bạn chọn hoặc phần mẫu của editor, như hướng dẫn trong yêu cầu."]),
        "",
        f"## 6. Quy trình & lệnh chuẩn của hệ thống (chi tiết: `{os.path.join(kit, 'PIPELINE.md')}`)",
        (f"- Viết `work/plan.py` rồi chạy trong `work/`: `python plan.py` (ghi `{plan_json}`), sửa hết `[WARN]`."
         if has_plan_py else f"- Viết `{plan_json}` theo đúng font, màu sắc, vị trí trong `style.md` của skill này." if skill_dir
         else f"- Dựng bằng plan (không áp dụng khi dựng thẳng trong project CapCut): chép `scripts/plan_template.py` của style đã chọn thành `work/plan.py`, đổi `__SCRIPTS__` thành thư mục `scripts` của style đó, rồi chạy `python plan.py` trong `work/` (ghi `{plan_json}`) và sửa hết `[WARN]`."),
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
