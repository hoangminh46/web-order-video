"""Contact sheets of the moments worth checking in a rendered video: just after each text entry and each cut.

    PYTHONUTF8=1 python qa_frames.py <capcut/plan.json> <video.mp4>

Writes demo_qa_N.jpg into the current folder and prints their paths.
"""
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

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
    """Delegate to the system's shared plan.json auditor (skillkit/audit.py) without decoding frames again."""
    kit_dir = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skillkit"))
    if kit_dir not in sys.path:
        sys.path.insert(0, kit_dir)
    from audit import audit_plan as shared_audit
    return [
        {"kind": iss["kind"], "at": iss["at"], "detail": iss["detail"]}
        for iss in shared_audit(plan, check_frames=False, skip_cover=True)
    ]


def qa_sheets(mp4, times, per=8, cols=4, fw=360, fh=640, safe_guides=True):
    """Contact sheets of the rendered demo (4x2 frames) saved as demo_qa_N.jpg in the cwd."""
    kit_dir = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skillkit"))
    if kit_dir not in sys.path:
        sys.path.insert(0, kit_dir)
    from plancore import SAFE_BOT, SAFE_RIGHT_X, SAFE_RIGHT_Y, SAFE_TOP
    sy0, sy1 = int(round(fh * SAFE_TOP / 1920)), int(round(fh * SAFE_BOT / 1920))
    srx, sry = int(round(fw * SAFE_RIGHT_X / 1080)), int(round(fh * SAFE_RIGHT_Y / 1920))
    for old in os.listdir("."):
        if old.startswith("demo_qa_") and old.endswith(".jpg"):
            os.remove(old)
    paths = []
    with tempfile.TemporaryDirectory() as sdir:
        vf = f"scale={fw}:{fh}:force_original_aspect_ratio=decrease,pad={fw}:{fh}:(ow-iw)/2:(oh-ih)/2"

        def _grab(idx_ts):
            idx, (ts, _kind) = idx_ts
            tmp_jpg = os.path.join(sdir, f"{idx}.jpg")
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{ts:.2f}", "-i", mp4, "-frames:v", "1", "-vf",
                            vf, tmp_jpg], check=True)
            return tmp_jpg

        workers = min(8, max(2, os.cpu_count() or 4))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            frame_paths = list(pool.map(_grab, enumerate(times)))

        for n in range(0, len(times), per):
            part = times[n:n + per]
            sheet = Image.new("RGB", (cols * fw, ((len(part) + cols - 1) // cols) * fh))
            draw = ImageDraw.Draw(sheet)
            for k, (ts, kind) in enumerate(part):
                x, y = (k % cols) * fw, (k // cols) * fh
                with Image.open(frame_paths[n + k]) as im:
                    sheet.paste(im, (x, y))
                if safe_guides:
                    draw.line([(x, y + sy0), (x + fw - 1, y + sy0)], fill=(0, 255, 160), width=1)
                    draw.line([(x, y + sy1), (x + fw - 1, y + sy1)], fill=(0, 255, 160), width=1)
                    draw.rectangle((x + srx, y + sry, x + fw - 1, y + sy1), outline=(255, 220, 0), width=1)
                draw.rectangle((x, y, x + 108, y + 20), fill="black")
                draw.text((x + 4, y + 4), f"{ts:.2f}s {kind}", fill="yellow")
            paths.append(f"demo_qa_{n // per}.jpg")
            sheet.save(paths[-1], quality=90)
    return paths


def make_qa_video(mp4, out_name="demo_qa.mp4"):
    """Compact 480p 15fps copy (with full audio mix) so multimodal QA stays fast and under a few MB."""
    tmp = out_name + ".tmp.mp4"
    res = subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-i", mp4,
        "-vf", "fps=15,scale='if(gte(ih,iw),min(480,iw),min(854,iw))':'if(gte(ih,iw),min(854,ih),min(480,ih))':force_original_aspect_ratio=decrease:force_divisible_by=2",
        "-c:v", "libx264", "-preset", "superfast", "-crf", "30", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-movflags", "+faststart",
        tmp,
    ], capture_output=True, text=True)
    if res.returncode == 0 and os.path.exists(tmp) and os.path.getsize(tmp) > 1024:
        os.replace(tmp, out_name)
        return os.path.abspath(out_name)
    if os.path.exists(tmp):
        os.remove(tmp)
    return None


def main():
    report(json.load(open(sys.argv[1], encoding="utf-8")), sys.argv[2])


def report(plan, mp4):
    """Write demo_qa_N.jpg and lightweight demo_qa.mp4 into the cwd and print paths and automatic QA warnings."""
    issues = audit_plan(plan)
    total = max((it["at"] + it["dur"] for tr in plan.get("tracks", []) for it in tr.get("items", [])), default=1.0)
    times = qa_times(plan, total)
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_vid = pool.submit(make_qa_video, mp4)
        sheets = qa_sheets(mp4, times)
        qa_vid = f_vid.result()
    print(f"Ảnh kiểm tra thành phẩm ({len(times)} khung, TEXT = lúc chữ vào, CUT = nhịp cắt): "
          + ", ".join(os.path.abspath(s) for s in sheets))
    if qa_vid:
        mb = os.path.getsize(qa_vid) / (1024 * 1024)
        print(f"Video kiểm tra nhẹ (dùng để xem/nghe QA thay cho demo.mp4): {qa_vid} ({mb:.1f} MB)")
    if issues:
        print(f"Cảnh báo QA tự động ({len(issues)}):")
        for iss in issues:
            print(f"  - [{iss['kind']}] {iss['at']:.2f}s: {iss['detail']}")


if __name__ == "__main__":
    main()
