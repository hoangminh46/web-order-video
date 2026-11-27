"""Cross-platform Whisper transcription with automatic OS/GPU detection (Apple Silicon MLX, NVIDIA CUDA, CPU fallback) + -35 dB speech-onset alignment."""
import argparse
import ctypes
import importlib.util
import json
import os
import platform
import subprocess
import sys

import numpy as np
import soundfile as sf

sys.stdout.reconfigure(encoding="utf-8")

_DLL_HANDLES = []

MLX_MODELS = {
    "tiny": "mlx-community/whisper-tiny-mlx",
    "tiny.en": "mlx-community/whisper-tiny.en-mlx",
    "base": "mlx-community/whisper-base-mlx",
    "base.en": "mlx-community/whisper-base.en-mlx",
    "small": "mlx-community/whisper-small-mlx",
    "small.en": "mlx-community/whisper-small.en-mlx",
    "medium": "mlx-community/whisper-medium-mlx",
    "medium.en": "mlx-community/whisper-medium.en-mlx",
    "large-v1": "mlx-community/whisper-large-v1-mlx",
    "large-v2": "mlx-community/whisper-large-v2-mlx",
    "large-v3": "mlx-community/whisper-large-v3-mlx",
    "large": "mlx-community/whisper-large-v3-mlx",
    "large-v3-turbo": "mlx-community/whisper-large-v3-turbo",
    "turbo": "mlx-community/whisper-large-v3-turbo",
}


def register_nvidia_dlls():
    """Add pip-installed nvidia/*/bin folders to PATH and Windows DLL search paths."""
    if sys.platform != "win32":
        return
    spec = importlib.util.find_spec("nvidia")
    if not spec or not spec.submodule_search_locations:
        return
    added = []
    for root in spec.submodule_search_locations:
        if not os.path.isdir(root):
            continue
        for entry in os.listdir(root):
            bin_dir = os.path.join(root, entry, "bin")
            if os.path.isdir(bin_dir):
                added.append(bin_dir)
                if hasattr(os, "add_dll_directory"):
                    try:
                        _DLL_HANDLES.append(os.add_dll_directory(bin_dir))
                    except OSError:
                        pass
    if added:
        cur_path = os.environ.get("PATH", "")
        missing = [p for p in added if p not in cur_path]
        if missing:
            os.environ["PATH"] = os.pathsep.join(missing) + os.pathsep + cur_path


def optimal_cpu_threads():
    override = os.environ.get("WHISPER_CPU_THREADS", "").strip()
    if override.isdigit() and int(override) > 0:
        return int(override)
    logical = os.cpu_count() or 4
    arch = platform.machine().lower()
    if arch in ("arm64", "aarch64"):
        return max(2, min(12, logical))
    # On x86_64 with SMT/Hyper-Threading, pinning to physical core count avoids thread contention.
    return max(2, min(12, logical // 2 if logical >= 4 else logical))


def _cublas_loadable():
    register_nvidia_dlls()
    lib_name = "cublas64_12.dll" if sys.platform == "win32" else "libcublas.so.12"
    try:
        ctypes.CDLL(lib_name)
        return True
    except OSError:
        return False


def _gpu_vram_mb():
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=3,
        )
        if res.returncode == 0:
            first = (res.stdout or "").strip().splitlines()[0].strip()
            return int(float(first))
    except Exception:
        pass
    return 0


def _pick_cuda_compute_type():
    try:
        import ctranslate2
        supported = set(ctranslate2.get_supported_compute_types("cuda"))
    except Exception:
        supported = {"float16", "int8_float16", "int8", "float32"}
    vram = _gpu_vram_mb()
    # 6GB+ cards run float16/int8_float16 comfortably for large-v3; <=4GB cards prefer int8_float16/int8.
    order = ["int8_float16", "float16", "int8", "float32"] if (0 < vram < 5500) else ["int8_float16", "float16", "int8", "float32"]
    for ct in order:
        if ct in supported:
            return ct
    return "float32"


def detect_hardware():
    sys_plat = sys.platform
    arch = platform.machine().lower()
    is_apple_silicon = sys_plat == "darwin" and arch in ("arm64", "aarch64")
    has_mlx = is_apple_silicon and importlib.util.find_spec("mlx_whisper") is not None

    has_cuda = False
    cuda_reason = ""
    if sys_plat in ("win32", "linux"):
        try:
            import ctranslate2
            if ctranslate2.get_cuda_device_count() > 0:
                if _cublas_loadable():
                    has_cuda = True
                else:
                    cuda_reason = "missing cublas12"
        except Exception as exc:
            cuda_reason = str(exc)

    return {
        "platform": sys_plat,
        "arch": arch,
        "is_apple_silicon": is_apple_silicon,
        "has_mlx": has_mlx,
        "has_cuda": has_cuda,
        "cuda_reason": cuda_reason,
        "cuda_compute_type": _pick_cuda_compute_type() if has_cuda else None,
        "cpu_threads": optimal_cpu_threads(),
    }


def plan_backends(device_pref="auto", hw=None):
    hw = hw or detect_hardware()
    pref = (device_pref or "auto").strip().lower()
    plan = []
    if pref == "auto":
        if hw["has_mlx"]:
            plan.append(("mlx", "metal"))
        elif hw["has_cuda"]:
            plan.append(("cuda", hw["cuda_compute_type"] or "int8_float16"))
        plan.append(("cpu", "int8"))
        return plan
    if pref == "mlx":
        return [("mlx", "metal"), ("cpu", "int8")]
    if pref == "cuda":
        return [("cuda", hw["cuda_compute_type"] or "int8_float16"), ("cpu", "int8")]
    return [("cpu", "int8")]


def _load_faster_whisper(model_name, device, compute_type, cpu_threads):
    from faster_whisper import WhisperModel
    kwargs = {"device": device, "compute_type": compute_type}
    if device == "cpu":
        kwargs["cpu_threads"] = cpu_threads
    try:
        return WhisperModel(model_name, local_files_only=True, **kwargs)
    except Exception:
        return WhisperModel(model_name, local_files_only=False, **kwargs)


def _transcribe_faster_whisper(audio, model_name, device, compute_type, cpu_threads):
    model = _load_faster_whisper(model_name, device, compute_type, cpu_threads)
    segs, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5)
    out = []
    for s in segs:
        words = [{"w": w.word.strip(), "s": float(w.start), "e": float(w.end)} for w in (s.words or [])]
        out.append({"s": float(s.start), "e": float(s.end), "t": s.text.strip(), "w": words})
        print(f"{s.start:7.2f}-{s.end:7.2f} {s.text.strip()}", flush=True)
    return out


def _transcribe_mlx(wav_path, model_name):
    import mlx_whisper
    repo = MLX_MODELS.get(model_name, model_name)
    res = mlx_whisper.transcribe(wav_path, path_or_hf_repo=repo, language="vi", word_timestamps=True)
    out = []
    for s in res.get("segments", []):
        words = [
            {"w": str(w.get("word", "")).strip(), "s": float(w.get("start", s["start"])), "e": float(w.get("end", s["end"]))}
            for w in (s.get("words") or [])
        ]
        txt = str(s.get("text", "")).strip()
        out.append({"s": float(s["start"]), "e": float(s["end"]), "t": txt, "w": words})
        print(f"{float(s['start']):7.2f}-{float(s['end']):7.2f} {txt}", flush=True)
    return out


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


def transcribe_file(src_arg, model_name="large-v3", device_pref=None, out_path="transcript.json"):
    if not os.path.exists(src_arg):
        json.dump([], open(out_path, "w", encoding="utf-8"))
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
        json.dump([], open(out_path, "w", encoding="utf-8"))
        print("(Silent audio: 0 segments)")
        return []

    pref = device_pref or os.environ.get("WHISPER_DEVICE", "auto")
    hw = detect_hardware()
    backends = plan_backends(pref, hw)
    if hw["cuda_reason"] and pref in ("auto", "cuda"):
        print(f"[whisper] CUDA chưa sẵn sàng ({hw['cuda_reason']}), dùng phương án dự phòng.", flush=True)

    out = None
    last_err = None
    for idx, (backend, compute_type) in enumerate(backends):
        print(f"[whisper] Backend={backend} ({compute_type}), model={model_name}, cpu_threads={hw['cpu_threads']}", flush=True)
        try:
            if backend == "mlx":
                out = _transcribe_mlx(wav_path, model_name)
            else:
                out = _transcribe_faster_whisper(audio, model_name, backend, compute_type, hw["cpu_threads"])
            break
        except Exception as exc:
            last_err = exc
            if idx + 1 < len(backends):
                print(f"[whisper] Lỗi trên {backend} ({exc}), tự chuyển sang {backends[idx + 1][0]}...", flush=True)
            else:
                raise last_err

    aligned = compute_aligned_segments(out or [], audio, sr)
    json.dump(aligned, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    return aligned


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("model", nargs="?", default=os.environ.get("WHISPER_MODEL", "large-v3"))
    ap.add_argument("--device", default=os.environ.get("WHISPER_DEVICE", "auto"),
                    choices=["auto", "cuda", "mlx", "cpu"])
    ap.add_argument("--out", default="transcript.json")
    args = ap.parse_args()
    transcribe_file(args.src, args.model, device_pref=args.device, out_path=args.out)
