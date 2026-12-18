"""Loudness and pitch of audio.wav in 0.05 s steps around a cut, to set a piece's start just before the voice and its end just after.
Whisper's word starts can run 0.3-0.5 s early, so a start taken from them carries the tail of the previous word.
Pitch tells voices apart: a short sound whose Hz is far from the speaker's, before or after a brief pause, is someone
else (the camera operator saying "quay") and must stay outside the cut.
Run inside the order's work/ folder, or name the file with --wav:

    PYTHONUTF8=1 python onset.py 4.40 8.30 [12.80 17.20 ...] [--wav file.wav]   (prints second:dB/Hz, speech is about -35 dB and louder)
"""
import os
import sys

import numpy as np
import soundfile as sf

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voice_edge import SPEECH_DB, _f0  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")
args = sys.argv[1:]
wav = "audio.wav"
if "--wav" in args:
    k = args.index("--wav")
    wav = args[k + 1]
    del args[k:k + 2]
try:
    audio, sr = sf.read(wav, dtype="float32")
except Exception:
    # A video or m4a: let ffmpeg pull the sound out.
    import subprocess
    sr = 16000
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    audio = np.frombuffer(raw, np.float32)
if audio.ndim > 1:
    audio = audio.mean(axis=1)
v = [float(x) for x in args]
for a, b in zip(v[::2], v[1::2]):
    cells = []
    for t in np.arange(a, b, 0.05):
        x = audio[int(t * sr):int((t + 0.05) * sr)]
        db = 20 * np.log10(max(1e-6, float(np.sqrt(np.mean(x * x))))) if len(x) else -99
        hz = _f0(x, sr) if len(x) and db >= SPEECH_DB else None
        cells.append(f"{t:.2f}:{db:.0f}" + (f"/{hz:.0f}" if hz else ""))
    print(f"[{a}-{b}] " + " ".join(cells))
