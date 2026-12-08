"""Find silent pauses inside the kept A-roll so a plan can cut them (shared by the bltk style libs).

The libs call pause_warnings() from their audit; it only reports, it never edits the cut list.
"""
import os

import numpy as np
import soundfile as sf

STEP = 0.02
THR_DB = -32.0
SPEECH_DROP = 22.0    # a quiet recording's threshold sits this far below its loud speech (95th percentile)
MIN_PAUSE = 0.35      # shorter gaps (0.25-0.34s) are natural Vietnamese breath/clause rhythm
FACE_PAUSE = 0.40     # on camera a cut is a jump cut, so only long pauses are worth suggesting
KEEP_TAIL = 0.05      # kept after the last word so its decay is not clipped
KEEP_HEAD = 0.08      # kept before the next word so soft initials (H, Th, X, S) survive

_CACHE = {}


def _db(wav):
    if wav not in _CACHE:
        a, sr = sf.read(wav, dtype="float32")
        if a.ndim > 1:
            a = a.mean(axis=1)
        hop = int(sr * STEP)
        n = len(a) // hop
        fr = a[:n * hop].reshape(n, hop)
        _CACHE[wav] = 20.0 * np.log10(np.maximum(1e-6, np.sqrt(np.mean(fr * fr, axis=1))))
    return _CACHE[wav]


def speech_threshold(db):
    """THR_DB, lowered for a quiet recording so its soft syllables still count as speech."""
    # shortcut: assumes the noise floor sits well under p95 - SPEECH_DROP; a loud room then hides pauses.
    return min(THR_DB, float(np.percentile(db, 95)) - SPEECH_DROP) if len(db) else THR_DB


def find_pauses(db, a, b, thr=THR_DB, min_pause=MIN_PAUSE, blip=2, step=STEP):
    """Raw (start, end) silent runs >= min_pause between speech inside raw [a, b].

    Loud blips of <= `blip` frames inside silence (clicks, lip smacks) count as silence; a longer sound
    (a breath-onset "H") ends the pause, so the cut never swallows it.
    """
    i0, i1 = max(0, int(round(a / step))), min(len(db), int(round(b / step)))
    loud = [bool(db[i] >= thr) for i in range(i0, i1)]
    n = len(loud)
    k = 0
    while k < n:
        if not loud[k]:
            k += 1
            continue
        j = k
        while j < n and loud[j]:
            j += 1
        if j - k <= blip and k > 0 and j < n:
            loud[k:j] = [False] * (j - k)
        k = j
    out = []
    k = 0
    seen_speech = False
    while k < n:
        if loud[k]:
            seen_speech = True
            k += 1
            continue
        j = k
        while j < n and not loud[j]:
            j += 1
        if seen_speech and j < n and (j - k) * step >= min_pause - 1e-6:
            out.append((round((i0 + k) * step, 2), round((i0 + j) * step, 2)))
        k = j
    return out


def pause_warnings(aroll, covers, marks, wav="audio.wav"):
    """Warnings for pauses inside kept A-roll pieces and for cut/text marks that land in a pause.

    aroll:  dicts with raw a, b, timeline t (and voice=True for voice-over pieces, which have no picture).
    covers: timeline (start, end) spans where B-roll hides the speaker.
    marks:  timeline (t, label) points that should land on speech (B-roll cuts, titles).
    """
    if not aroll or not os.path.exists(wav):
        return []
    db = _db(wav)
    thr = speech_threshold(db)

    def covered(t):
        return any(s - 0.02 <= t <= e + 0.02 for s, e in covers)

    out, gaps = [], []
    for idx, p in enumerate(aroll):
        for r0, r1 in find_pauses(db, p["a"], p["b"], thr=thr):
            t0, t1 = p["t"] + r0 - p["a"], p["t"] + r1 - p["a"]
            gaps.append((t0, t1))
            split = f"({p['a']:.2f}, {r0 + KEEP_TAIL:.2f}) + ({r1 - KEEP_HEAD:.2f}, {p['b']:.2f})"
            where = f"PAUSE {r1 - r0:.2f}s in A-roll #{idx} at raw {r0:.2f}-{r1:.2f} (timeline {t0:.2f}s)"
            # B-roll on either side of the pause hides the joint: the cut becomes a plain A-roll <-> B-roll cut.
            if p.get("voice") or covered(t0) or covered(t1):
                out.append(f"{where} under B-roll — split this set_aroll row into {split} (no jump cut: B-roll hides it); "
                           "a B-roll cut in or next to the pause moves onto the new joint, and T() marks in the removed gap re-anchor.")
            elif r1 - r0 >= FACE_PAUSE:
                out.append(f"{where} on camera — optional: cover the joint with B-roll and split into {split}; "
                           "otherwise leave it (a cut on the face is a jump cut).")
    for t, label in marks:
        g = next(((s, e) for s, e in gaps if s + 0.05 < t < e - 0.05), None)
        if g:
            out.append(f"OFF-BEAT {label} at {t:.2f}s lands in the silent pause {g[0]:.2f}-{g[1]:.2f}s — "
                       f"move it onto the next word ({g[1]:.2f}s) or cut the pause.")
    return out


if __name__ == "__main__":
    # Self-check: speech, 0.40 s pause with a 1-frame click, speech, 0.10 s gap, "H" burst, 0.12 s gap, speech.
    d = np.array([-15] * 20 + [-40] * 10 + [-20] + [-40] * 9 + [-15] * 20 + [-40] * 5 + [-15] * 3 + [-40] * 6 + [-15] * 10,
                 dtype=float)
    got = find_pauses(d, 0.0, len(d) * STEP)
    assert got == [(0.4, 0.8)], got
    w = pause_warnings([dict(a=0.0, b=len(d) * STEP, t=0.0)], [(0.7, 2.0)], [(0.6, "B-roll cut")], wav="__none__")
    assert w == [], w  # no audio file -> silent
    assert speech_threshold(np.array([-10.0] * 50 + [-60.0] * 50)) == THR_DB  # normal level keeps -32
    q = d - 20  # the same take recorded 20 dB quieter finds the same pause
    assert find_pauses(q, 0.0, len(q) * STEP, thr=speech_threshold(q)) == [(0.4, 0.8)]
    print("speech_gaps self-check ok")
