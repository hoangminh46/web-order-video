"""Contact sheets of the moments worth checking in a rendered video: just after each text entry and each cut.

    PYTHONUTF8=1 python qa_frames.py <capcut/plan.json> <video.mp4>

Writes demo_qa_N.jpg into the current folder and prints their paths.
"""
import json
import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw

sys.stdout.reconfigure(encoding="utf-8")


def qa_times(plan, total, gap=0.6, text_gap=0.25):
    """Seconds worth checking in the render: just after each text/image entry (TEXT) and each video cut (CUT)."""
    marks = []
    for tr in plan.get("tracks", []):
        kind = {"text": "TEXT", "image": "TEXT", "video": "CUT"}.get(tr.get("type"))
        for it in tr.get("items", []) if kind else []:
            # Text animates in, so look once it has settled; a cut is checked right after it lands.
            off = min(0.45, it["dur"] / 2) if kind == "TEXT" else min(0.15, it["dur"] / 2)
            marks.append((min(max(0.05, it["at"] + off), max(0.05, total - 0.05)), kind))
    out = []
    for t, kind in sorted(marks):
        if out:
            dt = t - out[-1][0]
            # Staggered pills/lines enter 0.25-0.6s apart; keep each step so the full group state is visible.
            min_gap = text_gap if (kind == "TEXT" and out[-1][1] == "TEXT") else gap
            if dt < min_gap:
                if kind == "TEXT" and out[-1][1] == "CUT":
                    out[-1] = (t, kind)  # text over a face is the main thing to catch, so it wins a near-tie
                continue
        out.append((t, kind))
    return out


def audit_plan(plan):
    """Automated visual & pacing checks on plan.json (safe zones, reading speed, black-frame gaps)."""
    cw, ch = plan.get("canvas", [1080, 1920])
    issues = []

    # 1. Check uncovered video gaps (black frames).
    vspans = []
    for tr in plan.get("tracks", []):
        if tr.get("type") == "video" and not tr.get("hidden"):
            for it in tr.get("items", []):
                vspans.append((float(it["at"]), float(it["at"]) + float(it["dur"])))
    if vspans:
        vspans.sort()
        cur_end = vspans[0][1]
        if vspans[0][0] > 0.05:
            issues.append({"kind": "video-gap", "at": 0.0, "detail": f"Khoảng đen đầu video: 0.00s → {vspans[0][0]:.2f}s"})
        for s, e in vspans[1:]:
            if s - cur_end > 0.04:
                issues.append({"kind": "video-gap", "at": round(cur_end, 2), "detail": f"Khoảng đen giữa clip: {cur_end:.2f}s → {s:.2f}s"})
            cur_end = max(cur_end, e)

    # 2. Check text safe zones (9:16 TikTok/Reels HUD) & reading speed.
    for tr in plan.get("tracks", []):
        if tr.get("type") != "text" or tr.get("hidden"):
            continue
        for it in tr.get("items", []):
            at = float(it.get("at", 0.0))
            dur = float(it.get("dur", 0.0))
            txt = it.get("text") or "".join(r.get("text", "") for r in it.get("runs", []))
            clean = " ".join(txt.split())
            x = float(it.get("x", cw / 2))
            y = float(it.get("y", ch / 2))
            if y < ch * 0.08 or y > ch * 0.86 or x < cw * 0.08 or x > cw * 0.90:
                issues.append({"kind": "safe-zone", "at": round(at, 2), "detail": f'Chữ "{clean[:24]}" gần mép HUD ({int(x)},{int(y)})'})
            if clean and dur > 0:
                if dur < 0.45:
                    issues.append({"kind": "too-short", "at": round(at, 2), "detail": f'Chữ "{clean[:24]}" chỉ hiện {dur:.2f}s (<0.45s)'})
                elif len(clean) >= 10 and (len(clean) / dur) > 26:
                    issues.append({"kind": "fast-read", "at": round(at, 2), "detail": f'Chữ "{clean[:24]}" đọc nhanh ({len(clean)/dur:.0f} ký tự/s)'})

    return issues


def qa_sheets(mp4, times, per=8, cols=4, fw=360, fh=640, safe_guides=True):
    """Contact sheets of the rendered demo (4x2 frames) saved as demo_qa_N.jpg in the cwd."""
    for old in os.listdir("."):
        if old.startswith("demo_qa_") and old.endswith(".jpg"):
            os.remove(old)
    paths = []
    with tempfile.TemporaryDirectory() as sdir:
        for n in range(0, len(times), per):
            part = times[n:n + per]
            sheet = Image.new("RGB", (cols * fw, ((len(part) + cols - 1) // cols) * fh))
            draw = ImageDraw.Draw(sheet)
            for k, (ts, kind) in enumerate(part):
                tmp_jpg = os.path.join(sdir, f"{n + k}.jpg")
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{ts:.2f}", "-i", mp4, "-frames:v", "1", "-vf",
                                f"scale={fw}:{fh}:force_original_aspect_ratio=decrease,pad={fw}:{fh}:(ow-iw)/2:(oh-ih)/2", tmp_jpg], check=True)
                x, y = (k % cols) * fw, (k // cols) * fh
                sheet.paste(Image.open(tmp_jpg), (x, y))
                if safe_guides:
                    draw.rectangle((x + int(fw * 0.08), y + int(fh * 0.08), x + int(fw * 0.90), y + int(fh * 0.86)), outline=(0, 220, 255), width=1)
                draw.rectangle((x, y, x + 108, y + 20), fill="black")
                draw.text((x + 4, y + 4), f"{ts:.2f}s {kind}", fill="yellow")
            paths.append(f"demo_qa_{n // per}.jpg")
            sheet.save(paths[-1], quality=90)
    return paths


def main():
    report(json.load(open(sys.argv[1], encoding="utf-8")), sys.argv[2])


def report(plan, mp4):
    """Write demo_qa_N.jpg for the rendered mp4 into the cwd and print their paths and the automatic QA warnings."""
    issues = audit_plan(plan)
    total = max((it["at"] + it["dur"] for tr in plan.get("tracks", []) for it in tr.get("items", [])), default=1.0)
    times = qa_times(plan, total)
    sheets = qa_sheets(mp4, times)
    print(f"Ảnh kiểm tra thành phẩm ({len(times)} khung, TEXT = lúc chữ vào, CUT = nhịp cắt): "
          + ", ".join(os.path.abspath(s) for s in sheets))
    if issues:
        print(f"Cảnh báo QA tự động ({len(issues)}):")
        for iss in issues:
            print(f"  - [{iss['kind']}] {iss['at']:.2f}s: {iss['detail']}")


if __name__ == "__main__":
    main()
