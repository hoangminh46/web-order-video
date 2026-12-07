"""Shared media preparation: clips.json, audio.wav (if audio exists), A-roll sheet_N.jpg, and optional plan.py template.

Voice-over files join the same raw clock after the A-roll clips (marked "voice": true), so transcript.json, onset
and the skills' C()/T() cover them without a second timeline. Each one is loudness-normalised into work/voice/.
"""
import argparse
import json
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

from audio_master import process_voice

sys.stdout.reconfigure(encoding="utf-8")


def has_audio_stream(path):
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    return bool(res.stdout.strip())


def media_duration(path):
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    return float(res.stdout.strip())


def normalize_voice(index, path, out_dir="voice"):
    """Cleaned, levelled copy at the house voice level (audio_master), same as speech on camera after mastering."""
    os.makedirs(out_dir, exist_ok=True)
    stem = os.path.splitext(os.path.basename(path))[0]
    out = os.path.abspath(os.path.join(out_dir, f"{index:02d}-{stem}.wav"))
    if not os.path.exists(out) and process_voice(path, out) is None:
        raise SystemExit(f"Voice file is silent: {path}")
    return out


def draft_clips(drafts_dir, project):
    meta = json.load(open(os.path.join(drafts_dir, "root_meta_info.json"), encoding="utf-8"))
    hits = [e["draft_fold_path"] for e in meta["all_draft_store"] if e["draft_name"] == project]
    if not hits:
        raise SystemExit(f'No CapCut project named "{project}" in {drafts_dir}')
    target = hits[0]

    draft_file = next((os.path.join(target, n) for n in ("draft_content.json", "draft_info.json") if os.path.isfile(os.path.join(target, n))), os.path.join(target, "draft_content.json"))
    base = json.load(open(draft_file, encoding="utf-8"))
    if len(base["tracks"]) != 1 or base["tracks"][0]["type"] != "video":
        raise SystemExit("This project is already edited: it holds more than one raw video track.")

    mats = {m["id"]: m for m in base["materials"]["videos"]}
    clips, t = [], 0.0
    for s in sorted(base["tracks"][0]["segments"], key=lambda g: g["target_timerange"]["start"]):
        m = mats[s["material_id"]]
        src, d = s["source_timerange"]["start"] / 1e6, s["source_timerange"]["duration"] / 1e6
        clips.append({"name": m["material_name"], "path": m["path"], "offset": round(t, 6), "src": src, "dur": d})
        t += d
    return clips


def run_prepare(drafts_dir, project="order", plan_template=None, scripts_dir=None, voice=(), voice_only=False):
    clips = [] if voice_only else draft_clips(drafts_dir, project)
    t = sum(c["dur"] for c in clips)
    for i, v in enumerate(voice):
        if not has_audio_stream(v):
            raise SystemExit(f"Voice file has no audio stream: {v}")
        norm = normalize_voice(i, v)
        d = media_duration(norm)
        clips.append({"name": os.path.basename(v), "path": norm, "offset": round(t, 6), "src": 0.0, "dur": d, "voice": True})
        t += d
    video_clips = [c for c in clips if not c.get("voice")]

    json.dump(clips, open("clips.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    with open("list.txt", "w", encoding="utf-8") as f:
        for c in video_clips:
            quoted = c["path"].replace("'", "'\\''")
            f.write(f"file '{quoted}'\ninpoint {c['src']:.6f}\noutpoint {c['src'] + c['dur']:.6f}\n")

    conc = ["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "list.txt"]
    if clips and not voice and all(has_audio_stream(c["path"]) for c in clips):
        subprocess.run(conc + ["-map", "0:a:0", "-ac", "1", "-ar", "16000", "audio.wav"], check=True)
    elif clips and any(has_audio_stream(c["path"]) for c in clips):
        # Mixed audio/silent clips or video + voice files: extract per clip with silent fallback
        parts = []
        os.makedirs("_aparts", exist_ok=True)
        for i, c in enumerate(clips):
            out = f"_aparts/{i:04d}.wav"
            if has_audio_stream(c["path"]):
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{c['src']:.6f}", "-t", f"{c['dur']:.6f}",
                                "-i", c["path"], "-vn", "-ac", "1", "-ar", "16000", out], check=True)
            else:
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono",
                                "-t", f"{c['dur']:.6f}", out], check=True)
            parts.append(out)
        with open("_alist.txt", "w", encoding="utf-8") as f:
            for p in parts:
                f.write(f"file '{p}'\n")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "_alist.txt", "audio.wav"], check=True)

    os.makedirs("frames", exist_ok=True)
    if video_clips:
        subprocess.run(conc + ["-an", "-vf", "fps=1/2,scale=200:-2", "frames/%04d.jpg"], check=True)
    fs = sorted(f for f in os.listdir("frames") if f.endswith(".jpg"))
    if fs:
        font = None
        for cand in ("arial.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Helvetica.ttc",
                     "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
            try:
                font = ImageFont.truetype(cand, 18)
                break
            except OSError:
                continue
        if font is None:
            try:
                font = ImageFont.load_default(size=18)
            except TypeError:
                font = ImageFont.load_default()
        per, cols = 60, 12
        for n in range(0, len(fs), per):
            part = fs[n:n + per]
            w, h = Image.open("frames/" + part[0]).size
            sheet = Image.new("RGB", (cols * w, ((len(part) + cols - 1) // cols) * h))
            for i, fname in enumerate(part):
                im = Image.open("frames/" + fname)
                dr = ImageDraw.Draw(im)
                dr.rectangle((0, 0, 60, 22), fill="black")
                dr.text((3, 1), f"{(n + i) * 2}s", fill="yellow", font=font)
                sheet.paste(im, ((i % cols) * w, (i // cols) * h))
            sheet.save(f"sheet_{n // per}.jpg", quality=80)

    if plan_template and os.path.exists(plan_template) and not os.path.exists("plan.py"):
        src_txt = open(plan_template, encoding="utf-8").read()
        if scripts_dir:
            src_txt = src_txt.replace("__SCRIPTS__", scripts_dir.replace("\\", "/"))
        open("plan.py", "w", encoding="utf-8").write(src_txt)

    print(f"{len(clips)} clips, {t:.1f}s")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--drafts-dir", required=True)
    ap.add_argument("--project", default="order")
    ap.add_argument("--plan-template", default="")
    ap.add_argument("--scripts-dir", default="")
    ap.add_argument("--voice", nargs="*", default=[], help="voice-over files appended to the raw clock after the A-roll")
    ap.add_argument("--voice-only", action="store_true", help="no A-roll: the voice files are the whole raw clock")
    args = ap.parse_args()
    run_prepare(args.drafts_dir, args.project, args.plan_template or None, args.scripts_dir or None, args.voice, args.voice_only)
