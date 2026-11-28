"""Measure audio.wav loudness in 0.05 s steps around cuts so pieces open/close tightly on speech onset.

    PYTHONUTF8=1 python onset.py 4.40 8.30 [12.80 17.20 ...]
"""
import sys
import numpy as np
import soundfile as sf

sys.stdout.reconfigure(encoding="utf-8")
audio, sr = sf.read("audio.wav", dtype="float32")
if audio.ndim > 1:
    audio = audio.mean(axis=1)
v = [float(x) for x in sys.argv[1:]]
for a, b in zip(v[::2], v[1::2]):
    cells = []
    for t in np.arange(a, b, 0.05):
        x = audio[int(t * sr):int((t + 0.05) * sr)]
        db = 20 * np.log10(max(1e-6, float(np.sqrt(np.mean(x * x))))) if len(x) else -99
        cells.append(f"{t:.2f}:{db:.0f}")
    print(f"[{a}-{b}] " + " ".join(cells))
