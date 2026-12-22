"""Learn a reusable style from finished videos (MP4, no CapCut project): measured cut rhythm and look, plus strips of
consecutive frames the AI reads to write the text styles, fonts and transitions a video file cannot give back.

    python learn-video.py --learn --video a.mp4 [--video b.mp4] --out-dir <skill_dir> --skill-id <id> [--label ..] [--hint ..]

Writes the same skill layout as learn-capcut.py (skill.json, SKILL.md, references/style.md, references/style_profile.json,
references/draft_analysis.json, scripts/plan_template.py) so orders and the style check use it the same way.
Cut detection is a port of HyperFrames' measure/cuts.ts (Apache-2.0, https://github.com/heygen-com/hyperframes).
"""
import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "preprocess"))
from run import probe_video_spec  # noqa: E402
from style_profile import combine, compare, measure, rules_markdown  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")
SHARED_DIR = os.path.abspath(os.path.join(HERE, "..", "assets", "shared"))
REGISTRY_TS = os.path.abspath(os.path.join(HERE, "..", "renderer", "src", "registry.ts"))

# --- cut detection (HyperFrames measure/cuts.ts) ---------------------------------------------------------------
SIG_W, SIG_H = 64, 36
CUT_LEVEL, CUT_RATIO = 12, 4
SOFT_LEVEL, SOFT_RATIO, SOFT_ALONE = 10, 8, 4
NEIGHBOURS = 12
HELD_CHANGE, MIN_MOVING_BURSTS, HELD_SHARE, HELD_RATIO = 0.5, 4, 0.6, 3
MAX_CUT_FRAMES, FLASH_FRAMES, RETURNED, SAME_TONES, IN_MOTION = 3, 4, 0.4, 0.8, 0.3
# The profile only keeps what a video file shows reliably; text, SFX and music rules come from the AI's reading.
VIDEO_METRICS = ("shot_median", "cuts_per_10s", "cover")


def signatures(path):
    """Every frame as SIG_H x SIG_W grey levels (ffmpeg applies the rotation tag)."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-an", "-vf", f"scale={SIG_W}:{SIG_H}:flags=area,format=gray",
                          "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    n = len(raw) // (SIG_W * SIG_H)
    return np.frombuffer(raw[:n * SIG_W * SIG_H], dtype=np.uint8).reshape(n, SIG_H * SIG_W).astype(np.int16)


def _mad(a, b):
    return float(np.abs(a - b).mean())


def _neighbours(diffs, i, end=None):
    end = i + 1 if end is None else end
    return diffs[max(1, i - NEIGHBOURS):i] + diffs[end:end + NEIGHBOURS]


def _moving(around):
    return [d for d in around if d >= HELD_CHANGE]


def _is_held(around):
    """Animation on twos: the picture moves and holds in turn, so the median reads as no motion at all."""
    bursts = [d for k, d in enumerate(around) if d >= HELD_CHANGE and (around[k - 1] if k else 0) < HELD_CHANGE]
    return len(bursts) >= MIN_MOVING_BURSTS and len(_moving(around)) <= HELD_SHARE * len(around)


def _median(values):
    return sorted(values)[len(values) // 2] if values else 0


def _typical(around):
    return max(1, _median(_moving(around) if _is_held(around) else around))


def cuts_in(diffs):
    out = []
    for i, d in enumerate(diffs):
        if i == 0:
            continue
        around = _neighbours(diffs, i)
        ratio = HELD_RATIO if _is_held(around) else CUT_RATIO
        if d >= CUT_LEVEL and d >= ratio * _typical(around):
            soft = False
        elif d >= SOFT_LEVEL and d >= SOFT_RATIO * max(1, _median(around)) and d >= SOFT_ALONE * max([0, *around]):
            soft = True
        else:
            continue
        last = out[-1] if out else None
        if last and i == last["frame"] + last["frames"]:
            last["frames"] += 1
            last["change"] = max(last["change"], d)
            last["soft"] = last["soft"] and soft
        else:
            out.append({"frame": i, "frames": 1, "change": d, "soft": soft})
    return out


_MOVE_MAPS = None


def _move_maps():
    """Pixel index maps of the frame zoomed 0.8-1.25x about the centre and shifted, edges held."""
    global _MOVE_MAPS
    if _MOVE_MAPS is None:
        ys, xs = np.mgrid[0:SIG_H, 0:SIG_W]
        cx, cy = (SIG_W - 1) / 2, (SIG_H - 1) / 2
        maps = []
        for s in np.arange(0.8, 1.2501, 0.025):
            for dx in range(-6, 7):
                for dy in range(-4, 5):
                    sy = np.clip(np.round((ys - cy - dy) / s + cy), 0, SIG_H - 1).astype(np.int32)
                    sx = np.clip(np.round((xs - cx - dx) / s + cx), 0, SIG_W - 1).astype(np.int32)
                    maps.append((sy * SIG_W + sx).ravel())
        _MOVE_MAPS = np.stack(maps)
    return _MOVE_MAPS


def _moved_change(before, after):
    return float(np.abs(before[_move_maps()] - after).mean(axis=1).min())


def _tones(f):
    return np.bincount(f >> 4, minlength=16) / len(f)


def cut_kind(frames, diffs, c):
    """'flash' (the picture comes back), 'fast' (a whip, a fast camera move or a dissolve) or None for a new shot."""
    end = c["frame"] + c["frames"]
    if c["frames"] > MAX_CUT_FRAMES:
        before = _tones(frames[c["frame"] - 1])
        whip = all(np.minimum(before, _tones(f)).sum() >= SAME_TONES for f in frames[c["frame"]:end + 1])
        return "fast" if _is_held(_neighbours(diffs, c["frame"], end)) or whip else None

    def back(a, b):
        return 0 <= a < len(frames) and 0 <= b < len(frames) and _mad(frames[a], frames[b]) < RETURNED * c["change"]

    if any(back(c["frame"] - 1, end - 1 + k) or back(c["frame"] - k, end) for k in range(1, FLASH_FRAMES + 1)):
        return "flash"
    in_motion = min(diffs[c["frame"] - 1], diffs[end] if end < len(diffs) else 0) >= IN_MOTION * c["change"]
    if in_motion and _moved_change(frames[c["frame"] - 1], frames[end - 1]) < RETURNED * c["change"]:
        return "fast"
    return None


def find_cuts(frames):
    """Frame indexes where a new shot starts."""
    # shortcut: HyperFrames' isEdgeExit (an object leaving the frame) is not ported, so such a moment can read as a cut.
    diffs = [0.0] + [_mad(frames[i - 1], frames[i]) for i in range(1, len(frames))]
    return [c["frame"] for c in cuts_in(diffs) if cut_kind(frames, diffs, c) is None]


# --- what the AI looks at ---------------------------------------------------------------------------------------
def frame_strip(video, at, count, out, cols=None, width=240, fps=None):
    """`count` frames from second `at` (consecutive, or sampled at `fps`), tiled in one image."""
    cols = cols or count
    vf = (f"fps={fps}," if fps else "") + f"scale={width}:-2,tile={cols}x{-(-count // cols)}"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{max(0.0, at):.3f}", "-i", video, "-vf", vf, "-frames:v", "1", out],
                   capture_output=True)
    return out if os.path.isfile(out) else None


def look(video, dur):
    """Mean brightness, contrast and saturation over 12 frames: a rough read of the grade."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", video, "-an", "-vf", f"fps=12/{max(dur, 1):.2f},scale=64:64,format=bgr24",
                          "-f", "rawvideo", "-"], capture_output=True).stdout
    n = len(raw) // (64 * 64 * 3)
    if not n:
        return {}
    frames = np.frombuffer(raw[:n * 64 * 64 * 3], dtype=np.uint8).reshape(n, 64, 64, 3)
    hi, lo = frames.max(axis=-1).astype(float), frames.min(axis=-1)
    sat = np.where(hi > 0, (hi - lo) / np.maximum(hi, 1) * 255, 0)  # HSV saturation
    luma = frames[..., 2] * 0.299 + frames[..., 1] * 0.587 + frames[..., 0] * 0.114
    return {"brightness": round(float(luma.mean()), 1), "contrast": round(float(luma.std()), 1),
            "saturation": round(float(sat.mean()), 1)}


def _reference_sheet(video, refs_dir, name):
    spec = importlib.util.spec_from_file_location("learn_capcut", os.path.join(HERE, "learn-capcut.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    sheet = mod.build_reference_sheet(video, [], refs_dir)
    if sheet and name != "reference_sheet.jpg":
        os.replace(sheet, os.path.join(refs_dir, name))
        return os.path.join(refs_dir, name)
    return sheet


def analyse(video, refs_dir, k):
    spec = probe_video_spec(video)
    if not spec:
        raise SystemExit(f"Không đọc được video: {video}")
    dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video],
                               capture_output=True, text=True).stdout.strip() or 0)
    frames = signatures(video)
    fps = spec["fps"] or (len(frames) / dur if dur else 30)
    cuts = [round(f / fps, 3) for f in find_cuts(frames)]
    starts = [0.0] + cuts
    events = [{"k": "main", "at": a, "dur": b - a, "zoom": False} for a, b in zip(starts, starts[1:] + [dur])]
    metrics = {key: v for key, v in measure(events, dur, (spec["width"], spec["height"]), None).items() if key in VIDEO_METRICS}

    frames_dir = os.path.join(refs_dir, "frames")
    os.makedirs(frames_dir, exist_ok=True)
    strips = []
    hook = frame_strip(video, 0, 12, os.path.join(frames_dir, f"v{k}_hook_0-2s.jpg"), cols=6, fps=6)
    end = frame_strip(video, max(0.0, dur - 3), 12, os.path.join(frames_dir, f"v{k}_end_last3s.jpg"), cols=6, fps=4)
    picks = cuts if len(cuts) <= 10 else [cuts[round(i * (len(cuts) - 1) / 9)] for i in range(10)]
    for n, t in enumerate(picks, 1):
        # Three frames before the cut and three after: how the shot leaves and the next one (and its text) arrives.
        s = frame_strip(video, t - 3 / fps, 6, os.path.join(frames_dir, f"v{k}_cut{n:02d}_{t:.2f}s.jpg"))
        if s:
            strips.append(s)
    sheet = _reference_sheet(video, refs_dir, "reference_sheet.jpg" if k == 1 else f"reference_sheet_{k}.jpg")
    shots = [b - a for a, b in zip(starts, starts[1:] + [dur])]
    return {
        "name": os.path.basename(video), "video": os.path.abspath(video),
        "canvas": [spec["width"], spec["height"]], "fps": round(fps, 3), "durationSeconds": round(dur, 2),
        "cuts": cuts, "metrics": metrics,
        "shots": {"count": len(shots), "minS": round(min(shots), 2), "maxS": round(max(shots), 2),
                  "first3sCuts": sum(1 for t in cuts if t < 3)},
        "look": look(video, dur),
        "images": {"referenceSheet": sheet, "hook": hook, "end": end, "cutStrips": strips},
    }


def _shared_list(sub, exts):
    root = os.path.join(SHARED_DIR, sub)
    out = []
    for d, _, fs in os.walk(root):
        out += [os.path.relpath(os.path.join(d, f), root).replace("\\", "/") for f in sorted(fs) if f.lower().endswith(exts)]
    return out


def learn(videos, out_dir, skill_id, label="", hint="", enabled=False, learned_hash=""):
    refs_dir = os.path.join(out_dir, "references")
    os.makedirs(refs_dir, exist_ok=True)
    samples = [analyse(v, refs_dir, k) for k, v in enumerate(videos, 1)]
    rules = combine([s["metrics"] for s in samples])
    measured = []
    for s in samples:
        score, misses = compare(rules, s["metrics"])
        measured.append({"name": s["name"], "canvas": s["canvas"], "speechSource": "không đo (học từ video)",
                         "metrics": s["metrics"], "score": score, "misses": misses})
    profile = {"version": 2, "speech": False, "samples": measured, "rules": rules, "motions": {}, "source": "video"}
    with open(os.path.join(refs_dir, "style_profile.json"), "w", encoding="utf-8") as f:
        json.dump(profile, f, ensure_ascii=False, indent=1)

    names = ", ".join(s["name"] for s in samples)
    analysis = {
        "source": "video", "projectName": names, "videos": [s["video"] for s in samples],
        "canvas": {"width": samples[0]["canvas"][0], "height": samples[0]["canvas"][1], "fps": samples[0]["fps"],
                   "durationSeconds": samples[0]["durationSeconds"]},
        "samples": samples,
        "sharedFonts": _shared_list("fonts", (".ttf", ".otf")),
        "sharedSfx": _shared_list("sfx", (".mp3", ".wav", ".m4a", ".aac")),
        "sharedMusic": _shared_list("music", (".mp3", ".wav", ".m4a", ".aac")),
        "transitionRegistry": REGISTRY_TS,
    }
    with open(os.path.join(refs_dir, "draft_analysis.json"), "w", encoding="utf-8") as f:
        json.dump(analysis, f, ensure_ascii=False, indent=2)

    display_label = label.strip() or skill_id
    style_hint = hint.strip() or f"Edit theo phong cách học từ video mẫu {names}."
    meta_file = os.path.join(out_dir, "skill.json")
    if not os.path.isfile(meta_file):
        with open(meta_file, "w", encoding="utf-8") as f:
            json.dump({"id": skill_id, "enabled": bool(enabled), "adminLabel": display_label, "hint": style_hint,
                       "capcutMode": "plan", "allowWebImages": False, "promptNote": "", "learnedFrom": f"video: {names}",
                       **({"learnedHash": learned_hash} if learned_hash else {})}, f, ensure_ascii=False, indent=2)

    def rel(p):
        return os.path.relpath(p, out_dir).replace("\\", "/") if p else "(không tạo được)"

    sample_lines = "\n".join(
        f"- `{s['name']}`: {s['canvas'][0]}x{s['canvas'][1]}, {s['fps']:g} fps, {s['durationSeconds']}s; {s['shots']['count']} shot "
        f"(ngắn nhất {s['shots']['minS']}s, dài nhất {s['shots']['maxS']}s, {s['shots']['first3sCuts']} lần cắt trong 3 giây đầu); "
        f"màu: sáng {s['look'].get('brightness')}, tương phản {s['look'].get('contrast')}, bão hoà {s['look'].get('saturation')} (thang 0-255)"
        for s in samples)
    image_lines = "\n".join(
        f"- `{s['name']}`: tổng quan `{rel(s['images']['referenceSheet'])}`, 2 giây đầu `{rel(s['images']['hook'])}`, "
        f"3 giây cuối `{rel(s['images']['end'])}`, {len(s['images']['cutStrips'])} dải quanh điểm cắt `references/frames/v{k}_cut*.jpg`"
        for k, s in enumerate(samples, 1))
    style_md = f"""# {display_label} (học từ video `{names}`)

> Học từ file video đã xuất, không có project CapCut: nhịp cắt và màu là số đo; font, chữ, hiệu ứng, SFX và nhạc phải
> xem ảnh để chọn cái gần nhất trong kho dùng chung (`{SHARED_DIR.replace(chr(92), '/')}`) và bộ hiệu ứng `{REGISTRY_TS.replace(chr(92), '/')}`.

{rules_markdown(profile)}
## Số đo từng video mẫu
{sample_lines}

## Ảnh để xem
{image_lines}

## Chữ trên hình (cần điền sau khi xem ảnh)
- Vai trò chữ (phụ đề / từ khoá / tiêu đề / thương hiệu): cỡ `px`, vị trí `y` `px`, màu hex, nền, viền, cách hiện ra.
- Font gần nhất trong kho dùng chung.

## Chuyển cảnh, SFX, nhạc (cần điền sau khi xem ảnh)
"""
    with open(os.path.join(refs_dir, "style.md"), "w", encoding="utf-8") as f:
        f.write(style_md)

    skill_md = f"""---
name: {skill_id}
description: {style_hint}
---

# {skill_id}

Skill học từ video mẫu `{names}` (`capcutMode: plan`), không có project CapCut.

Làm theo **quy trình chung của hệ thống** tại `<SKILLKIT>/PIPELINE.md` (đường dẫn in trong `work/prep_summary.md`): sửa `work/plan.py` (chép từ `scripts/plan_template.py`), chạy `python plan.py`, `preview.py`, `capcut.mjs build`, `render.mjs --draft`, tự duyệt và bàn giao. File này chỉ ghi phần riêng của `{skill_id}`.

Đọc phần luật ở dưới (luật cố định phải giữ, `references/style_profile.json` là bản số) và xem các ảnh trong `references/` để bám nhịp cắt, bố cục và kiểu chữ của mẫu.

Mẫu là video đã xuất nên không có tên font, hiệu ứng hay file âm thanh gốc. Nếu mục chữ, font, chuyển cảnh ở dưới còn ghi "cần điền": trước khi viết `plan.py`, xem `references/reference_sheet*.jpg` và `references/frames/*.jpg` (2 giây đầu, đoạn kết, 3 frame trước và sau mỗi điểm cắt) rồi tự chọn font gần nhất trong kho dùng chung, cỡ chữ và vị trí `y` theo px trên canvas, màu hex, kiểu chuyển cảnh, có SFX và nhạc nền hay không. Đặt các lựa chọn đó vào `FONT`, `STYLE`, `SFX`, `BGM` của `work/plan.py`, và ghi trong báo cáo rằng font và hiệu ứng là bản gần đúng.
"""
    with open(os.path.join(out_dir, "SKILL.md"), "w", encoding="utf-8") as f:
        f.write(skill_md)

    scripts_dir = os.path.join(out_dir, "scripts")
    os.makedirs(scripts_dir, exist_ok=True)
    skill_dir_norm = os.path.abspath(out_dir).replace("\\", "/")
    with open(os.path.join(scripts_dir, "plan_template.py"), "w", encoding="utf-8") as f:
        f.write(f'''"""Plan template for {skill_id} (built on skillkit/plancore.Plan), learned from sample videos.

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
FONT = find_font(["SVN-Product Sans Bold.otf", "arial.ttf"], ROOTS)  # nearest font to the sample's, from SKILL.md
BGM = {{}}  # name: find_asset(ROOTS, "music/<file>")
SFX = {{}}  # name: find_asset(ROOTS, "sfx/<file>")

# Text presets per role, read from the sample frames (SKILL.md).
STYLE = {{
    # "keyword": dict(size=90, y=1250, color="#FFFFFF", font=FONT),
}}

p = Plan(font=FONT, grade=False, sfx_map=SFX, bgm_map=BGM)

A = CLIPS[0]["name"]  # main clip from clips.json
p.aroll([
    (C(A, 0.0), C(A, 3.0)),
])
# p.broll("<full path from broll/catalog.json>", src=0.0, a=0.0, b=1.5)
# p.text("TỪ KHOÁ", a=0.2, b=2.5, max_w=900, **STYLE["keyword"])

p.finish("../capcut/plan.json")
''')
    print(json.dumps({"ok": True, "skillId": skill_id, "outDir": out_dir, "analysis": analysis}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--learn", action="store_true")
    ap.add_argument("--video", action="append", required=True, help="Finished sample video; repeat for several of one style")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--skill-id", required=True)
    ap.add_argument("--label", default="")
    ap.add_argument("--hint", default="")
    ap.add_argument("--enabled", action="store_true")
    ap.add_argument("--learned-hash", default="")
    args = ap.parse_args()
    if not shutil.which("ffmpeg"):
        print("Chưa có ffmpeg trên máy.", file=sys.stderr)
        sys.exit(2)
    for v in args.video:
        if not os.path.isfile(v):
            print(f"Không tìm thấy video mẫu: {v}", file=sys.stderr)
            sys.exit(2)
    learn(args.video, args.out_dir, args.skill_id, args.label, args.hint, args.enabled, args.learned_hash)


if __name__ == "__main__":
    main()
