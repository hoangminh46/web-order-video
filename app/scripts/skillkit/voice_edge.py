"""Find another person's voice at the edge of a speech piece: the camera operator's "quay" / "cắt", a voice from
the room, right before or after the speaker's line, split from it by a short pause. Loudness alone cannot tell
it from the line (both sit above -35 dB), so the check compares pitch with the rest of the piece.
Used by transcribe_media.py (to move onset_s/onset_e past it) and audit.py (to warn on a timeline).
"""
import numpy as np

STEP = 0.05             # seconds per frame, as the rest of the pipeline
SPEECH_DB = -35.0       # speech is about -35 dB and louder
MIN_GAP = 0.10          # a pause this long separates the other voice from the line
EDGE_MAX = 0.6          # the other voice is a short cue ("quay", "cắt"), no longer than this
MIN_REST = 0.40         # seconds of voiced speech the main speaker must have to compare with
RATIO = 1.45            # pitch apart by more than this (~6.5 semitones) = another person
RANGE_MARGIN = 1.15     # and outside the speaker's usual range (10-90 % of the whole file) by more than this
MIN_CONF = 0.45         # autocorrelation strength for a frame to count as voiced


def _f0(w, sr):
    """Pitch of one frame by autocorrelation, or None when unvoiced. The shortest strong lag wins, so a
    period twice too long (the usual autocorrelation error) does not halve the pitch."""
    w = w - w.mean()
    e = float(np.dot(w, w))
    if e <= 1e-9:
        return None
    r = np.correlate(w, w, "full")[len(w) - 1:] / e
    lo, hi = int(sr / 450), min(len(r) - 1, int(sr / 70))
    if hi <= lo + 2:
        return None
    seg = r[lo:hi]
    best = float(seg.max())
    if best < MIN_CONF:
        return None
    for k in range(1, len(seg) - 1):
        if seg[k] >= 0.85 * best and seg[k] >= seg[k - 1] and seg[k] >= seg[k + 1]:
            return sr / (lo + k)
    return sr / (lo + int(seg.argmax()))


def _frames(x, sr):
    n = int(STEP * sr)
    m = len(x) // n
    if m == 0:
        return np.zeros(0), []
    f = x[:m * n].reshape(m, n)
    db = 20 * np.log10(np.maximum(1e-6, np.sqrt((f * f).mean(axis=1))))
    pitch = [_f0(f[i], sr) if db[i] >= SPEECH_DB else None for i in range(m)]
    return db, pitch


def _apart(a, b):
    return max(a, b) / min(a, b) >= RATIO


def _edge(db, pitch, order):
    """Walk the frames in `order` (forward for the start, backward for the end): the first sound, then a pause of
    MIN_GAP or more within EDGE_MAX. Returns (frame indexes of that sound, index of the first frame after the pause)."""
    gap_steps = int(round(MIN_GAP / STEP))
    edge_steps = int(round(EDGE_MAX / STEP))
    lead, quiet = [], 0
    for i in order:
        if db[i] >= SPEECH_DB:
            if lead and quiet >= gap_steps:
                return lead, i
            if lead and abs(i - lead[0]) >= edge_steps:
                return None
            lead.append(i)
            quiet = 0
        elif lead:
            quiet += 1
    return None


def _mono(x):
    x = np.asarray(x, dtype=np.float32)
    return x.mean(axis=1) if x.ndim > 1 else x


def voice_range(x, sr):
    """The speaker's usual pitch over a whole recording (10-90 % of its loud voiced frames), or None when too
    little is voiced. Tones and emphasis stay inside it; a short cue from someone else rarely moves it."""
    db, pitch = _frames(_mono(x), sr)
    if not len(db):
        return None
    top = float(db.max())
    v = [p for d, p in zip(db, pitch) if p and d >= top - 15.0]
    if len(v) * STEP < 1.0:
        return None
    return float(np.percentile(v, 10)), float(np.percentile(v, 90))


def foreign_edges(x, sr, a=0.0, b=None, usual=None):
    """For the piece x[a:b] (seconds), the seconds where the main speaker's line really starts and ends when
    another voice sits at an edge, else None for that edge: (start or None, end or None).
    `usual` is voice_range() of the whole recording; without it the check is skipped (pitch alone misfires on
    expressive speech)."""
    if not usual:
        return None, None
    x = _mono(x)
    i0 = max(0, int(a * sr))
    i1 = len(x) if b is None else min(len(x), int(b * sr))
    db, pitch = _frames(x[i0:i1], sr)
    m = len(db)
    if m == 0:
        return None, None
    out = []
    for order in (range(m), range(m - 1, -1, -1)):
        hit = _edge(db, pitch, list(order))
        if not hit:
            out.append(None)
            continue
        lead, after = hit
        edge_p = [pitch[i] for i in lead if pitch[i]]
        lo_i, hi_i = (after, m) if order.start == 0 else (0, after + 1)
        # The speaker's voice from the loud frames only: room hiss and breaths carry no reliable pitch.
        loud = float(db[lo_i:hi_i].max()) - 12.0 if hi_i > lo_i else 0.0
        rest_p = [pitch[i] for i in range(lo_i, hi_i) if pitch[i] and db[i] >= loud]
        ep = float(np.median(edge_p)) if edge_p else 0.0
        outside = edge_p and (ep * RANGE_MARGIN < usual[0] or ep > usual[1] * RANGE_MARGIN)
        if len(edge_p) < 2 or len(rest_p) * STEP < MIN_REST or not outside or not _apart(ep, float(np.median(rest_p))):
            out.append(None)
            continue
        # The line starts at the first frame after the pause, or ends after the last one before it.
        t = after * STEP if order.start == 0 else (after + 1) * STEP
        out.append(round(a + t, 2))
    return out[0], out[1]


def _self_check():
    sr = 16000

    def tone(hz, dur, amp=0.3):
        t = np.arange(int(dur * sr)) / sr
        # A few harmonics, as a voice has, so autocorrelation sees a real period.
        return (amp * (np.sin(2 * np.pi * hz * t) + 0.5 * np.sin(4 * np.pi * hz * t) + 0.3 * np.sin(6 * np.pi * hz * t))).astype(np.float32)

    gap = np.zeros(int(0.15 * sr), dtype=np.float32)
    usual = voice_range(tone(260, 3.0), sr)
    assert usual and 240 <= usual[0] <= usual[1] <= 280, usual
    # A man says "quay" (150 Hz), a pause, then the woman's line (260 Hz).
    x = np.concatenate([tone(150, 0.3), gap, tone(260, 2.0)])
    s, e = foreign_edges(x, sr, usual=usual)
    assert s is not None and abs(s - 0.45) <= 0.06 and e is None, (s, e)
    # Same, at the end: "cắt" after the line.
    x = np.concatenate([tone(260, 2.0), gap, tone(140, 0.3)])
    s, e = foreign_edges(x, sr, usual=usual)
    assert s is None and e is not None and abs(e - 2.0) <= 0.06, (s, e)
    # One speaker with a short first word and a pause ("Và, ..."): pitch close, nothing found.
    x = np.concatenate([tone(230, 0.3), gap, tone(260, 2.0)])
    assert foreign_edges(x, sr, usual=usual) == (None, None)
    # A line without a pause at its edges.
    assert foreign_edges(tone(260, 2.0), sr, usual=usual) == (None, None)
    # A speaker whose voice ranges widely: a low first word inside that range is theirs.
    x = np.concatenate([tone(150, 0.3), gap, tone(260, 2.0)])
    assert foreign_edges(x, sr, usual=(140.0, 300.0)) == (None, None)
    print("voice_edge self-check ok")


if __name__ == "__main__":
    _self_check()
