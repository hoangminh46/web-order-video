"""Quick read of many clips to find which ones matter: a draft of what is said in each, from a light Whisper model.

Drafts are kept per file in the footage cache, shared by every chat and project on the machine. They only choose clips:
wording and cut points still come from transcribe_media.py on the chosen ones.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys

import numpy as np

from heavy_queue import heavy_slot
from speech_slips import HALLUCINATION_PHRASES
from transcribe_media import MLX_MODELS, _load_faster_whisper, plan_backends, detect_hardware

SR = 16000
VERSION = 1  # part of the cache key: raise it when the drafts below would come out different
APP_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.environ.get("FOOTAGE_CACHE_DIR") or os.path.join(APP_ROOT, "data", "footage-cache")
QUICK = os.environ.get("WHISPER_QUICK_MODEL") or "large-v3-turbo"
MAIN = os.environ.get("WHISPER_MODEL") or "large-v3"
# What Whisper writes over room noise. People do say the sign-offs, so a clip with nothing else is only listed apart, words shown.
STOCK = (*HALLUCINATION_PHRASES, "đã theo dõi", "hẹn gặp lại")


def cache_file(path):
    # Name, size and time rather than the full path: the same card copied elsewhere is not read again.
    st = os.stat(path)
    key = f"{VERSION}|{QUICK}|{os.path.basename(path)}|{st.st_size}|{int(st.st_mtime)}"
    return os.path.join(CACHE, hashlib.sha1(key.encode()).hexdigest() + ".json")


def load_cached(path):
    try:
        with open(cache_file(path), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def save_cached(path, draft):
    out = cache_file(path)
    os.makedirs(CACHE, exist_ok=True)
    tmp = f"{out}.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(draft, f, ensure_ascii=False)
    os.replace(tmp, out)


def read_audio(path):
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
    info = json.loads(probe.stdout or "{}")
    if probe.returncode or not info.get("format"):
        raise RuntimeError((probe.stderr or "không đọc được file").strip()[-200:])
    dur = float(info["format"].get("duration") or 0)
    if not any(s.get("codec_type") == "audio" for s in info.get("streams", [])):
        return dur, np.zeros(0, np.float32)
    res = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True)
    if res.returncode:
        raise RuntimeError(res.stderr.decode("utf-8", "replace").strip()[-200:])
    return dur, np.frombuffer(res.stdout, np.float32)


def speech_chunks(audio):
    from faster_whisper.vad import VadOptions, get_speech_timestamps
    if not len(audio):
        return []
    return [(c["start"], c["end"]) for c in get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=500, speech_pad_ms=200))]


def original_time(t, chunks):
    """Seconds in the clip for a moment in its speech joined without the silences."""
    at = t * SR
    for a, b in chunks:
        if at <= b - a:
            return round((a + at) / SR, 1)
        at -= b - a
    return round(chunks[-1][1] / SR, 1)


def make_engine(backend, compute_type, model, threads):
    # No carried-over context and few retries: a retake must not echo the previous one, and a loop must not eat minutes.
    options = {"language": "vi", "condition_on_previous_text": False, "temperature": (0.0, 0.4)}
    if backend == "mlx":
        import mlx_whisper
        repo = MLX_MODELS.get(model, model)
        return lambda audio: [(s["start"], s["end"], s["text"]) for s in mlx_whisper.transcribe(audio, path_or_hf_repo=repo, **options)["segments"]]
    whisper = _load_faster_whisper(model, backend, compute_type, threads)
    return lambda audio: [(s.start, s.end, s.text) for s in whisper.transcribe(audio, beam_size=1, **options)[0]]


class Reader:
    """Transcribes with the first model and backend that work here; the light model may still have to be downloaded."""

    def __init__(self):
        hw = detect_hardware()
        self.plans = [(b, c, m, hw["cpu_threads"]) for b, c in plan_backends(os.environ.get("WHISPER_DEVICE", "auto"), hw)
                      for m in dict.fromkeys((QUICK, MAIN))]
        self.engine = None

    def __call__(self, audio):
        while True:
            try:
                self.engine = self.engine or make_engine(*self.plans[0])
                return self.engine(audio)
            except Exception as exc:
                if len(self.plans) == 1:
                    raise
                print(f"[whisper] {self.plans[0][2]} trên {self.plans[0][0]} lỗi ({exc}), thử cách khác.", file=sys.stderr, flush=True)
                self.plans.pop(0)
                self.engine = None


def draft_of(path, read):
    dur, audio = read_audio(path)
    chunks = speech_chunks(audio)
    lines = []
    if chunks:
        joined = np.concatenate([audio[a:b] for a, b in chunks])
        lines = [[original_time(s, chunks), original_time(e, chunks), t.strip()] for s, e, t in read(joined) if t.strip()]
    return {"dur": round(dur, 1), "speech": round(sum(b - a for a, b in chunks) / SR, 1), "lines": lines}


def scan(paths, read=None):
    """{path: draft}; a clip that cannot be read gets {"error": ...} and is tried again next time."""
    drafts = {p: load_cached(p) for p in paths}
    todo = [p for p in paths if drafts[p] is None]
    print(f"Đọc lướt {len(paths)} clip: {len(paths) - len(todo)} đã có sẵn, {len(todo)} cần đọc.", flush=True)
    if not todo:
        return drafts
    with heavy_slot("transcribe"):
        read = read or Reader()
        for n, p in enumerate(todo, 1):
            # Another chat may have read the same footage while this one waited its turn.
            drafts[p] = load_cached(p)
            if drafts[p] is None:
                try:
                    drafts[p] = draft_of(p, read)
                    save_cached(p, drafts[p])
                except Exception as exc:
                    drafts[p] = {"error": str(exc)}
            if n % 10 == 0 or n == len(todo):
                print(f"  {n}/{len(todo)}", flush=True)
    return drafts


def report(drafts):
    names = [os.path.basename(p) for p in drafts]
    label = lambda p: os.path.basename(p) if names.count(os.path.basename(p)) == 1 else p
    said = [p for p, d in drafts.items() if any(not any(s in t.lower() for s in STOCK) for _, _, t in d.get("lines", []))]
    silent = [p for p, d in drafts.items() if p not in said and "error" not in d]
    failed = [p for p, d in drafts.items() if "error" in d]
    out = ["# Đọc lướt footage",
           "_Bản nháp từ model nhẹ, CHỈ để chọn clip: chữ có thể sai và sót, không dùng để cắt giọng hay viết phụ đề._",
           "", f"## Có lời ({len(said)} clip)"]
    for p in said:
        d = drafts[p]
        out += ["", f"### {label(p)} · dài {d['dur']}s · lời {d['speech']}s", *(f"- [{s}-{e}] {t}" for s, e, t in d["lines"])]
    out += ["", f"## Không nghe thấy lời ({len(silent)} clip, thường là B-roll)", *(f"- {label(p)} · {drafts[p]['dur']}s" + "".join(f" · có thể máy bịa: {t}" for _, _, t in drafts[p]["lines"]) for p in silent)]
    if failed:
        out += ["", f"## Không đọc được ({len(failed)} clip)", *(f"- {label(p)}: {drafts[p]['error']}" for p in failed)]
    return "\n".join(out) + "\n"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("list", help="JSON file holding the media paths")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    with open(args.list, encoding="utf-8") as f:
        result = scan(json.load(f))
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(report(result))
    print(f"Đọc {args.out} để chọn clip.")
