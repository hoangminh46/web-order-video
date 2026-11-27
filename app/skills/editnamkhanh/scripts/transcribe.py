"""Vietnamese word timings with automatic OS/GPU detection (Apple Silicon MLX, NVIDIA CUDA, CPU fallback). Writes audio16k.wav and transcript.json to the current folder and prints each line as it finishes.

    PYTHONUTF8=1 python transcribe.py VIDEO
    PYTHONUTF8=1 python transcribe.py --words 5.5 9.3 20.5 23.3     (word timings of the ranges, from transcript.json)
"""
import importlib.util
import json
import os
import platform
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")

SHARED_PREPROCESS = os.path.abspath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "scripts", "preprocess")
)


def words(pairs):
    T = json.load(open("transcript.json", encoding="utf-8"))
    for a, b in zip(pairs[::2], pairs[1::2]):
        ws = [w for s in T for w in s["w"] if w["s"] >= a - 0.3 and w["e"] <= b + 0.3]
        print(f"[{a}-{b}] " + " ".join(f"{w['w']}@{w['s']:.2f}-{w['e']:.2f}" for w in ws))


def _standalone_transcribe(src_arg, model_name, device_pref):
    import numpy as np
    import soundfile as sf
    from faster_whisper import WhisperModel

    wav_path = src_arg if (src_arg.lower().endswith(".wav") and os.path.exists(src_arg)) else "audio16k.wav"
    if wav_path != src_arg:
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", src_arg, "-map", "0:a:0",
                        "-ac", "1", "-ar", "16000", wav_path], check=True)
    audio, sr = sf.read(wav_path, dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)

    logical = os.cpu_count() or 4
    threads = max(2, min(12, logical if platform.machine().lower() in ("arm64", "aarch64") else max(2, logical // 2)))
    use_cuda = False
    if device_pref in ("auto", "cuda") and sys.platform in ("win32", "linux"):
        try:
            if sys.platform == "win32":
                nv_spec = importlib.util.find_spec("nvidia")
                if nv_spec and nv_spec.submodule_search_locations:
                    for root in nv_spec.submodule_search_locations:
                        if os.path.isdir(root):
                            for entry in os.listdir(root):
                                b = os.path.join(root, entry, "bin")
                                if os.path.isdir(b):
                                    os.environ["PATH"] = b + os.pathsep + os.environ.get("PATH", "")
                                    if hasattr(os, "add_dll_directory"):
                                        os.add_dll_directory(b)
            import ctranslate2
            use_cuda = ctranslate2.get_cuda_device_count() > 0 and importlib.util.find_spec("nvidia.cublas") is not None
        except Exception:
            use_cuda = False

    if use_cuda:
        try:
            model = WhisperModel(model_name, device="cuda", compute_type="int8_float16")
            segs, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5)
            seg_list = list(segs)
        except Exception:
            use_cuda = False
    if not use_cuda:
        model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=threads)
        segs, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5)
        seg_list = list(segs)

    out = [
        {"s": float(s.start), "e": float(s.end), "t": s.text.strip(),
         "w": [{"w": w.word.strip(), "s": float(w.start), "e": float(w.end)} for w in (s.words or [])]}
        for s in seg_list
    ]
    step = int(0.05 * sr)
    n_steps = len(audio) // step
    if n_steps > 0:
        frames = audio[:n_steps * step].reshape(n_steps, step)
        db = 20.0 * np.log10(np.maximum(1e-6, np.sqrt(np.mean(frames * frames, axis=1))))
        for k, seg in enumerate(out):
            prev_e = out[k - 1]["e"] if k > 0 else 0.0
            next_s = out[k + 1]["s"] if k + 1 < len(out) else len(audio) / sr
            ws = seg["w"][0]["s"] if seg["w"] else seg["s"]
            we = seg["w"][-1]["e"] if seg["w"] else seg["e"]
            i0 = max(0, int(max(0.0, max(prev_e, ws - 0.25)) / 0.05))
            i1 = min(n_steps - 1, int(max(ws, min(we, ws + 0.65)) / 0.05))
            ig = min(n_steps - 1, max(0, int(ws / 0.05)))
            a = next((round(max(0.0, idx * 0.05 - 0.05), 2) for idx in range(max(i0, ig - 2), i1 + 1) if db[idx] >= -35.0), round(ws, 2))
            j0 = max(0, int(max(0.0, a + 0.05) / 0.05))
            j1 = min(n_steps - 1, int(min(next_s, we + 0.35) / 0.05))
            jg = min(n_steps - 1, max(0, int(we / 0.05)))
            b = next((round(min(len(audio) / sr, (idx + 1) * 0.05 + 0.05), 2) for idx in range(min(j1, jg + 4), j0 - 1, -1) if db[idx] >= -35.0), round(we, 2))
            seg["onset_s"], seg["onset_e"] = a, b
    json.dump(out, open("transcript.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--words":
        return words([float(x) for x in sys.argv[2:]])

    src_arg = sys.argv[1]
    model_name = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("-") else os.environ.get("WHISPER_MODEL", "large-v3")
    device_pref = os.environ.get("WHISPER_DEVICE", "auto")
    if "--device" in sys.argv:
        idx = sys.argv.index("--device")
        if idx + 1 < len(sys.argv):
            device_pref = sys.argv[idx + 1]

    if os.path.exists(os.path.join(SHARED_PREPROCESS, "transcribe_media.py")):
        if SHARED_PREPROCESS not in sys.path:
            sys.path.insert(0, SHARED_PREPROCESS)
        from transcribe_media import transcribe_file
        transcribe_file(src_arg, model_name, device_pref=device_pref)
        return

    _standalone_transcribe(src_arg, model_name, device_pref)


if __name__ == "__main__":
    main()
