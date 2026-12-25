"""Audit a CapCut draft with the same checks an order's plan.json gets (skillkit/audit.py), plus pauses left in the speech.

    PYTHONUTF8=1 python draft_audit.py <project_dir> --draft <draft json> [--from s] [--to s] [--since <older draft>]
                                     [--no-frames] [--json out.json]

The draft is read into plan.json form (draft_events from style_profile.py) so the checks are the order's, not a copy:
picture gaps and overlaps, text off the safe zone or too wide, too short or too fast to read, layers colliding,
low contrast, text over the speaker, stacked SFX, transitions hidden under B-roll, text hanging over a transition. Pauses are measured on the timeline's own speech, mixed with ffmpeg.
--since keeps only the issues the older draft did not already have (the server uses it after a chat turn).
Exit code 0 always: the report is advice, not a failure.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
for sub in ("skillkit", "preprocess"):
    p = os.path.join(HERE, sub)
    if p not in sys.path:
        sys.path.insert(0, p)
sys.path.insert(0, HERE)

from audit import audit_plan, voice_edge_issues  # noqa: E402
from plancore import capcut_font_scale  # noqa: E402
from style_profile import draft_events, norm_font, resolve_media_path  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")

SHARED_FONTS = os.path.normpath(os.path.join(HERE, "..", "assets", "shared", "fonts"))
MAX_SPEECH_PIECES = 120
_FONTS = None


def find_font(raw, project_dir):
    """The draft's font file, or a shared font of the same name (CapCut caches fonts under paths other machines lack)."""
    global _FONTS
    found = resolve_media_path(raw, project_dir) if raw else None
    if found or not raw:
        return found or ""
    if _FONTS is None:
        _FONTS = {}
        for d, _, files in os.walk(SHARED_FONTS):
            for f in files:
                if f.lower().endswith((".ttf", ".otf")):
                    _FONTS.setdefault(norm_font(f), os.path.join(d, f))
    return _FONTS.get(norm_font(raw), "")


def media(raw, project_dir):
    return resolve_media_path(raw, project_dir) or raw


def video_tracks(d, project_dir):
    """One plan track per draft video track, bottom first, so the top picture at a time is the one audit samples.
    The first track that has clips is the main one: CapCut can leave its own main track empty and put the A-roll above."""
    mats = {m["id"]: m for m in (d.get("materials") or {}).get("videos", []) if isinstance(m, dict)}
    trans = {m["id"]: m for m in (d.get("materials") or {}).get("transitions", []) if isinstance(m, dict)}
    canvas = d.get("canvas_config") or {}
    cw, ch = float(canvas.get("width") or 1080), float(canvas.get("height") or 1920)
    out = []
    for t in d.get("tracks") or []:
        if t.get("type") != "video":
            continue
        items = []
        for s in t.get("segments") or []:
            mat = mats.get(s.get("material_id"))
            tr, sr = s.get("target_timerange") or {}, s.get("source_timerange") or {}
            if s.get("visible", True) is False or not mat or not tr.get("duration"):
                continue
            # shortcut: a photo below 95% scale is treated as a sticker and skipped, compound clips too; measure their box if needed.
            if mat.get("type") == "photo" and float(((s.get("clip") or {}).get("scale") or {}).get("x", 1.0)) < 0.95:
                continue
            items.append({"at": tr.get("start", 0) / 1e6, "dur": tr["duration"] / 1e6, "file": media(mat.get("path"), project_dir),
                          "from": sr.get("start", 0) / 1e6, "speed": float(s.get("speed") or 1.0), "volume": float(s.get("volume", 1.0))})
            # CapCut fits the clip inside the canvas at scale 1; smaller than the canvas or see-through, the lower track still shows.
            clip, w, h = s.get("clip") or {}, float(mat.get("width") or cw), float(mat.get("height") or ch)
            scale = float((clip.get("scale") or {}).get("x", 1.0)) * min(cw / w, ch / h)
            if min(w * scale / cw, h * scale / ch) < 0.95 or float(clip.get("alpha", 1.0)) < 0.95:
                items[-1]["partial"] = True
            cut = next((trans[r] for r in s.get("extra_material_refs") or [] if r in trans), None)
            if cut:
                items[-1]["transition"] = {"name": cut.get("name") or "", "dur": (cut.get("duration") or 5e5) / 1e6}
        if items:
            out.append({"type": "video", "name": "Video chính" if not out else f"B-roll {len(out)}", "items": sorted(items, key=lambda i: i["at"])})
    return out


def to_plan(d, project_dir):
    """plan.json form of a draft, enough for audit_plan(). Times in timeline seconds."""
    events, total, (cw, ch) = draft_events(d)
    texts, sfx, music, voice = [], [], [], []
    for e in events:
        k = e["k"]
        if k == "text":
            font = find_font(e.get("font_path"), project_dir)
            # draft_events sizes text by CapCut's own scale; plan.json sizes are the demo's, which differ by the font's metrics.
            size = e["size"] / (capcut_font_scale(font) if font else 1.0)
            # A stroke keeps text readable on any background the way a box does, so audit skips its contrast check too.
            texts.append({"at": e["at"], "dur": e["dur"], "text": e["text"], "x": e["x"], "y": e["y"], "size": size,
                          "font": font, "color": e["color"], "align": e.get("align", "center"), "sub": e.get("sub", False),
                          **({"bg": {"color": e["bg_color"] or "#000000"}} if e["bg"] or e["stroke"] else {})})
        elif k in ("sfx", "music", "voice"):
            {"sfx": sfx, "music": music, "voice": voice}[k].append({"at": e["at"], "dur": e["dur"], "file": media(e["file"], project_dir),
                                                                     "from": e["src"], "speed": e["speed"], "volume": e["vol"]})
    tracks = video_tracks(d, project_dir) + [
        {"type": "text", "name": "Chữ", "items": texts},
        {"type": "audio", "name": "SFX", "items": sfx},
        {"type": "audio", "name": "Nhạc", "music": True, "items": music},
        {"type": "audio", "name": "Giọng", "items": voice},
    ]
    return {"canvas": [cw, ch], "tracks": [t for t in tracks if t["items"]]}, total


def has_audio(path, cache={}):
    if path not in cache:
        res = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", path],
                             capture_output=True, text=True)
        cache[path] = res.returncode == 0 and bool(res.stdout.strip())
    return cache[path]


def speech_pieces(plan):
    """Pieces that carry the talk: separate voice-over, and main-track video whose sound is on."""
    tracks = {t["name"]: t["items"] for t in plan["tracks"]}
    out = [dict(it, voice=True) for it in tracks.get("Giọng", [])]
    out += [dict(it, voice=False) for it in tracks.get("Video chính", [])]
    # A muted piece (an old voice kept at volume 0) is not heard, so its silences are not pauses.
    return sorted((p for p in out if p["dur"] > 0.1 and p.get("volume", 1.0) > 0.01 and os.path.isfile(p["file"]) and has_audio(p["file"])),
                  key=lambda p: p["at"])


def mix_speech(pieces, total, out_wav):
    """The talk as heard on the timeline: each piece cut from its file and delayed to its place, 16 kHz mono."""
    args, chains = ["ffmpeg", "-v", "error", "-y"], []
    for n, p in enumerate(pieces):
        args += ["-ss", f"{p['from']:.3f}", "-t", f"{p['dur'] * p['speed']:.3f}", "-i", p["file"]]
        tempo = f"atempo={p['speed']:.4f}," if abs(p["speed"] - 1.0) > 0.01 and 0.5 <= p["speed"] <= 2.0 else ""
        chains.append(f"[{n}:a]{tempo}aresample=16000,pan=mono|c0=c0,volume={max(p.get('volume', 1.0), 0.05):.3f},"
                      f"adelay={int(round(p['at'] * 1000))}:all=1[a{n}]")
    mix = "".join(f"[a{n}]" for n in range(len(pieces)))
    graph = ";".join(chains) + f";{mix}amix=inputs={len(pieces)}:normalize=0:duration=longest[out]"
    args += ["-filter_complex", graph, "-map", "[out]", "-t", f"{total:.3f}", "-ar", "16000", "-ac", "1", out_wav]
    return subprocess.run(args, capture_output=True).returncode == 0 and os.path.exists(out_wav)


def pause_issues(plan, total):
    import speech_gaps as sg

    pieces = speech_pieces(plan)[:MAX_SPEECH_PIECES]
    if not pieces:
        return []
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, "timeline.wav")
        if not mix_speech(pieces, total, wav):
            return [{"kind": "audio", "at": 0.0, "detail": "Không trộn được tiếng thoại của timeline để đo khoảng lặng.", "warn": "AUDIO MIX FAILED"}]
        db = sg._db(wav)
    thr = sg.speech_threshold(db)
    overlays = [it for t in plan["tracks"] if t["name"].startswith("B-roll") for it in t["items"]]
    covers = [(it["at"], it["at"] + it["dur"]) for it in overlays]
    covered = lambda t: any(s - 0.02 <= t <= e + 0.02 for s, e in covers)  # noqa: E731
    issues, gaps = [], []
    for p in pieces:
        for r0, r1 in sg.find_pauses(db, p["at"], p["at"] + p["dur"], thr=thr, step=sg.STEP):
            gaps.append((r0, r1))
            hidden = p["voice"] or covered(r0) or covered(r1)
            if not hidden and r1 - r0 < sg.FACE_PAUSE:
                continue
            cut = f"cắt bỏ {r0 + sg.KEEP_TAIL:.2f}–{r1 - sg.KEEP_HEAD:.2f}s rồi dồn phần sau lên"
            where = "dưới B-roll/giọng đọc" if hidden else "trên mặt người nói (cắt sẽ thành jump cut: phủ B-roll lên chỗ nối hoặc để nguyên)"
            issues.append({"kind": "pause", "at": r0, "detail": f"Khoảng lặng {r1 - r0:.2f}s ({r0:.2f}–{r1:.2f}s) {where}: {cut}.",
                           "warn": f"PAUSE {r1 - r0:.2f}s at {r0:.2f}-{r1:.2f}s"})
    marks = [(it["at"], "Cắt B-roll") for it in overlays]
    marks += [(it["at"], f"Chữ \"{str(it['text'])[:24]}\"") for t in plan["tracks"] if t["type"] == "text" for it in t["items"]]
    for t, label in marks:
        g = next(((s, e) for s, e in gaps if s + 0.05 < t < e - 0.05), None)
        if g:
            issues.append({"kind": "off-beat", "at": t, "detail": f"{label} ở {t:.2f}s rơi vào khoảng lặng {g[0]:.2f}–{g[1]:.2f}s: dời về chữ kế tiếp ({g[1]:.2f}s) hoặc cắt khoảng lặng.",
                           "warn": f"OFF-BEAT {label} at {t:.2f}s"})
    return issues


def audit_draft(project_dir, draft, check_frames=True):
    plan, total = to_plan(draft, project_dir)
    # The voice check runs on the talk as heard (voice-over and the main track's own sound), not only voice tracks.
    issues = audit_plan(plan, check_frames=check_frames, check_audio=False) if plan["tracks"] else []
    return issues + pause_issues(plan, total) + voice_edge_issues(speech_pieces(plan))


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--draft", required=True)
    ap.add_argument("--from", dest="start", type=float, default=None)
    ap.add_argument("--to", dest="end", type=float, default=None)
    ap.add_argument("--since", default="")
    ap.add_argument("--no-frames", action="store_true")
    ap.add_argument("--json", default="")
    args = ap.parse_args()

    project_dir = os.path.abspath(args.project)
    issues = audit_draft(project_dir, load(args.draft), check_frames=not args.no_frames)
    if args.since and os.path.isfile(args.since):
        old = {(i["kind"], i["detail"]) for i in audit_draft(project_dir, load(args.since), check_frames=not args.no_frames)}
        issues = [i for i in issues if (i["kind"], i["detail"]) not in old]
    lo = args.start if args.start is not None else float("-inf")
    hi = args.end if args.end is not None else float("inf")
    issues = sorted((i for i in issues if lo - 0.01 <= i["at"] <= hi + 0.01), key=lambda i: i["at"])
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(issues, f, ensure_ascii=False, indent=1)
    if not issues:
        print("AUDIT OK (0 cảnh báo)")
        return
    print(f"AUDIT: {len(issues)} cảnh báo")
    for i in issues:
        print(f"  [WARN] {i['at']:.2f}s {i['detail']}")


if __name__ == "__main__":
    main()
