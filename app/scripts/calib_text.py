"""Calibrate demo text size against a real CapCut export.

  python calib_text.py plan <out_dir>                       -> out_dir/plan.json (+ gray background clip)
  node capcut.mjs build <out_dir>/plan.json                 -> CapCut draft; open it in CapCut, export 1080x1920
  python calib_text.py measure <out_dir>/plan.json <capcut_export.mp4>

measure prints, per text sample, the bounding box of the text in the CapCut frame vs the demo renderer,
and writes side-by-side crops to <out_dir>/cmp_XX.png.
"""
import json
import os
import subprocess
import sys

from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "preprocess"))
from render_plan_demo import prepare_overlays, paste_rgba  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")
W, H, GRAY = 1080, 1920, 128
FONTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "shared", "fonts")
M, N, J = (os.path.abspath(os.path.join(FONTS, f)) for f in ("Montserrat-Bold.otf", "SVN-Nexa Rush Sans Black.ttf", "SVN-Justice League.otf"))
TXT = "Bồn cầu ĐẸP 2025"
RED, YEL = "#FF3000", "#FFF089"

# (label, text item fields) - the combinations the bltk skills actually use.
SAMPLES = [
    ("M44", {"font": M, "size": 44}),
    ("M88", {"font": M, "size": 88}),
    ("M150", {"font": M, "size": 150, "text": "ĐẸP 2025"}),
    ("N44", {"font": N, "size": 44}),
    ("N88", {"font": N, "size": 88}),
    ("J120", {"font": J, "size": 120, "text": "ĐẸP 2025"}),
    ("J150", {"font": J, "size": 150, "text": "ĐẸP 2025"}),
    ("M88-italic", {"font": M, "size": 88, "italic": True}),
    ("M88-italic-stroke", {"font": M, "size": 88, "italic": True, "color": RED, "stroke": {"color": "#FFFFFF", "width": 0.07}}),
    ("M60-italic-stroke04", {"font": M, "size": 60, "italic": True, "color": RED, "stroke": {"color": "#FFFFFF", "width": 0.04}}),
    ("J150-italic-stroke03", {"font": J, "size": 150, "italic": True, "text": "ĐẸP 2025", "stroke": {"color": "#FFFFFF", "width": 0.03}}),
    ("M60-italic-shadow", {"font": M, "size": 60, "italic": True, "shadow": 0.45}),
    ("M52-italic-pill", {"font": M, "size": 52, "italic": True, "bg": {"color": RED, "alpha": 1.0, "radius": 0.2}}),
    ("N44-sub-2lines", {"font": N, "size": 44, "shadow": False, "bg": {"color": "#000000", "alpha": 0.5, "radius": 0.2},
                        "runs": [{"text": "Điểm cộng đầu tiên:\nxả sạch với ", "color": "#FFFFFF"}, {"text": "2 cửa xả", "color": YEL}]}),
    ("M88-3lines", {"font": M, "size": 88, "text": "Bồn cầu\nĐẸP\nGiá 2025"}),
]


def make_plan(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    bg = os.path.abspath(os.path.join(out_dir, "gray.mp4"))
    total = len(SAMPLES)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x808080:s={W}x{H}:r=30:d={total + 1}",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", bg], check=True)
    items = []
    for i, (_, spec) in enumerate(SAMPLES):
        it = {"at": float(i), "dur": 1.0, "x": W / 2, "y": H / 2, "color": "#FFFFFF", "align": "center", "shadow": False}
        it.update(spec)
        if "runs" not in it:
            it.setdefault("text", TXT)
        items.append(it)
    plan = {"canvas": [W, H], "font": M, "tracks": [
        {"type": "video", "name": "bg", "items": [{"file": bg, "at": 0, "dur": float(total), "volume": 0}]},
        {"type": "text", "name": "calib", "items": items},
    ]}
    path = os.path.join(out_dir, "plan.json")
    json.dump(plan, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(path)


def bbox(im):
    """Bounding box of pixels that differ from the flat gray background."""
    # Per channel: pure red has almost the same luma as the gray background.
    boxes = [Image.eval(c, lambda v: 255 if abs(v - GRAY) > 28 else 0).getbbox() for c in im.convert("RGB").split()]
    boxes = [b for b in boxes if b]
    if not boxes:
        return None
    return (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))


def grab(mp4, t):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", mp4, "-frames:v", "1",
                          "-vf", f"scale={W}:{H}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return Image.frombytes("RGB", (W, H), raw)


def measure(plan_path, export_mp4):
    plan = json.load(open(plan_path, encoding="utf-8"))
    out_dir = os.path.dirname(os.path.abspath(plan_path))
    overlays = prepare_overlays(plan, W, H)
    assert len(overlays) == len(SAMPLES), "plan.json does not match SAMPLES"
    print(f"{'mẫu':22} {'CapCut wxh':>11} {'demo wxh':>11} {'w%':>7} {'h%':>7} {'dx':>5} {'dy':>5}")
    for i, ((label, _), ov) in enumerate(zip(SAMPLES, overlays)):
        cap = grab(export_mp4, i + 0.5)
        demo = Image.new("RGBA", (W, H), (GRAY, GRAY, GRAY, 255))
        paste_rgba(demo, ov["im"], int(round(ov["cx"] - ov["im"].width / 2)), int(round(ov["cy"] - ov["im"].height / 2)))
        demo = demo.convert("RGB")
        bc, bd = bbox(cap), bbox(demo)
        if not bc or not bd:
            print(f"{label:22} không thấy chữ (CapCut={bc}, demo={bd})")
            continue
        wc, hc, wd, hd = bc[2] - bc[0], bc[3] - bc[1], bd[2] - bd[0], bd[3] - bd[1]
        dx = (bd[0] + bd[2] - bc[0] - bc[2]) / 2
        dy = (bd[1] + bd[3] - bc[1] - bc[3]) / 2
        print(f"{label:22} {wc:5}x{hc:<5} {wd:5}x{hd:<5} {100 * wd / wc:6.1f}% {100 * hd / hc:6.1f}% {dx:5.0f} {dy:5.0f}")
        box = (min(bc[0], bd[0]) - 20, min(bc[1], bd[1]) - 20, max(bc[2], bd[2]) + 20, max(bc[3], bd[3]) + 20)
        a, b = cap.crop(box), demo.crop(box)
        sheet = Image.new("RGB", (a.width, a.height * 2 + 4), (255, 0, 255))
        sheet.paste(a, (0, 0))
        sheet.paste(b, (0, a.height + 4))
        sheet.save(os.path.join(out_dir, f"cmp_{i:02d}_{label}.png"))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "plan":
        make_plan(sys.argv[2])
    elif len(sys.argv) == 4 and sys.argv[1] == "measure":
        measure(sys.argv[2], sys.argv[3])
    else:
        sys.exit(__doc__)
