"""Shared Whisper transcription + -35 dB speech-onset alignment. Handles silent audio gracefully."""
import json
import os
import subprocess
import sys

import numpy as np
import soundfile as sf

sys.stdout.reconfigure(encoding="utf-8")


def compute_aligned_segments(segments, audio, sr):
    """Snap each segment's start/end to the actual 0.05s speech onset/offset (>= -35 dB)."""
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


def transcribe_file(src_arg, model_name="large-v3"):
    if not os.path.exists(src_arg):
        json.dump([], open("transcript.json", "w", encoding="utf-8"))
        return []
    if src_arg.lower().endswith(".wav"):
        wav_path = src_arg
    else:
        wav_path = "audio16k.wav"
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src_arg, "-map", "0:a:0",
                        "-ac", "1", "-ar", "16000", wav_path], check=True)
    audio, sr = sf.read(wav_path, dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if len(audio) == 0 or float(np.max(np.abs(audio))) < 1e-4:
        json.dump([], open("transcript.json", "w", encoding="utf-8"))
        print("(Silent audio: 0 segments)")
        return []

    from faster_whisper import WhisperModel
    model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=12)
    segs, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5)
    out = []
    for s in segs:
        out.append({"s": s.start, "e": s.end, "t": s.text.strip(),
                    "w": [{"w": w.word.strip(), "s": w.start, "e": w.end} for w in s.words]})
        print(f"{s.start:7.2f}-{s.end:7.2f} {s.text.strip()}", flush=True)
    aligned = compute_aligned_segments(out, audio, sr)
    json.dump(aligned, open("transcript.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    return aligned


if __name__ == "__main__":
    src = sys.argv[1]
    mdl = sys.argv[2] if len(sys.argv) > 2 else "large-v3"
    transcribe_file(src, mdl)
