"""Shared B-roll sharpness & shake analyzer (advisory metrics)."""
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
VIDEO = (".mov", ".mp4", ".m4v", ".webm", ".mkv", ".avi")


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

    def one(p):
        cap = cv2.VideoCapture(p)
        fps = cap.get(cv2.CAP_PROP_FPS) or 30
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        dur = n / fps
        out = []

        def gray(fr):
            h, w = fr.shape[:2]
            return cv2.cvtColor(cv2.resize(fr, (540, max(2, int(540 * h / w)))), cv2.COLOR_BGR2GRAY).astype(np.float32)

        for t in np.linspace(0.5, max(0.6, dur - 0.8), 8):
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
            run = []
            for _ in range(4):
                ok, fr = cap.read()
                if not ok:
                    break
                run.append(gray(fr))
            cap.set(cv2.CAP_PROP_POS_MSEC, (t + 0.1) * 1000)
            ok, fr = cap.read()
            if len(run) < 4 or not ok:
                continue
            sharp = cv2.Laplacian(run[0], cv2.CV_32F).var()
            (dx, dy), _ = cv2.phaseCorrelate(run[0], gray(fr))
            # Jitter: change of motion between consecutive frames. A smooth pan moves a lot but steadily (~0),
            # a hand-held shake keeps changing direction. Real footage: pans <= 0.7, hand-held shake >= 1.
            d = [np.array(cv2.phaseCorrelate(run[k], run[k + 1])[0]) for k in range(3)]
            jit = max(np.linalg.norm(d[1] - d[0]), np.linalg.norm(d[2] - d[1]))
            out.append((t, sharp, (dx * dx + dy * dy) ** 0.5, jit))
        cap.release()
        return p, dur, out

    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(one, files))

    rows = []
    for p, dur, out in res:
        if not out:
            continue
        s = np.array([o[1] for o in out])
        m = np.array([o[2] for o in out])
        rows.append(dict(
            f=p.replace("\\", "/"),
            dur=round(dur, 1),
            sharp=round(float(np.median(s))),
            shake=round(float(np.median(m)), 2),
            jitter=round(float(np.median([o[3] for o in out])), 2),
            per=[(round(o[0], 1), round(o[1]), round(o[2], 1)) for o in out],
        ))
    json.dump(rows, open("quality.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    return rows


if __name__ == "__main__":
    rows = analyze_quality(sys.argv[1:])
    for r in sorted(rows, key=lambda r: -r["sharp"]):
        print(f"{r['sharp']:6d} {r['shake']:5.2f} {r['dur']:6.1f}  {os.path.basename(r['f'])}")
