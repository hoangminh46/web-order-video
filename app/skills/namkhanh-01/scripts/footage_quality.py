"""Sharpness (Laplacian variance at 540 px wide) and shake (median frame-to-frame shift in px at 540 wide, 0.1 s apart) of every clip under the folders. The user rejected shop shots with shake 3-13 and sharpness 320-960 on V11.05; prefer shake under 1 (a tripod). Writes quality.json.
    PYTHONUTF8=1 python footage_quality.py "<thư mục B-roll>" ["<thư mục khác>"]
"""
import cv2, sys, os, json, numpy as np
from concurrent.futures import ThreadPoolExecutor
sys.stdout.reconfigure(encoding="utf-8")
roots = sys.argv[1:]
seen, files = set(), []
for r in roots:
    r_abs = os.path.abspath(r)
    if os.path.isfile(r_abs) and r_abs.lower().endswith((".mov", ".mp4")):
        if r_abs not in seen:
            seen.add(r_abs); files.append(r_abs)
    elif os.path.isdir(r_abs):
        for d, _, fs in sorted(os.walk(r_abs)):
            for f in sorted(fs):
                if f.lower().endswith((".mov", ".mp4")):
                    full = os.path.join(d, f)
                    if full not in seen:
                        seen.add(full); files.append(full)
def one(p):
    cap = cv2.VideoCapture(p); fps = cap.get(cv2.CAP_PROP_FPS) or 30; n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    dur = n / fps; out = []
    for t in np.linspace(0.5, max(0.6, dur - 0.8), 8):
        pair = []
        for dt in (0, 0.1):
            cap.set(cv2.CAP_PROP_POS_MSEC, (t + dt) * 1000); ok, fr = cap.read()
            if not ok: break
            h, w = fr.shape[:2]; g = cv2.cvtColor(cv2.resize(fr, (540, int(540 * h / w))), cv2.COLOR_BGR2GRAY)
            pair.append(g.astype(np.float32))
        if len(pair) < 2: continue
        sharp = cv2.Laplacian(pair[0], cv2.CV_32F).var()
        (dx, dy), _ = cv2.phaseCorrelate(pair[0], pair[1])
        out.append((t, sharp, (dx * dx + dy * dy) ** .5))
    return p, dur, out
with ThreadPoolExecutor(6) as ex:
    res = list(ex.map(one, files))
rows = []
for p, dur, out in res:
    if not out: continue
    s = np.array([o[1] for o in out]); m = np.array([o[2] for o in out])
    rows.append(dict(f=p.replace("\\", "/"), dur=round(dur, 1), sharp=round(float(np.median(s))), shake=round(float(np.median(m)), 2),
                     per=[(round(o[0], 1), round(o[1]), round(o[2], 1)) for o in out]))
json.dump(rows, open("quality.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
for r in sorted(rows, key=lambda r: -r["sharp"]):
    print(f"{r['sharp']:6d} {r['shake']:5.2f} {r['dur']:6.1f}  {r['f'].split('THÁNG 11/')[-1]}")
