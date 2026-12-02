"""Check the agent's understanding of an order before it edits: work/broll_index.json and work/storyboard.json.

Run inside <order>/work. Writes storyboard_check.json (the server reads it) and storyboard/beat_NN.jpg thumbnails,
prints every problem, and exits 1 while an error remains.

broll_index.json: [{"clip": 3, "summary": "...", "segments": [{"s": 0, "e": 2.5, "desc": "...", "ok": true}]}]
storyboard.json:  {"message": "...", "audience": "...", "beats": [{"role": "hook", "s": 0.3, "e": 2.9,
                   "line": "lời đúng như transcript", "intent": "...", "on_screen": ["..."],
                   "shots": [{"clip": 3, "s": 0.5, "e": 2.0, "why": "..."}],
                   "alts": [up to 2 other shots the reviewer may swap in, same shape]}]}
Thumbnails: storyboard/beat_NN.jpg for each beat, storyboard/alt_NN_K.jpg for each alternative.
Beats are listed in the order they will play; their times are on the raw clock of transcript.json / clips.json
(the voice-over sits after the A-roll there, so times may go back), and must not reuse the same audio.
Shot times are seconds inside the B-roll clip.
"""
import difflib
import json
import os
import re
import subprocess
import sys
import unicodedata

sys.stdout.reconfigure(encoding="utf-8")

ROLES = {"hook", "problem", "solution", "proof", "detail", "recap", "offer", "cta", "other"}
BODY = {"solution", "proof", "detail"}
MIN_LINE_MATCH = 0.6
MAX_ALTS = 2
EPS = 0.05


def load(path, default=None):
    if not os.path.exists(path):
        return default
    try:
        return json.load(open(path, encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(f"{path} is not valid JSON: {exc}") from exc


def words(text):
    text = unicodedata.normalize("NFC", str(text)).lower()
    return re.findall(r"\w+", text)


def spoken_between(transcript, s, e):
    """Words whose middle falls inside [s, e]; segments without word timings count whole."""
    out = []
    for seg in transcript:
        ws = seg.get("w") or []
        if ws:
            out += [w["w"] for w in ws if s - EPS <= (w["s"] + w["e"]) / 2 <= e + EPS]
        elif s - EPS <= (seg["s"] + seg["e"]) / 2 <= e + EPS:
            out.append(seg.get("t", ""))
    return words(" ".join(out))


def check(work="."):
    errors, warnings = [], []
    j = lambda name: os.path.join(work, name)
    try:
        board = load(j("storyboard.json"))
        index = load(j("broll_index.json"), [])
        catalog = load(j("broll/catalog.json"), [])
        transcript = load(j("transcript.json"), [])
        clips = load(j("clips.json"), [])
    except ValueError as exc:
        return [str(exc)], warnings, None
    if not isinstance(board, dict) or not isinstance(board.get("beats"), list) or not board["beats"]:
        return ["storyboard.json is missing or has no beats."], warnings, board

    clip_by_i = {c["i"]: c for c in catalog}
    seg_by_clip = {}
    for entry in index if isinstance(index, list) else []:
        i = entry.get("clip")
        if i not in clip_by_i:
            errors.append(f"INDEX: clip #{i} is not in broll/catalog.json.")
            continue
        segs = entry.get("segments") or []
        if not segs or not str(entry.get("summary", "")).strip():
            errors.append(f"INDEX: clip #{i} needs a summary and at least one segment.")
        for sg in segs:
            if not (0 <= sg.get("s", -1) < sg.get("e", -1) <= clip_by_i[i]["dur"] + EPS) or not str(sg.get("desc", "")).strip():
                errors.append(f"INDEX: clip #{i} segment {sg} needs 0 <= s < e <= {clip_by_i[i]['dur']}s and a desc.")
        seg_by_clip[i] = segs
    missing = sorted(set(clip_by_i) - set(seg_by_clip))
    if missing:
        errors.append(f"INDEX: no entry yet for B-roll clips {missing}; look at broll/grids/clip_NNN.jpg for each.")

    raw_total = max((c["offset"] + c["dur"] for c in clips), default=None)
    voice_spans = [(c["offset"], c["offset"] + c["dur"]) for c in clips if c.get("voice")]
    beats = board["beats"]
    if not str(board.get("message", "")).strip():
        errors.append("message: state the one thing the viewer must remember.")
    if beats[0].get("role") != "hook":
        warnings.append("The first beat is not a hook.")
    if beats[-1].get("role") != "cta":
        errors.append("The last beat is not a cta; end with the call to action (the speaker's or the voice-over's).")

    used, seen_body = [], False
    for n, b in enumerate(beats, 1):
        tag = f"Beat {n}"
        s, e = b.get("s"), b.get("e")
        if not isinstance(s, (int, float)) or not isinstance(e, (int, float)) or not s < e:
            errors.append(f"{tag}: needs numbers s < e (raw seconds).")
            continue
        if b.get("role") not in ROLES:
            errors.append(f"{tag}: role must be one of {sorted(ROLES)}.")
        if not str(b.get("intent", "")).strip():
            errors.append(f"{tag}: intent is empty; say why this beat is in the video.")
        clash = next((m for m, (us, ue) in used if min(e, ue) - max(s, us) > EPS), None)
        if clash:
            errors.append(f"{tag}: {s:.2f}-{e:.2f}s reuses audio already in beat {clash}.")
        used.append((n, (s, e)))
        if b.get("role") == "recap" and not seen_body:
            errors.append(f"{tag}: a recap sums up points the viewer has not heard yet; move it after the solution/proof/detail beats.")
        seen_body = seen_body or b.get("role") in BODY
        if raw_total is not None and e > raw_total + EPS:
            errors.append(f"{tag}: ends at {e:.2f}s, past the end of the sources ({raw_total:.2f}s).")

        heard = spoken_between(transcript, s, e)
        said = words(b.get("line", ""))
        if heard and not said:
            errors.append(f"{tag}: line is empty but {s:.2f}-{e:.2f}s says: \"{' '.join(heard)}\".")
        elif heard:
            ratio = difflib.SequenceMatcher(None, said, heard).ratio()
            if ratio < MIN_LINE_MATCH:
                errors.append(f"{tag}: line does not match what is said at {s:.2f}-{e:.2f}s ({ratio:.0%}). "
                              f"Heard: \"{' '.join(heard)}\". Fix the times or the line.")

        shots = b.get("shots") or []
        in_voice = any(min(e, ve) - max(s, vs) > EPS for vs, ve in voice_spans)
        if in_voice and not shots:
            errors.append(f"{tag}: voice-over has no picture; add shots.")
        def valid_shot(sh, kind):
            i = sh.get("clip")
            ss, se = sh.get("s"), sh.get("e")
            if i not in clip_by_i:
                errors.append(f"{tag}: {kind} clip #{i} is not a B-roll clip.")
                return False
            if not isinstance(ss, (int, float)) or not isinstance(se, (int, float)) or not 0 <= ss < se <= clip_by_i[i]["dur"] + EPS:
                errors.append(f"{tag}: {kind} #{i} needs 0 <= s < e <= {clip_by_i[i]['dur']}s.")
                return False
            if not str(sh.get("why", "")).strip():
                errors.append(f"{tag}: {kind} #{i} has no why; tie the picture to the words.")
            good = sum(max(0.0, min(se, g["e"]) - max(ss, g["s"])) for g in seg_by_clip.get(i, []) if g.get("ok"))
            if i in seg_by_clip and good < (se - ss) / 2:
                errors.append(f"{tag}: {kind} #{i} {ss:.1f}-{se:.1f}s is mostly outside the parts broll_index marks ok.")
            return True

        shot_total = 0.0
        for sh in shots:
            if valid_shot(sh, "shot"):
                shot_total += sh["e"] - sh["s"]
        if shots and shot_total > (e - s) + 0.5:
            warnings.append(f"{tag}: shots last {shot_total:.1f}s but the beat is {e - s:.1f}s; they will be trimmed.")
        # Alternatives are what the reviewer can swap in with one click, so they must pass the same checks.
        alts = b.get("alts") or []
        if len(alts) > MAX_ALTS:
            errors.append(f"{tag}: at most {MAX_ALTS} alts.")
        for sh in alts:
            valid_shot(sh, "alt")
    return errors, warnings, board


def frame(path, sec, out):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{max(0.0, sec):.2f}", "-i", path, "-frames:v", "1",
                    "-vf", "scale=-2:360", out], capture_output=True)


def thumbnails(board, work="."):
    """One picture per beat: its first shot, or the speaker at the middle of the beat."""
    clip_by_i = {c["i"]: c for c in load(os.path.join(work, "broll/catalog.json"), [])}
    clips = load(os.path.join(work, "clips.json"), [])
    out_dir = os.path.join(work, "storyboard")
    os.makedirs(out_dir, exist_ok=True)
    for name in os.listdir(out_dir):
        os.remove(os.path.join(out_dir, name))
    for n, b in enumerate(board["beats"], 1):
        for k, alt in enumerate(b.get("alts") or [], 1):
            if alt.get("clip") in clip_by_i:
                frame(clip_by_i[alt["clip"]]["path"], (alt["s"] + alt["e"]) / 2, os.path.join(out_dir, f"alt_{n:02d}_{k}.jpg"))
        out = os.path.join(out_dir, f"beat_{n:02d}.jpg")
        shot = next((sh for sh in b.get("shots") or [] if sh.get("clip") in clip_by_i), None)
        if shot:
            frame(clip_by_i[shot["clip"]]["path"], (shot["s"] + shot["e"]) / 2, out)
            continue
        mid = (b["s"] + b["e"]) / 2
        src = next((c for c in clips if not c.get("voice") and c["offset"] <= mid < c["offset"] + c["dur"]), None)
        if src:
            frame(src["path"], src["src"] + mid - src["offset"], out)


def main():
    errors, warnings, board = check()
    if not errors:
        thumbnails(board)
    json.dump({"ok": not errors, "errors": errors, "warnings": warnings}, open("storyboard_check.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    for msg in errors:
        print(f"[ERROR] {msg}")
    for msg in warnings:
        print(f"[WARN] {msg}")
    print("STORYBOARD OK" if not errors else f"{len(errors)} error(s): fix storyboard.json / broll_index.json and run again.")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
