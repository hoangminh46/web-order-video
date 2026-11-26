"""Vietnamese word timings with local faster-whisper large-v3 (CPU). Writes audio16k.wav and transcript.json to the
current folder and prints each line as it finishes. About 3x slower than the audio on this machine, so run it in the
background.

    PYTHONUTF8=1 python transcribe.py VIDEO
    PYTHONUTF8=1 python transcribe.py --words 5.5 9.3 20.5 23.3     (word timings of the ranges, from transcript.json)
"""
import json
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")


def words(pairs):
    T = json.load(open("transcript.json", encoding="utf-8"))
    for a, b in zip(pairs[::2], pairs[1::2]):
        ws = [w for s in T for w in s["w"] if w["s"] >= a - 0.3 and w["e"] <= b + 0.3]
        print(f"[{a}-{b}] " + " ".join(f"{w['w']}@{w['s']:.2f}-{w['e']:.2f}" for w in ws))


def compute_aligned_segments(segments, audio, sr):
    """Snap each segment's start/end to the actual 0.05s speech onset/offset (>= -35 dB)."""
    import numpy as np
    step = int(0.05 * sr)
    n_steps = len(audio) // step
    if n_steps == 0:
        return []
    frames = audio[:n_steps * step].reshape(n_steps, step)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    db = 20.0 * np.log10(np.maximum(1e-6, rms))

    def snap_start(t_guess, t_limit_low, t_limit_high):
        i0 = max(0, int(max(0.0, t_limit_low) / 0.05))
        i1 = min(n_steps - 1, int(max(t_guess, t_limit_high) / 0.05))
        ig = min(n_steps - 1, max(0, int(t_guess / 0.05)))
        # Search forward/around Whisper start for the first 0.05s step >= -35 dB.
        for idx in range(max(i0, ig - 2), i1 + 1):
            if db[idx] >= -35.0:
                return round(max(0.0, idx * 0.05 - 0.05), 2)
        return round(t_guess, 2)

    def snap_end(t_guess, t_limit_low, t_limit_high):
        i0 = max(0, int(max(0.0, t_limit_low) / 0.05))
        i1 = min(n_steps - 1, int(t_limit_high / 0.05))
        ig = min(n_steps - 1, max(0, int(t_guess / 0.05)))
        for idx in range(min(i1, ig + 4), i0 - 1, -1):
            if db[idx] >= -35.0:
                return round(min(len(audio) / sr, (idx + 1) * 0.05 + 0.05), 2)
        return round(t_guess, 2)

    aligned = []
    for k, seg in enumerate(segments):
        prev_e = segments[k - 1]["e"] if k > 0 else 0.0
        next_s = segments[k + 1]["s"] if k + 1 < len(segments) else len(audio) / sr
        ws = seg["w"][0]["s"] if seg["w"] else seg["s"]
        we = seg["w"][-1]["e"] if seg["w"] else seg["e"]
        a = snap_start(ws, max(prev_e, ws - 0.25), min(we, ws + 0.65))
        b = snap_end(we, a + 0.05, min(next_s, we + 0.35))
        aligned.append({"s": seg["s"], "e": seg["e"], "onset_s": a, "onset_e": b, "t": seg["t"], "w": seg["w"]})
    return aligned


def main():
    if sys.argv[1] == "--words":
        return words([float(x) for x in sys.argv[2:]])
    import soundfile as sf
    from faster_whisper import WhisperModel
    src_arg = sys.argv[1]
    if src_arg.lower().endswith(".wav") and os.path.exists(src_arg):
        wav_path = src_arg
    else:
        wav_path = "audio16k.wav"
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src_arg, "-map", "0:a:0",
                        "-ac", "1", "-ar", "16000", wav_path], check=True)
    audio, sr = sf.read(wav_path, dtype="float32")   # an array: PyAV's open() fails on this machine
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    model_name = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("-") else "large-v3"
    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=12)
    segs, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5)
    out = []
    for s in segs:
        out.append({"s": s.start, "e": s.end, "t": s.text.strip(),
                    "w": [{"w": w.word.strip(), "s": w.start, "e": w.end} for w in s.words]})
        print(f"{s.start:7.2f}-{s.end:7.2f} {s.text.strip()}", flush=True)
    aligned = compute_aligned_segments(out, audio, sr)
    json.dump(aligned, open("transcript.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)


if __name__ == "__main__":
    main()
