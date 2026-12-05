"""Analyze real video frames (1080x1920) to locate clean negative space, bright/red/cluttered areas, and speaker position.

Can be run standalone inside an order's `work/` folder:
    python scan_zones.py

Or imported by `bltk2lib.py` for automated contrast, person-overlap, and smart `best_y()` placement.

Speaker detection uses OpenCV face detection (head + body region below the face). Skin colour alone is only a
fallback together with motion, because wood, cotto/terracotta tiles and beige marble sit inside the skin range
and would otherwise be flagged as a person on every showroom shot.
"""
import json
import os
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

sys.stdout.reconfigure(encoding="utf-8")
try:  # silence OpenCV's internal "[ WARN:0@...]" backend notices so they are not mistaken for plan warnings
    cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
except AttributeError:
    pass
SW, SH = 540, 960  # half-res 1080x1920 for fast analysis
_FRAME_CACHE = {}
_MASK_CACHE = {}

# Full-res px bands. "Upper" is the main kinetic title zone (y 460-680) used by pair()/compare_hook().
BANDS = [
    ("Top",    220, 460),
    ("Upper",  460, 680),
    ("Center", 680, 1080),
    ("Lower",  1080, 1360),
    ("Bottom", 1360, 1580),
]
TITLE_X0, TITLE_X1 = 240, 840  # central title column (full-res px)

def _resolve_yunet_model():
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(here, "..", "assets", "models", "face_detection_yunet_2023mar.onnx"),
        os.path.join(os.environ.get("SHARED_ASSETS_DIR", ""), "models", "face_detection_yunet_2023mar.onnx")
        if os.environ.get("SHARED_ASSETS_DIR") else "",
        os.path.join(here, "..", "..", "..", "assets", "shared", "models", "face_detection_yunet_2023mar.onnx"),
    ]
    for cand in candidates:
        if cand and os.path.exists(cand):
            return os.path.abspath(cand)
    return os.path.abspath(candidates[0])


_YUNET_MODEL = _resolve_yunet_model()


def _load_face_detectors():
    """YuNet (OpenCV >= 4.8, incl. 5.x) when the bundled model exists, else Haar cascades (OpenCV 4.x), else none."""
    if hasattr(cv2, "FaceDetectorYN_create") and os.path.exists(_YUNET_MODEL):
        try:
            return "yunet", cv2.FaceDetectorYN_create(_YUNET_MODEL, "", (SW, SH), 0.6, 0.3, 50)
        except cv2.error:
            pass
    if hasattr(cv2, "CascadeClassifier") and hasattr(cv2, "data"):
        names = ("haarcascade_frontalface_default.xml", "haarcascade_profileface.xml")
        cascades = [c for c in (cv2.CascadeClassifier(os.path.join(cv2.data.haarcascades, n)) for n in names) if not c.empty()]
        if cascades:
            return "haar", cascades
    print("[scan_zones] no face detector available — speaker detection falls back to motion + skin.", file=sys.stderr)
    return None, None


_DET_KIND, _DET = _load_face_detectors()
_DET_LOCK = threading.Lock()


def _detect_faces(img):
    """Return [(x, y, w, h)] face boxes on a half-res BGR frame."""
    if _DET_KIND == "yunet":
        with _DET_LOCK:
            _, res = _DET.detect(np.ascontiguousarray(img))
        return [] if res is None else [tuple(int(v) for v in r[:4]) for r in res]
    if _DET_KIND == "haar":
        gray = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
        faces = []
        for casc in _DET:
            for flip in (False, True):
                g = cv2.flip(gray, 1) if flip else gray
                for (x, y, w, h) in casc.detectMultiScale(g, scaleFactor=1.1, minNeighbors=6, minSize=(18, 18)):
                    faces.append((int(SW - x - w) if flip else int(x), int(y), int(w), int(h)))
        return faces
    return []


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


def _skin_mask(img):
    ycrcb = cv2.cvtColor(img, cv2.COLOR_BGR2YCrCb)
    return (ycrcb[:, :, 1] >= 133) & (ycrcb[:, :, 1] <= 173) & (ycrcb[:, :, 2] >= 77) & (ycrcb[:, :, 2] <= 127)


def _red_mask(img):
    """Saturated red/orange/brick pixels: where #FF3000 / #B83A1B text loses contrast."""
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    h, s, v = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    return ((h <= 14) | (h >= 168)) & (s >= 90) & (v >= 60)


def person_mask(img):
    """Boolean half-res mask of the speaker (head + torso below each detected face), or None if no face found."""
    key = id(img)
    if key in _MASK_CACHE:
        return _MASK_CACHE[key]
    faces = [f for f in _detect_faces(img) if f[2] >= 12 and f[3] >= 12]
    if not faces:
        _MASK_CACHE[key] = None
        return None
    mask = np.zeros((SH, SW), bool)
    for x, y, w, h in faces:
        # head (with hair) + shoulders/torso widening below the face down to the frame bottom
        mask[max(0, y - int(0.45 * h)):min(SH, y + h), max(0, x - int(0.25 * w)):min(SW, x + w + int(0.25 * w))] = True
        mask[min(SH, y + h):, max(0, x - int(1.1 * w)):min(SW, x + w + int(1.1 * w))] = True
    _MASK_CACHE[key] = mask
    return mask


def analyze_crop(path, sec, x0, y0, x1, y1):
    """Measure background luma, bright/red ratio, edge busyness, skin ratio and speaker coverage inside a 1080x1920 box.

    `person_pct` is the share of the box covered by a detected speaker (None when no face detector is available).
    """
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
    pm = person_mask(img)
    return {
        "luma": float(gray.mean()),
        "bright_pct": float((gray > 190).mean()),
        "busy": float(lap.mean()),
        "skin_pct": float(_skin_mask(crop).mean()),
        "red_pct": float(_red_mask(crop).mean()),
        # None only when no face detector is installed (callers then fall back to skin); no face found -> 0.0
        "person_pct": float(pm[sy0:sy1, sx0:sx1].mean()) if pm is not None else (0.0 if _DET_KIND else None),
    }


def analyze_frame_bands(path, sec, with_motion=False):
    """Score all 5 vertical bands on a frame and estimate speaker presence per band."""
    img = grab_frame(path, sec)
    if img is None:
        return []
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    lap = np.abs(cv2.Laplacian(gray, cv2.CV_32F))
    skin = _skin_mask(img)
    pm = person_mask(img)
    diff = None
    if with_motion and pm is None:
        img2 = grab_frame(path, max(0.0, sec + 0.55))
        if img2 is not None:
            diff = np.abs(img.astype(np.float32) - img2.astype(np.float32)).mean(axis=2) > 14

    cx0, cx1 = TITLE_X0 // 2, TITLE_X1 // 2
    out = []
    for name, y0, y1 in BANDS:
        sy0, sy1 = y0 // 2, y1 // 2
        g_band = gray[sy0:sy1, cx0:cx1]
        l_band = lap[sy0:sy1, cx0:cx1]
        sk = float(skin[sy0:sy1, cx0:cx1].mean())
        mot = float(diff[sy0:sy1, cx0:cx1].mean()) if diff is not None else 0.0
        if pm is not None:
            pers = float(pm[sy0:sy1, cx0:cx1].mean())
            person_risk = pers > 0.12
        else:
            pers = 0.0
            # No face found: only a moving skin-coloured area counts (static wood/tiles never do).
            person_risk = mot > 0.14 and sk > 0.05
        luma = float(g_band.mean())
        bright = float((g_band > 190).mean())
        busy = float(l_band.mean())
        # Higher score = darker/cleaner/more stable for white + red text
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
            "person_pct": round(pers * 100, 1),
            "person": person_risk,
            "score": round(score, 1),
            "needs_pill": bool(luma > 155 or bright > 0.32 or busy > 18),
        })
    return out


def best_y_for(path, sec, region="above_head", with_motion=True):
    """Recommend best center `y` (px) and whether a #FF3000 pill is needed for contrast."""
    bands = analyze_frame_bands(path, sec, with_motion=with_motion)
    if not bands:
        return 570, False
    if region == "above_head":
        # Prefer Upper (460-680) right above the speaker over Top (220-460) so text sits clear of ceiling lights & top UI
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
        cands = [b for b in bands if not b["person"]]
    best = max(cands or bands, key=lambda b: b["score"])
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
            # Keep kinetic titles consistently in Upper (460-680) on B-roll
            clean = [b for b in bands if b["name"] == "Upper" and not b["person"]] or [b for b in bands if b["name"] == "Upper"] or bands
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
