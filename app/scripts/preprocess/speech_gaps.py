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


def cut_bleed_warnings(db, aroll, thr, step=STEP):
    """Catch stray clipped syllables (e.g. tail of the previous sentence) or mid-word cuts at A-roll boundaries."""
    if not len(db) or not aroll:
        return []
    p95 = float(np.percentile(db, 95))
    loud_hi = p95 - 12.0
    dip_thr = max(thr, p95 - 15.0)
    min_piece = int(round(0.80 / step))
    head_scan = int(round(0.14 / step))
    max_burst = int(round(0.36 / step))
    adj_scan = int(round(0.30 / step))
    win_len = int(round(1.00 / step))
    out = []

    def _find_edge_bleed(seg_db):
        fl = next((k for k, v in enumerate(seg_db[:head_scan]) if v >= loud_hi), None)
        if fl is None:
            return None
        eb = next((k for k in range(fl + 1, min(len(seg_db), fl + max_burst)) if seg_db[k] < dip_thr), None)
        if eb is None:
            return None
        qe = eb
        while qe < len(seg_db) and (seg_db[qe] < dip_thr or (qe + 1 < len(seg_db) and seg_db[qe + 1] < dip_thr)):
            qe += 1
        dip_dur = (qe - eb) * step
        if dip_dur >= 0.28 and qe < len(seg_db) - 2:
            return (eb - fl) * step, dip_dur, qe * step
        return None

    for idx, p in enumerate(aroll):
        ra, rb, t = float(p["a"]), float(p["b"]), float(p["t"])
        # Two consecutive rows touching on raw clock are one continuous take split for zoom/transition — not an audio cut.
        prev_cont = idx > 0 and abs(ra - float(aroll[idx - 1]["b"])) <= 0.02
        next_cont = idx + 1 < len(aroll) and abs(float(aroll[idx + 1]["a"]) - rb) <= 0.02
        ia = max(0, int(round(ra / step)))
        ib = min(len(db), int(round(rb / step)))

        if not prev_cont and ib - ia > min_piece:
            # Only treat a short opening burst+pause as bleed when the previous sentence was active right before the cut,
            # so intentional 1-syllable openers after silence ("Không! [pause] ...") are never falsely trimmed.
            has_prev_speech = ia > 0 and float(db[max(0, ia - adj_scan):ia].max()) >= loud_hi
            bleed = _find_edge_bleed(db[ia:min(ib, ia + win_len)]) if has_prev_speech else None
            if bleed:
                burst_dur, dip_dur, next_off = bleed
                nxt = round(max(ra + 0.05, ra + next_off - KEEP_HEAD), 2)
                out.append(f"CUT_BLEED at start of A-roll #{idx} (raw {ra:.2f}s, timeline {t:.2f}s): "
                           f"stray {burst_dur:.2f}s sound before {dip_dur:.2f}s pause — start at {nxt:.2f}s instead.")
            elif ia >= 3 and float(db[ia - 3:ia].min()) >= loud_hi and float(db[ia:min(ib, ia + 3)].min()) >= loud_hi:
                out.append(f"CUT_BLEED at start of A-roll #{idx} (raw {ra:.2f}s, timeline {t:.2f}s): "
                           f"cut lands mid-word ({db[ia]:.0f} dB) — check onset.py and move start to silence.")

        if not next_cont and ib - ia > min_piece:
            has_next_speech = ib < len(db) and float(db[ib:min(len(db), ib + adj_scan)].max()) >= loud_hi
            bleed = _find_edge_bleed(db[max(ia, ib - win_len):ib][::-1]) if has_next_speech else None
            if bleed:
                burst_dur, dip_dur, prev_off = bleed
                cut_b = round(min(rb - 0.05, rb - prev_off + KEEP_TAIL), 2)
                out.append(f"CUT_BLEED at end of A-roll #{idx} (raw {rb:.2f}s, timeline {t + rb - ra:.2f}s): "
                           f"stray {burst_dur:.2f}s sound after {dip_dur:.2f}s pause — end at {cut_b:.2f}s instead.")
            elif ib + 3 <= len(db) and float(db[max(ia, ib - 3):ib].min()) >= loud_hi and float(db[ib:ib + 3].min()) >= loud_hi:
                out.append(f"CUT_BLEED at end of A-roll #{idx} (raw {rb:.2f}s, timeline {t + rb - ra:.2f}s): "
                           f"cut lands mid-word ({db[ib - 1]:.0f} dB) — check onset.py and move end to silence.")
    return out


def pause_warnings(aroll, covers, marks, wav="audio.wav"):
    """Warnings for pauses inside kept A-roll pieces, cut-bleed at piece edges, and marks that land in a pause.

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

    out, gaps = list(cut_bleed_warnings(db, aroll, thr)), []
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
    # Cut-bleed self-check: stray 0.20s syllable + 0.40s quiet dip (with -30dB breath) before real speech
    bleed_db = np.array([-14] * 10 + [-40] * 3 + [-14] * 10 + [-35] * 8 + [-30] * 2 + [-36] * 10 + [-14] * 50 + [-40] * 10, dtype=float)
    bw = cut_bleed_warnings(bleed_db, [dict(a=0.26, b=1.90, t=0.0)], speech_threshold(bleed_db))
    assert len(bw) == 1 and "CUT_BLEED at start" in bw[0], bw
    # Clean cut starting in silence -> 0 warnings; contiguous split across speech -> 0 warnings
    clean_db = np.array([-40] * 10 + [-14] * 80 + [-40] * 10, dtype=float)
    assert cut_bleed_warnings(clean_db, [dict(a=0.16, b=1.00, t=0.0), dict(a=1.00, b=1.84, t=0.84)], speech_threshold(clean_db)) == []
    # Mid-word non-contiguous cut -> warning
    mw = cut_bleed_warnings(clean_db, [dict(a=0.50, b=1.50, t=0.0)], speech_threshold(clean_db))
    assert len(mw) == 2 and all("cut lands mid-word" in x for x in mw), mw
    # Intentional dramatic 1-syllable opener after silence ("Không! [0.4s pause] ...") -> must NOT warn
    dramatic_db = np.array([-40] * 25 + [-14] * 10 + [-38] * 20 + [-14] * 50 + [-40] * 10, dtype=float)
    assert cut_bleed_warnings(dramatic_db, [dict(a=0.48, b=2.10, t=0.0)], speech_threshold(dramatic_db)) == []
    print("speech_gaps self-check ok")
