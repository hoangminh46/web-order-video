"""Cross-platform Whisper transcription with automatic OS/GPU detection (Apple Silicon MLX, NVIDIA CUDA, CPU fallback) + -35 dB speech-onset alignment."""
import argparse
import ctypes
import importlib.util
import json
import math
import os
import platform
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skillkit"))
import voice_edge  # noqa: E402
from heavy_queue import heavy_slot  # noqa: E402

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


def _glossary_prompt():
    """Names, codes and prices from the order, so Whisper spells them the way the shop does."""
    return os.environ.get("WHISPER_PROMPT", "").strip() or None


def _load_faster_whisper(model_name, device, compute_type, cpu_threads):
    from faster_whisper import WhisperModel
    kwargs = {"device": device, "compute_type": compute_type}
    if device == "cpu":
        kwargs["cpu_threads"] = cpu_threads
    try:
        return WhisperModel(model_name, local_files_only=True, **kwargs)
    except Exception:
        return WhisperModel(model_name, local_files_only=False, **kwargs)


def _faster_whisper_transcribe_slice(model, audio_slice, offset_s=0.0, vad_filter=False):
    segs, _ = model.transcribe(audio_slice, language="vi", word_timestamps=True, vad_filter=vad_filter, beam_size=5,
                               initial_prompt=_glossary_prompt())
    out = []
    for s in segs:
        words = [
            {"w": w.word.strip(), "s": round(float(w.start) + offset_s, 2), "e": round(float(w.end) + offset_s, 2)}
            for w in (s.words or [])
        ]
        out.append({"s": round(float(s.start) + offset_s, 2), "e": round(float(s.end) + offset_s, 2), "t": s.text.strip(), "w": words})
    return out


def _transcribe_faster_whisper(audio, model_name, device, compute_type, cpu_threads):
    model = _load_faster_whisper(model_name, device, compute_type, cpu_threads)
    out = _faster_whisper_transcribe_slice(model, audio, offset_s=0.0, vad_filter=True)
    for seg in out:
        print(f"{seg['s']:7.2f}-{seg['e']:7.2f} {seg['t']}", flush=True)
    return out, model


def _transcribe_mlx(wav_path, model_name, offset_s=0.0, log_segments=True):
    import mlx_whisper
    repo = MLX_MODELS.get(model_name, model_name)
    res = mlx_whisper.transcribe(wav_path, path_or_hf_repo=repo, language="vi", word_timestamps=True,
                                initial_prompt=_glossary_prompt())
    out = []
    for s in res.get("segments", []):
        words = [
            {
                "w": str(w.get("word", "")).strip(),
                "s": round(float(w.get("start", s["start"])) + offset_s, 2),
                "e": round(float(w.get("end", s["end"])) + offset_s, 2),
            }
            for w in (s.get("words") or [])
        ]
        txt = str(s.get("text", "")).strip()
        s_t = round(float(s["start"]) + offset_s, 2)
        e_t = round(float(s["end"]) + offset_s, 2)
        out.append({"s": s_t, "e": e_t, "t": txt, "w": words})
        if log_segments:
            print(f"{s_t:7.2f}-{e_t:7.2f} {txt}", flush=True)
    return out


def _find_speech_islands(db, start_s, end_s, total_s, min_silence_s=0.45, min_speech_s=0.15):
    """Split [start_s, end_s] into speech islands separated by >= min_silence_s below -35 dB."""
    n_steps = len(db)
    step_s = 0.05
    i0 = max(0, min(n_steps - 1, int(start_s / step_s)))
    i1 = max(i0, min(n_steps - 1, int(math.ceil(end_s / step_s)) - 1))
    min_sil_steps = max(1, int(round(min_silence_s / step_s)))
    min_sp_steps = max(1, int(round(min_speech_s / step_s)))

    active = [db[idx] >= -35.0 for idx in range(i0, i1 + 1)]
    if not any(active):
        return [(round(start_s, 2), round(end_s, 2))]

    # Find runs of False (silence) >= min_sil_steps flanked by speech.
    islands = []
    cur_start = None
    sil_run = 0
    for offset, is_sp in enumerate(active):
        idx = i0 + offset
        if is_sp:
            if cur_start is None:
                cur_start = idx
            sil_run = 0
        else:
            if cur_start is not None:
                sil_run += 1
                if sil_run >= min_sil_steps:
                    end_idx = idx - sil_run
                    if end_idx - cur_start + 1 >= min_sp_steps:
                        islands.append((cur_start, end_idx))
                    cur_start = None
                    sil_run = 0
    if cur_start is not None:
        end_idx = i1 - sil_run
        if end_idx - cur_start + 1 >= min_sp_steps:
            islands.append((cur_start, end_idx))

    if len(islands) <= 1:
        return [(round(start_s, 2), round(end_s, 2))]

    out = []
    for k, (ia, ib) in enumerate(islands):
        s_t = start_s if k == 0 else max(0.0, ia * step_s - step_s)
        e_t = end_s if k == len(islands) - 1 else min(total_s, (ib + 1) * step_s + step_s)
        out.append((round(s_t, 2), round(e_t, 2)))
    return out


def compute_aligned_segments(segments, audio, sr, retranscribe_fn=None):
    """Snap each segment's start/end to -35 dB speech onset/offset and split over internal silences."""
    step = int(0.05 * sr)
    n_steps = len(audio) // step
    if n_steps == 0:
        return []
    frames = audio[:n_steps * step].reshape(n_steps, step)
    rms = np.sqrt(np.mean(frames * frames, axis=1))
    db = 20.0 * np.log10(np.maximum(1e-6, rms))
    total_s = len(audio) / sr

    def snap_start(t_guess, t_limit_low, t_limit_high, speech_db=None):
        """Snap segment start to real speech onset using adaptive thresholds so room noise or pre-speech
        breaths/clicks (-20..-30 dB) do not pull the cut early, while still keeping soft initial consonants."""
        i0 = max(0, int(max(0.0, t_limit_low) / 0.05))
        i1 = min(n_steps - 1, int(max(t_guess, t_limit_high) / 0.05))
        ig = min(n_steps - 1, max(0, int(t_guess / 0.05)))
        scan_lo = max(i0, ig - 2)

        if speech_db is not None:
            speech_thr = max(-30.0, speech_db - 10.0)
            floor_thr = max(-35.0, speech_db - 17.0)
            core = None
            for idx in range(scan_lo, i1 + 1):
                if db[idx] >= speech_thr:
                    # Prefer sustained voice (2 consecutive steps) over an isolated 1-frame noise spike.
                    if idx + 1 <= i1 and db[idx + 1] >= speech_thr - 3.0:
                        core = idx
                        break
                    if core is None:
                        core = idx
            if core is not None:
                # Walk backward up to 3 steps (0.15s) to keep soft initial consonants (kh/ch/s/ph) + 0.05s pad.
                back_lo = max(i0, core - 3)
                best = core
                for idx in range(core - 1, back_lo - 1, -1):
                    if db[idx] < floor_thr:
                        return round(max(0.0, idx * 0.05), 2)
                    if db[idx] < db[best]:
                        best = idx
                return round(max(0.0, best * 0.05), 2)

        for idx in range(scan_lo, i1 + 1):
            if db[idx] >= -35.0:
                return round(max(0.0, idx * 0.05 - 0.05), 2)
        return round(t_guess, 2)

    def snap_end(t_guess, t_limit_low, t_limit_high):
        i0 = max(0, int(max(0.0, t_limit_low) / 0.05))
        i1 = min(n_steps - 1, int(t_limit_high / 0.05))
        ig = min(n_steps - 1, max(0, int(t_guess / 0.05)))
        for idx in range(min(i1, ig + 4), i0 - 1, -1):
            if db[idx] >= -35.0:
                return round(min(total_s, (idx + 1) * 0.05 + 0.05), 2)
        return round(t_guess, 2)

    aligned = []
    for k, seg in enumerate(segments):
        prev_e = segments[k - 1]["e"] if k > 0 else 0.0
        next_s = segments[k + 1]["s"] if k + 1 < len(segments) else total_s
        words = seg.get("w") or []
        ws = words[0]["s"] if words else seg["s"]
        we = words[-1]["e"] if words else seg["e"]
        i_ws = max(0, min(n_steps - 1, int(ws / 0.05)))
        i_we = max(i_ws, min(n_steps - 1, int(we / 0.05)))
        speech_db = float(np.percentile(db[i_ws:i_we + 1], 75)) if i_we >= i_ws else None
        a = snap_start(ws, max(prev_e, ws - 0.25), min(we, ws + 0.65), speech_db=speech_db)
        b = snap_end(we, a + 0.05, min(next_s, we + 0.35))
        has_long_word = any((w.get("e", 0) - w.get("s", 0)) > 1.0 for w in words)

        islands = _find_speech_islands(db, a, b, total_s)
        if len(islands) == 1:
            entry = {"s": seg["s"], "e": seg["e"], "onset_s": a, "onset_e": b, "t": seg["t"], "w": words}
            if has_long_word:
                entry["suspect_retake"] = True
            aligned.append(entry)
            continue

        # Distribute words across speech islands; words stretched across a gap belong to the island at word end.
        buckets = [[] for _ in islands]
        for w in words:
            w_dur = w.get("e", 0) - w.get("s", 0)
            ref_t = w["e"] - 0.05 if w_dur > 1.0 else (w["s"] + w["e"]) * 0.5
            best_idx = min(
                range(len(islands)),
                key=lambda idx: 0.0 if islands[idx][0] <= ref_t <= islands[idx][1] else min(abs(ref_t - islands[idx][0]), abs(ref_t - islands[idx][1])),
            )
            buckets[best_idx].append(w)

        for idx, (is_s, is_e) in enumerate(islands):
            re_seg = retranscribe_fn(is_s, is_e) if retranscribe_fn else None
            if re_seg and re_seg.get("t"):
                sub_words = re_seg.get("w") or buckets[idx]
                sub_text = re_seg["t"].strip()
                ws_sub = re_seg.get("s", is_s)
                we_sub = re_seg.get("e", is_e)
            else:
                sub_words = buckets[idx]
                sub_text = " ".join(w["w"] for w in sub_words).strip() or "(âm thanh / nghi nói vấp)"
                ws_sub = sub_words[0]["s"] if sub_words else is_s
                we_sub = sub_words[-1]["e"] if sub_words else is_e
            if sub_words:
                ws_sub, we_sub = sub_words[0]["s"], sub_words[-1]["e"]
            # Sound in the island with no words (a "3, 2, 1, quay" count, a clap) must not become the cut point.
            on_s = round(max(is_s, ws_sub - 0.25), 2)
            on_e = round(max(on_s + 0.05, min(is_e, we_sub + 0.35)), 2)
            entry = {
                "s": round(max(is_s, ws_sub), 2),
                "e": round(min(is_e, we_sub), 2),
                "onset_s": on_s,
                "onset_e": on_e,
                "t": sub_text,
                "w": sub_words,
                "suspect_retake": True,
            }
            noise = [[a, b] for a, b in ((is_s, on_s), (on_e, is_e)) if b - a >= 0.3]
            if noise:
                entry["noise"] = noise
            aligned.append(entry)
    _drop_foreign_edges(aligned, audio, sr)
    return aligned


def _drop_foreign_edges(aligned, audio, sr):
    """Move onset_s / onset_e past another person's voice at a line's edge (the camera operator's "quay" right
    before the line). Whisper often lays the first word on that voice, so the cut point above lands on it."""
    usual = voice_edge.voice_range(audio, sr)
    if not usual:
        return
    for entry in aligned:
        on_s, on_e = entry["onset_s"], entry["onset_e"]
        start, end = voice_edge.foreign_edges(audio, sr, on_s, on_e, usual=usual)
        if start is None and end is None:
            continue
        # The edge points sit inside a pause of at least 0.10 s, so a 0.05 s pad stays in silence.
        new_s = round(start - 0.05, 2) if start is not None else on_s
        new_e = round(end + 0.05, 2) if end is not None else on_e
        found = [[a, b] for a, b in ((on_s, new_s), (new_e, on_e)) if b > a]
        entry["onset_s"], entry["onset_e"] = new_s, new_e
        entry["foreign_voice"] = found
        entry["noise"] = sorted((entry.get("noise") or []) + found)
        entry["suspect_retake"] = True


def transcribe_file(*args, **kwargs):
    with heavy_slot("transcribe"):
        return _transcribe_file(*args, **kwargs)


def _transcribe_file(src_arg, model_name="large-v3", device_pref=None, out_path="transcript.json"):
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
    fw_model = None
    used_backend = None
    last_err = None
    for idx, (backend, compute_type) in enumerate(backends):
        print(f"[whisper] Backend={backend} ({compute_type}), model={model_name}, cpu_threads={hw['cpu_threads']}", flush=True)
        try:
            if backend == "mlx":
                out = _transcribe_mlx(wav_path, model_name)
            else:
                out, fw_model = _transcribe_faster_whisper(audio, model_name, backend, compute_type, hw["cpu_threads"])
            used_backend = backend
            break
        except Exception as exc:
            last_err = exc
            if idx + 1 < len(backends):
                print(f"[whisper] Lỗi trên {backend} ({exc}), tự chuyển sang {backends[idx + 1][0]}...", flush=True)
            else:
                raise last_err

    def retranscribe_island(is_s, is_e):
        s_idx = max(0, int(is_s * sr))
        e_idx = min(len(audio), int(is_e * sr))
        if e_idx - s_idx < int(0.15 * sr):
            return None
        if fw_model is not None:
            segs = _faster_whisper_transcribe_slice(fw_model, audio[s_idx:e_idx], offset_s=is_s, vad_filter=False)
        elif used_backend == "mlx":
            tmp_wav = None
            try:
                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp_f:
                    tmp_wav = tmp_f.name
                sf.write(tmp_wav, audio[s_idx:e_idx], sr)
                segs = _transcribe_mlx(tmp_wav, model_name, offset_s=is_s, log_segments=False)
            except Exception:
                return None
            finally:
                if tmp_wav and os.path.exists(tmp_wav):
                    os.remove(tmp_wav)
        else:
            return None
        if not segs:
            return None
        words = [w for s in segs for w in (s.get("w") or [])]
        return {
            "s": segs[0]["s"],
            "e": segs[-1]["e"],
            "t": " ".join(s["t"] for s in segs if s.get("t")).strip(),
            "w": words,
        }

    aligned = compute_aligned_segments(
        out or [], audio, sr,
        retranscribe_fn=retranscribe_island if (fw_model is not None or used_backend == "mlx") else None,
    )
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
