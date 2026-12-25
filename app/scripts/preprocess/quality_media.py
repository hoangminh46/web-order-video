"""Shared B-roll analyzer (advisory metrics): sharpness, shake, the best spans to cut from, hand/object action, same-scene clips."""
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
VIDEO = (".mov", ".mp4", ".m4v", ".webm", ".mkv", ".avi")
STEP = 0.5       # seconds between samples
WINDOW = 2.5     # length of a suggested span
CUT = 0.4        # likeness of two neighbouring frames across a hard cut; real cuts score up to 0.33, a lid swung past the lens 0.41+
SAME_SCENE = 0.75  # thumbnail correlation; on real shop footage same-angle clips score 0.77+, unrelated ones up to 0.65
# shortcut: clips over a minute are read in 12 spread pieces, not end to end; raise it if long B-roll becomes common.
FULL_READ, PIECES, PIECE = 60, 12, 4.0


def moved_share(a, b):
    """% of the picture that moved on its own between two small grey frames, after undoing the camera's own move:
    (in fine detail, in large shapes). Fine detail also counts mosaic tiles shimmering under a pan."""
    pts = cv2.goodFeaturesToTrack(a, 200, 0.005, 8)
    if pts is None or len(pts) < 8:
        return 0.0, 0.0
    to, ok, _ = cv2.calcOpticalFlowPyrLK(a, b, pts, None)
    ok = ok[:, 0] == 1
    m = cv2.estimateAffinePartial2D(pts[ok], to[ok], ransacReprojThreshold=1)[0] if ok.sum() >= 8 else None
    if m is None:
        return 0.0, 0.0
    back = cv2.warpAffine(a, m, (a.shape[1], a.shape[0]), borderMode=cv2.BORDER_REPLICATE)
    diffs = [cv2.absdiff(cv2.GaussianBlur(back, k, 0), cv2.GaussianBlur(b, k, 0))[12:-12, 12:-12] for k in ((5, 5), (17, 17))]
    return tuple(float((d > 12).mean() * 100) if d.size else 0.0 for d in diffs)


def thumbnail(frame):
    """Small colour picture as a unit vector: the dot product of two is how alike they look (1 = same)."""
    v = cv2.resize(frame, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    v -= v.mean()
    return v / (np.linalg.norm(v) + 1e-6)


def hard_cuts(cap, samples):
    """Times where footage that was already edited jumps to another shot. Only stretches whose ends look different are read
    frame by frame: a hand or a fast pan changes the picture over many frames, a cut within one."""
    cuts = []
    for p, q in zip(samples, samples[1:]):
        if q["t"] - p["t"] > 1.5 * STEP or p["thumb"] @ q["thumb"] >= CUT:
            continue
        cap.set(cv2.CAP_PROP_POS_MSEC, p["t"] * 1000)
        last, alike = None, []
        while True:
            ok, fr = cap.read()
            t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
            if not ok or t > q["t"] + 0.01:
                break
            now = thumbnail(fr)
            if last is not None:
                alike.append((float(last @ now), round(t, 2)))
            last = now
        # One jump between frames that otherwise match; a blurred object crossing the lens lowers several in a row.
        for n, (v, t) in enumerate(alike):
            near = [x for x, _ in alike[max(0, n - 1):n] + alike[n + 1:n + 2]]
            if v < CUT and all(x > 0.7 for x in near):
                cuts.append(t)
    return cuts


def read_samples(path):
    """(duration, samples, hard cuts). Reads straight through: on 4K footage seeking to each sample costs more than decoding it all."""
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    dur = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) / fps
    far = max(3, round(fps * 0.1))  # the frame 0.1 s later
    per = max(far + 1, round(fps * STEP))
    starts = [None] if dur <= FULL_READ else np.linspace(0, dur - PIECE - 0.5, PIECES)
    out = []
    for start in starts:
        if start is not None:
            cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
        i, run = 0, {}
        while (start is None or i < PIECE * fps) and cap.grab():
            k = i % per
            i += 1
            if k not in (0, 1, 2, 3, far):
                continue
            ok, fr = cap.retrieve()
            if not ok:
                break
            if k == 0:
                t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
            h, w = fr.shape[:2]
            fr = cv2.resize(fr, (540, max(2, int(540 * h / w))))
            run[k] = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
            if k == 0:
                thumb = thumbnail(fr)
            if k != far:
                continue
            g = {n: v.astype(np.float32) for n, v in run.items()}
            dx, dy = cv2.phaseCorrelate(g[0], g[far])[0]
            # Jitter: change of motion between consecutive frames. A smooth pan moves a lot but steadily (~0),
            # a hand-held shake keeps changing direction. Real footage: pans <= 0.7, hand-held shake >= 1.
            d = [np.array(cv2.phaseCorrelate(g[n], g[n + 1])[0]) for n in range(3)]
            small = [cv2.resize(run[n], None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA) for n in (0, far)]
            detail, moved = moved_share(*small)
            out.append(dict(
                t=t,
                sharp=float(cv2.Laplacian(g[0], cv2.CV_32F).var()),
                shake=float(np.hypot(dx, dy)),
                jitter=float(max(np.linalg.norm(d[1] - d[0]), np.linalg.norm(d[2] - d[1]))),
                detail=detail,
                moved=moved,
                blown=float((run[0] > 250).mean()),
                black=float((run[0] < 8).mean()),
                thumb=thumb,
            ))
            run = {}
    cuts = hard_cuts(cap, out)
    cap.release()
    return dur, out, cuts


def best_spans(samples, dur, cuts=(), limit=3):
    """Up to `limit` spans of WINDOW seconds that are sharp and steady for this clip, best first, none across a hard cut.
    [] = nothing that long to choose."""
    if len(samples) < 2:
        return []
    col = {k: np.array([s[k] for s in samples]) for k in ("t", "sharp", "shake", "jitter", "blown", "black")}
    # Sharpness also follows what is in the frame, so only a large drop within the same clip counts much (square root).
    q = np.sqrt(np.minimum(col["sharp"] / max(np.percentile(col["sharp"], 90), 1e-6), 1))
    q = q - 0.5 * np.clip(col["jitter"] - 0.6, 0, 1.5) - 0.03 * np.clip(col["shake"] - 4, 0, 20)
    q = np.clip(q - 1.5 * np.clip(col["blown"] - 0.15, 0, 0.5) - 1.5 * np.clip(col["black"] - 0.3, 0, 0.5), 0, 1)
    found = []
    for a in col["t"]:
        inside = (col["t"] >= a - 0.01) & (col["t"] <= a + WINDOW + 0.01)
        if any(a < c < a + WINDOW for c in cuts):
            continue
        if a + WINDOW <= dur + 0.05 and inside.sum() >= WINDOW / STEP:
            found.append(((q[inside].min() + q[inside].mean()) / 2, float(a)))
    found.sort(key=lambda c: (-c[0], c[1]))
    out = []
    for score, a in found:
        if len(out) < limit and score >= 0.8 * found[0][0] and score > 0.3 and all(abs(a - b) >= WINDOW for b, _ in out):
            out.append((a, min(a + WINDOW, dur)))
    return [[round(a, 1), round(b, 1)] for a, b in out]


def action_spans(samples, dur, cuts=(), limit=3):
    """Spans where a hand, person or object moves in the frame, in time order. Only for clips that are otherwise still:
    walking past near things makes them shift too, and moved_share() cannot always tell the two apart."""
    # Real clips: a hand on a product leaves 3.0 or less here, walking through a shop 4.4 or more.
    if len(samples) < 4 or np.percentile([s["detail"] for s in samples], 25) >= 3.6:
        return []
    spans = []
    for s in samples:
        if s["moved"] < 5:
            continue
        if spans and s["t"] - spans[-1][1] <= 2 * STEP + 0.1 and not any(spans[-1][1] < c <= s["t"] for c in cuts):
            spans[-1][1] = s["t"]
            spans[-1][2].append(s["moved"])
        else:
            spans.append([s["t"], s["t"], [s["moved"]]])
    spans = [x for x in spans if len(x[2]) >= 2 and max(x[2]) >= 8]
    spans = sorted(sorted(spans, key=lambda x: -sum(x[2]))[:limit])
    return [[round(a, 1), round(min(b + STEP, dur), 1)] for a, b, _ in spans]


def mark_same_scene(rows, thumbs):
    """Give each clip that shows the same scene from the same angle as a sharper one that clip's path in `same`."""
    leaders = []
    for i in sorted(range(len(rows)), key=lambda i: -rows[i]["sharp"]):
        lead = next((j for j in leaders if (thumbs[i] @ thumbs[j].T).max() >= SAME_SCENE), None)
        if lead is None:
            leaders.append(i)
        else:
            rows[i]["same"] = rows[lead]["f"]


def analyze_quality(roots):
    seen, files = set(), []
    for r in roots:
        r_abs = os.path.abspath(r)
        if os.path.isfile(r_abs) and r_abs.lower().endswith(VIDEO):
            if r_abs not in seen:
                seen.add(r_abs); files.append(r_abs)
        elif os.path.isdir(r_abs):
            for d, _, fs in sorted(os.walk(r_abs)):
                for f in sorted(fs):
                    if f.lower().endswith(VIDEO):
                        full = os.path.join(d, f)
                        if full not in seen:
                            seen.add(full); files.append(full)

    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(read_samples, files))

    rows, thumbs = [], []
    for p, (dur, out, cuts) in zip(files, res):
        if not out:
            continue
        rows.append(dict(
            f=p.replace("\\", "/"),
            dur=round(dur, 1),
            sharp=round(float(np.median([s["sharp"] for s in out]))),
            shake=round(float(np.median([s["shake"] for s in out])), 2),
            jitter=round(float(np.median([s["jitter"] for s in out])), 2),
            best=best_spans(out, dur, cuts),
            action=action_spans(out, dur, cuts),
            cuts=cuts,
        ))
        thumbs.append(np.array([s["thumb"] for s in out]))
    mark_same_scene(rows, thumbs)
    json.dump(rows, open("quality.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    return rows


if __name__ == "__main__":
    rows = analyze_quality(sys.argv[1:])
    for r in sorted(rows, key=lambda r: -r["sharp"]):
        print(f"{r['sharp']:6d} {r['shake']:5.2f} {r['dur']:6.1f}  {os.path.basename(r['f'])}  best={r['best']} action={r['action']} cuts={r['cuts']} same={os.path.basename(r.get('same', ''))}")
