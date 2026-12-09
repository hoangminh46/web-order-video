"""One loudness standard for every order, applied to plan.json so CapCut and the demo get the same mix.

Voice -14.5 LUFS (cleaned, levelled), B-roll ambience 10 dB and music bed 12 dB under it, SFX kept under the voice.
CapCut has no master bus, so the voice sits high enough that the CapCut export lands near -14 on its own;
the demo is then mastered to exactly -14 LUFS / -1 dBTP (the level TikTok, Reels and Shorts play at).
"""
import array
import json
import math
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

VOICE_LUFS, VOICE_TP = -14.5, -1.5
AMBIENT_LUFS = VOICE_LUFS - 10
MUSIC_LUFS, MUSIC_ALONE_LUFS = VOICE_LUFS - 12, -14.0
SFX_MAX_M_SPEECH, SFX_MAX_M, SFX_PEAK = VOICE_LUFS - 4, VOICE_LUFS, -3.0  # loudest 400 ms of an SFX, and its sample peak
MASTER_LUFS, MASTER_TP = -14.0, -1.0
MAX_GAIN = 10 ** (12 / 20)  # shortcut: CapCut volume capped at +12 dB; raise it if CapCut's real limit is confirmed higher
SPEECH_TRACKS = {"A-roll", "Voice (A-roll)"}
VOICE_OVER_TRACK = "Giọng đọc"
DENOISE = "afftdn=nr=10"
# After the denoise: lift quiet phrases and tame loud ones so one clip does not swing.
LEVELLER = "dynaudnorm=f=300:g=15:m=4:p=0.9,acompressor=threshold=-22dB:ratio=3:attack=10:release=250"
_delay = None
_HAS_AUDIO_CACHE = {}


def _ff(args):
    return subprocess.run(["ffmpeg", "-hide_banner", "-nostats", *args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace")


def _db(v):
    return 20 * math.log10(max(v, 1e-6))


def has_audio(path):
    key = os.path.abspath(path)
    if key in _HAS_AUDIO_CACHE:
        return _HAS_AUDIO_CACHE[key]
    res = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type",
                          "-of", "csv=p=0", path], capture_output=True, text=True)
    ok = bool(res.stdout.strip())
    _HAS_AUDIO_CACHE[key] = ok
    return ok


def loudness(path, ss=None, t=None):
    """(integrated LUFS, loudest momentary LUFS, sample peak dBFS); None where it cannot be measured."""
    cut = (["-ss", f"{ss:.3f}"] if ss else []) + (["-t", f"{t:.3f}"] if t else [])
    err = _ff([*cut, "-i", path, "-vn", "-af", "ebur128=peak=sample", "-f", "null", "-"]).stderr
    summary = err[err.rfind("Summary:"):]
    num = lambda pat, s: (lambda m: float(m.group(1)) if m and m.group(1) != "-inf" else None)(re.search(pat, s))
    moments = [float(m) for m in re.findall(r"\bM:\s*(-?[\d.]+)", err[:err.rfind("Summary:")])]
    i = num(r"I:\s+(-?[\d.]+|-inf)", summary)
    return (i if i is not None and i > -69 else None), (max(moments) if moments else None), num(r"Peak:\s+(-?[\d.]+|-inf)", summary)


def _loudnorm(src, out, pre, target, tp, lra, extra=()):
    """Two-pass loudnorm (linear when the material allows); returns the first-pass stats or None when silent."""
    head = f"{pre}," if pre else ""
    err = _ff(["-i", src, "-vn", "-af", f"{head}loudnorm=I={target}:TP={tp}:LRA={lra}:print_format=json", "-f", "null", "-"]).stderr
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", err)
    if not m:
        raise RuntimeError(f"loudnorm không đo được {os.path.basename(src)}: {err[-300:]}")
    st = json.loads(m.group(0))
    if st["input_i"] in ("-inf", "inf") or float(st["input_i"]) < -60:
        return None
    ln = (f"loudnorm=I={target}:TP={tp}:LRA={lra}:measured_I={st['input_i']}:measured_TP={st['input_tp']}:"
          f"measured_LRA={st['input_lra']}:measured_thresh={st['input_thresh']}:offset={st['target_offset']}:linear=true")
    res = _ff(["-y", "-i", src, "-vn", "-af", head + ln, "-ar", "48000", *extra, out])
    if res.returncode:
        raise RuntimeError(f"Không xử lý được âm thanh {os.path.basename(src)}: {res.stderr[-300:]}")
    return st


def _denoise_delay():
    """afftdn outputs late (25 ms on ffmpeg 9); measured once with an impulse so the cleaned voice stays on the lips."""
    global _delay
    if _delay is None:
        raw = subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                              "aevalsrc='if(between(t,1,1.0002),0.9,0.001*sin(2*PI*300*t))':s=48000:d=2",
                              "-af", DENOISE, "-f", "s16le", "-ac", "1", "-"], capture_output=True).stdout
        a = array.array("h", raw)
        _delay = max(0.0, max(range(len(a)), key=lambda k: abs(a[k])) / 48000 - 1.0) if a else 0.0
    return _delay


def process_voice(src, out, target=VOICE_LUFS):
    """Cleaned, levelled mono copy of the speech in `src` at `target` LUFS. Returns the raw level or None if silent."""
    raw = loudness(src)[0]
    d = _denoise_delay()
    # Processed in mono, written as dual-mono stereo so the measured level is the level heard in the stereo mix.
    pre = (f"aresample=48000,aformat=channel_layouts=mono,highpass=f=80,{DENOISE},atrim=start={d:.4f},"
           f"asetpts=PTS-STARTPTS,apad=pad_dur={d:.4f},{LEVELLER},pan=stereo|c0=c0|c1=c0")
    err = _ff(["-i", src, "-vn", "-af", f"{pre},ebur128", "-f", "null", "-"]).stderr
    m = re.search(r"I:\s+(-?[\d.]+)", err[err.rfind("Summary:"):])
    if not m or float(m.group(1)) < -60:
        return None
    # Peaks are held by the limiter so the gain stays linear and the level lands on target (loudnorm backs off instead).
    lim = f"alimiter=limit={10 ** (VOICE_TP / 20):.4f}:attack=5:release=50:level=false:latency=1"
    res = _ff(["-y", "-i", src, "-vn", "-af", f"{pre},volume={target - float(m.group(1)):.2f}dB,{lim}",
               "-ar", "48000", out])
    if res.returncode:
        raise RuntimeError(f"Không xử lý được giọng {os.path.basename(src)}: {res.stderr[-300:]}")
    return raw if raw is not None else float(m.group(1))


def master_file(src, out):
    """Demo master: whole mix to -14 LUFS / -1 dBTP."""
    if _loudnorm(src, out, "", MASTER_LUFS, MASTER_TP, 11, ("-ac", "2")) is None:
        return src
    return out


def mix_plan(plan, total, mix_wav):
    """Mix video audio (where volume > 0) + audio tracks, in float so peaks over 0 dBFS stay measurable."""
    inputs = ["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo"]
    filters = [f"[0:a]atrim=0:{total:.4f}[a0]"]
    labels = ["[a0]"]
    idx = 1

    for tr in plan.get("tracks", []):
        # muted: speaker off in the web editor. A hidden video keeps its sound (as in CapCut); a hidden audio track is an older plan's mute.
        if tr.get("type") not in ("video", "audio") or tr.get("muted") or (tr.get("hidden") and tr["type"] == "audio"):
            continue
        for it in tr.get("items", []):
            vol = float(it.get("volume") if "volume" in it else (1.0 if tr["type"] == "video" else 0.6))
            if vol <= 0.001 or not os.path.exists(it.get("file", "")):
                continue
            if tr["type"] == "video" and not has_audio(it["file"]):
                continue
            src = float(it.get("from") or 0.0)
            dur = float(it["dur"])
            ms = max(0, int(round(it["at"] * 1000)))
            spd = float(it.get("speed") or 1.0)
            inputs += ["-ss", f"{src:.4f}", "-t", f"{dur * spd:.4f}", "-i", it["file"]]
            chain = [f"[{idx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo"]
            if abs(spd - 1.0) > 1e-3 and 0.5 <= spd <= 2.0:
                chain.append(f"atempo={spd:.3f}")
            if it.get("fadeIn"):
                chain.append(f"afade=t=in:d={float(it['fadeIn']):.2f}")
            if it.get("fadeOut"):
                st = max(0.0, dur - float(it["fadeOut"]))
                chain.append(f"afade=t=out:st={st:.2f}:d={float(it['fadeOut']):.2f}")
            chain.append(f"volume={vol:.3f}")
            chain.append(f"adelay={ms}|{ms}")
            filters.append(",".join(chain) + f"[a{idx}]")
            labels.append(f"[a{idx}]")
            idx += 1

    fc = ";".join(filters) + f";{''.join(labels)}amix=inputs={len(labels)}:duration=first:normalize=0[aout]"
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", fc, "-map", "[aout]", "-c:a", "pcm_f32le", "-t", f"{total:.4f}", mix_wav], check=True)
    return mix_wav


def _overlaps(a, b, spans):
    return any(a < y and x < b for x, y in spans)


def _tame_peaks(plan, out_dir, notes):
    """Layers each under the limit still add up past it where an SFX lands on a loud word. CapCut has no limiter,
    so turn down just the SFX sounding at each hot spot until the mix peaks under MASTER_TP."""
    keep = (VOICE_OVER_TRACK, "Giọng A-roll", "Tiếng B-roll")
    sfx = [it for tr in plan["tracks"] if tr["type"] == "audio" and not tr.get("music") and tr.get("name") not in keep
           for it in tr["items"]]
    total = max((it["at"] + it["dur"] for tr in plan["tracks"] for it in tr["items"]), default=0.0)
    if not sfx or total <= 0:
        return
    wav = os.path.join(out_dir, "_peak_check.wav")
    win = 2 * 4410  # 0.1 s of stereo float samples at 44.1 kHz
    try:
        import numpy as np
        import soundfile as sf
    except ImportError:
        np = sf = None
    for _ in range(4):
        mix_plan(plan, total, wav)
        hot = []
        if sf is not None and np is not None:
            data, _ = sf.read(wav, dtype="float32", always_2d=True)
            flat = np.abs(data).ravel()
            n_full = len(flat) // win
            if n_full:
                pks = flat[:n_full * win].reshape(n_full, win).max(axis=1)
                for idx in np.flatnonzero(pks > 10 ** (MASTER_TP / 20)):
                    hot.append((idx * 0.1, _db(float(pks[idx])) - MASTER_TP))
            rem = flat[n_full * win:]
            if len(rem):
                pk = float(rem.max())
                if _db(pk) > MASTER_TP:
                    hot.append((n_full * 0.1, _db(pk) - MASTER_TP))
        else:
            a = array.array("f", subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-f", "f32le", "-"], capture_output=True).stdout)
            for k in range(0, len(a), win):
                chunk = a[k:k + win]
                pk = max(max(chunk), -min(chunk))
                if _db(pk) > MASTER_TP:
                    hot.append((k / win * 0.1, _db(pk) - MASTER_TP))
        changed = False
        for it in sfx:
            over = max((o for t, o in hot if it["at"] < t + 0.1 and t < it["at"] + it["dur"]), default=0.0)
            if over > 0:
                it["volume"] = round(float(it.get("volume", 1.0)) * 10 ** (-(over + 0.5) / 20), 4)
                changed = True
        if not changed:
            break
    os.remove(wav)
    if hot and not changed:
        notes.append(f"[WARN] Mix vẫn vượt {MASTER_TP:.0f} dBFS ở {', '.join(f'{t:.1f}s' for t, _ in hot[:5])} "
                     "mà không có SFX nào để hạ: kiểm tra giọng/nhạc ở đó.")


def master_plan(plan, out_dir):
    """Rewrite the plan's audio in place to the house standard. Returns notes to print ([WARN] ones need a look)."""
    notes = []
    os.makedirs(out_dir, exist_ok=True)
    tracks = plan["tracks"]
    first_video = next((t for t in tracks if t["type"] == "video"), None)
    speech, voice_items, ambient_items, done = [], [], [], {}

    for tr in tracks:
        if tr["type"] != "video":
            continue
        is_speech = tr.get("name") in SPEECH_TRACKS
        for it in tr["items"]:
            # Same default as capcut.js: only the main track keeps its sound when no volume is given.
            vol = float(it.get("volume", 1.0 if tr is first_video else 0.0))
            if vol <= 0.001 or not os.path.exists(it["file"]) or not has_audio(it["file"]):
                continue
            target = VOICE_LUFS if is_speech else AMBIENT_LUFS
            key = (it["file"], target)
            if key not in done:
                stem = os.path.splitext(os.path.basename(it["file"]))[0]
                out = os.path.join(out_dir, f"{stem}_{'voice' if is_speech else 'amb'}.wav").replace("\\", "/")
                raw = None
                if not (os.path.exists(out) and os.path.getmtime(out) >= os.path.getmtime(it["file"])):
                    raw = process_voice(it["file"], out, target)
                    if raw is None:
                        out = None
                done[key] = out
                if out and raw is not None and is_speech:
                    notes.append(f"Giọng {stem}: {raw:.1f} → {VOICE_LUFS} LUFS")
                    if raw < -30:
                        notes.append(f"[WARN] Giọng {stem} thu quá nhỏ ({raw:.1f} LUFS): đã kéo lên nhưng tiếng ồn nền có thể rõ, nên nghe lại.")
            if not done[key]:
                continue
            a = {"file": done[key], "at": it["at"], "dur": it["dur"], "from": it.get("from", 0.0), "volume": vol}
            if it.get("speed"):
                a["speed"] = it["speed"]
            target_list = voice_items if is_speech else ambient_items
            # Keep speech audio unbroken across visual-only A-roll punch-in cuts from the same take.
            prev = target_list[-1] if target_list else None
            if (prev is not None and prev["file"] == a["file"]
                    and abs(prev.get("volume", 1.0) - a["volume"]) < 1e-4
                    and abs(float(prev.get("speed", 1.0)) - float(a.get("speed", 1.0))) < 1e-4
                    and abs((prev["at"] + prev["dur"]) - a["at"]) < 0.005
                    and abs((prev["from"] + prev["dur"] * float(prev.get("speed", 1.0))) - a["from"]) < 0.01):
                prev["dur"] = round((a["at"] + a["dur"]) - prev["at"], 4)
            else:
                target_list.append(a)
            it["volume"] = 0.0
            if is_speech:
                speech.append((it["at"], it["at"] + it["dur"]))

    for tr in tracks:
        if tr["type"] == "audio" and tr.get("name") in (VOICE_OVER_TRACK, "Giọng A-roll"):  # second one: plan already mastered
            speech += [(it["at"], it["at"] + it["dur"]) for it in tr["items"] if float(it.get("volume", 1)) > 0.001]

    added = ([{"type": "audio", "name": "Giọng A-roll", "items": voice_items}] if voice_items else []) + \
            ([{"type": "audio", "name": "Tiếng B-roll", "items": ambient_items}] if ambient_items else [])
    first_audio = next((i for i, t in enumerate(tracks) if t["type"] == "audio"), len(tracks))
    tracks[first_audio:first_audio] = added

    # Measure unique SFX files and music clips in parallel instead of sequentially.
    sfx_files = []
    for tr in tracks:
        if tr["type"] != "audio" or tr.get("music") or tr.get("name") in (VOICE_OVER_TRACK, "Giọng A-roll", "Tiếng B-roll"):
            continue
        for it in tr["items"]:
            if float(it.get("volume", 1.0)) > 0.001 and os.path.exists(it["file"]) and it["file"] not in sfx_files:
                sfx_files.append(it["file"])
    if len(sfx_files) > 1:
        workers = min(8, max(2, os.cpu_count() or 4))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            levels = dict(zip(sfx_files, pool.map(loudness, sfx_files)))
    else:
        levels = {f: loudness(f) for f in sfx_files}

    for tr in tracks:
        if tr["type"] != "audio" or tr.get("name") in (VOICE_OVER_TRACK, "Giọng A-roll", "Tiếng B-roll"):
            continue
        for it in tr["items"]:
            if not os.path.exists(it["file"]):
                continue
            vol = float(it.get("volume", 1.0))
            if tr.get("music"):
                i = loudness(it["file"], it.get("from"), it["dur"] * float(it.get("speed") or 1))[0]
                if i is None:
                    continue
                target = MUSIC_LUFS if speech else MUSIC_ALONE_LUFS
                gain = 10 ** ((target - i) / 20)
                if gain > MAX_GAIN:
                    notes.append(f"[WARN] Nhạc {os.path.basename(it['file'])} quá nhỏ ({i:.1f} LUFS), chỉ kéo được +12 dB.")
                it["volume"] = round(min(gain, MAX_GAIN), 4)
                notes.append(f"Nhạc nền: {i:.1f} LUFS × {it['volume']} → {target} LUFS")
                continue
            if vol <= 0.001:
                continue
            if it["file"] not in levels:
                levels[it["file"]] = loudness(it["file"])
            _, max_m, peak = levels[it["file"]]
            if max_m is None:
                continue
            cap = SFX_MAX_M_SPEECH if _overlaps(it["at"], it["at"] + min(it["dur"], 1.0), speech) else SFX_MAX_M
            cut = min(0.0, cap - (max_m + _db(vol)), SFX_PEAK - ((peak if peak is not None else 0.0) + _db(vol)))
            if cut < -0.5:
                it["volume"] = round(vol * 10 ** (cut / 20), 4)
    _tame_peaks(plan, out_dir, notes)
    return notes


if __name__ == "__main__":
    import sys

    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) != 2:
        raise SystemExit("python audio_master.py <capcut/plan.json>   (chuẩn hoá lại âm thanh của một plan có sẵn)")
    path = os.path.abspath(sys.argv[1])
    p = json.load(open(path, encoding="utf-8"))
    for n in master_plan(p, os.path.join(os.path.dirname(path), "assets", "audio")):
        print(" ", n)
    json.dump(p, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
