"""Analyze real video frames (1080x1920) to locate clean negative space, bright/cluttered areas, and speaker position.

Can be run standalone inside an order's `work/` folder:
    PYTHONUTF8=1 python scan_zones.py

Or imported by `v11lib.py` for automated contrast, person-overlap, and smart `best_y()` placement.
"""
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
SW, SH = 540, 960  # half-res 1080x1920 for fast analysis
_FRAME_CACHE = {}

BANDS = [
    ("Top",    220, 400),
    ("Upper",  400, 640),
    ("Center", 640, 1080),
    ("Lower",  1080, 1360),
    ("Bottom", 1360, 1580),
]


def grab_frame(path, sec):
    """Grab one 540x960 BGR frame at `sec` (cached by rounded 0.2s)."""
    key = (os.path.abspath(path), round(float(sec) * 5) / 5.0)
    if key in _FRAME_CACHE:
        return _FRAME_CACHE[key]
    res = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-ss", f"{max(0.0, float(sec)):.3f}", "-i", path,
            "-frames:v", "1", "-vf", f"scale={SW}:{SH}:force_original_aspect_ratio=increase,crop={SW}:{SH}",
            "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
        ],
        capture_output=True,
    )
    if len(res.stdout) < SW * SH * 3:
        return None
    img = np.frombuffer(res.stdout, np.uint8).reshape(SH, SW, 3)
    _FRAME_CACHE[key] = img
    return img


def analyze_crop(path, sec, x0, y0, x1, y1):
    """Measure background luma, bright ratio, edge busyness, and skin ratio inside a 1080x1920 box."""
    img = grab_frame(path, sec)
    if img is None:
        return None
    sx0 = max(0, min(SW - 2, int(round(x0 * 0.5))))
    sy0 = max(0, min(SH - 2, int(round(y0 * 0.5))))
    sx1 = max(sx0 + 2, min(SW, int(round(x1 * 0.5))))
    sy1 = max(sy0 + 2, min(SH, int(round(y1 * 0.5))))

    crop = img[sy0:sy1, sx0:sx1]
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    lap = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
    ycrcb = cv2.cvtColor(crop, cv2.COLOR_BGR2YCrCb)
    skin = (ycrcb[:, :, 1] >= 133) & (ycrcb[:, :, 1] <= 173) & (ycrcb[:, :, 2] >= 77) & (ycrcb[:, :, 2] <= 127)
    return {
        "luma": float(gray.mean()),
        "bright_pct": float((gray > 190).mean()),
        "busy": float(lap.mean()),
        "skin_pct": float(skin.mean()),
    }


def analyze_frame_bands(path, sec, with_motion=False):
    """Score all 5 vertical bands on a frame and estimate speaker presence per band."""
    img = grab_frame(path, sec)
    if img is None:
        return []
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    lap = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
    ycrcb = cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb)
    skin = (ycrcb[:, :, 1] >= 133) & (ycrcb[:, :, 1] <= 173) & (ycrcb[:, :, 2] >= 77) & (ycrcb[:, :, 2] <= 127)
    diff = None
    if with_motion:
        img2 = grab_frame(path, max(0.0, sec + 0.55))
        if img2 is not None:
            diff = np.abs(img.astype(np.float32) - img2.astype(np.float32)).mean(axis=2) > 14

    out = []
    for name, y0, y1 in BANDS:
        sy0, sy1 = y0 // 2, y1 // 2
        # Central title zone (x=240..840 px -> 120..420 at half-res)
        g_band = gray[sy0:sy1, 120:420]
        l_band = lap[sy0:sy1, 120:420]
        sk = float(skin[sy0:sy1, 135:405].mean())
        mot = float(diff[sy0:sy1, 135:405].mean()) if diff is not None else 0.0
        luma = float(g_band.mean())
        bright = float((g_band > 190).mean())
        busy = float(l_band.mean())
        person_risk = (mot > 0.14 and sk > 0.03) or (sk > 0.09)
        # Higher score = darker/cleaner/more stable for white+gold text
        score = 100.0 - (luma * 0.35 + bright * 90.0 + busy * 1.4 + (85.0 if person_risk else 0.0))
        out.append({
            "name": name,
            "y0": y0,
            "y1": y1,
            "cy": (y0 + y1) // 2,
            "luma": round(luma, 1),
            "bright_pct": round(bright * 100, 1),
            "busy": round(busy, 1),
            "motion_pct": round(mot * 100, 1),
            "skin_pct": round(sk * 100, 1),
            "person": person_risk,
            "score": round(score, 1),
            "needs_pill": bool(luma > 155 or bright > 0.32 or busy > 18),
        })
    return out


def best_y_for(path, sec, region="above_head", with_motion=True):
    """Recommend best center `y` (px) and whether a #FF3000 pill/dark text is needed for contrast."""
    bands = analyze_frame_bands(path, sec, with_motion=with_motion)
    if not bands:
        return 440, False
    if region == "above_head":
        # Prefer Upper (400-640) right above the speaker over Top (220-400) so text sits clear of ceiling lights & top UI
        cands = [b for b in bands if b["y1"] <= 680 and not b["person"]]
        if not cands:
            cands = [b for b in bands if b["y1"] <= 680]
        best = max(cands, key=lambda b: b["score"] + (14.0 if b["name"] == "Upper" else 0.0))
        return best["cy"], best["needs_pill"]
    if region == "lower":
        cands = [b for b in bands if 1000 <= b["cy"] <= 1450 and not b["person"]]
    elif region == "mid":
        cands = [b for b in bands if 640 <= b["cy"] <= 1150 and not b["person"]]
    else:
        cands = [b for b in bands if not b["person"]] or bands
    best = max(cands, key=lambda b: b["score"])
    return best["cy"], best["needs_pill"]


def main():
    if not os.path.exists("clips.json"):
        raise SystemExit("Run inside work/ folder containing clips.json.")
    clips = json.load(open("clips.json", encoding="utf-8"))
    broll_cat = os.path.join("broll", "catalog.json")
    brolls = json.load(open(broll_cat, encoding="utf-8")) if os.path.exists(broll_cat) else []

    tasks = [("A-ROLL", c["name"], c["path"], min(max(1.0, c["dur"] * 0.45), max(0.5, c["dur"] - 0.7)), True) for c in clips]
    for b in brolls[:12]:
        tasks.append(("B-ROLL", os.path.basename(b["path"]), b["path"], min(1.5, b["dur"] * 0.4), False))

    def _run(item):
        kind, name, path, sec, mot = item
        return kind, name, sec, analyze_frame_bands(path, sec, with_motion=mot)

    with ThreadPoolExecutor(4) as ex:
        results = list(ex.map(_run, tasks))

    for kind, name, sec, bands in results:
        if not bands:
            continue
        if kind == "B-ROLL":
            # Keep kinetic titles consistently in Upper (400-640) on B-roll
            clean = [b for b in bands if b["name"] == "Upper" and not b["person"]] or [b for b in bands if b["name"] == "Upper"] or bands
            best = max(clean, key=lambda b: b["score"])
        else:
            clean = [b for b in bands if b["name"] == "Upper" and not b["person"]] or [b for b in bands if not b["person"]] or bands
            best = max(clean, key=lambda b: b["score"])
        flag = " [PILL_RECOMMENDED]" if best["needs_pill"] else ""
        summary = " | ".join(
            f"{b['name']}({b['y0']}-{b['y1']}):L={b['luma']:.0f},B={b['bright_pct']:.0f}%"
            + (" [PERSON]" if b["person"] else "")
            for b in bands
        )
        print(f"[{kind}] {name} @{sec:.1f}s -> BEST={best['name']}(y={best['cy']}){flag}")
        print(f"   {summary}")


if __name__ == "__main__":
    main()
