"""Start a work folder from a CapCut project that still holds just the raw clips: clips.json, audio.wav (the clips end to
end, the time base of the whole edit), contact sheets every 2 s and an editable plan.py. Run from the work folder.

    PYTHONUTF8=1 python prepare.py --project "NAME"
"""
import argparse
import json
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

from ccdraft import project_dir

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--project", required=True)
args = ap.parse_args()
base = json.load(open(os.path.join(project_dir(args.project), "draft_content.json"), encoding="utf-8"))
if len(base["tracks"]) != 1 or base["tracks"][0]["type"] != "video":
    raise SystemExit("This project is already edited: it holds more than one raw video track. Restore a backup or start a new project.")
mats = {m["id"]: m for m in base["materials"]["videos"]}
clips, t = [], 0.0
for s in sorted(base["tracks"][0]["segments"], key=lambda g: g["target_timerange"]["start"]):
    m = mats[s["material_id"]]
    if abs(s.get("speed", 1.0) - 1.0) > 1e-3:
        raise SystemExit(f"{m['material_name']} has a speed change: reset it to 1.0, the edit adds its own speed.")
    src, d = s["source_timerange"]["start"] / 1e6, s["source_timerange"]["duration"] / 1e6
    clips.append({"name": m["material_name"], "path": m["path"], "offset": round(t, 6), "src": src, "dur": d})
    t += d
json.dump(clips, open("clips.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
with open("list.txt", "w", encoding="utf-8") as f:
    for c in clips:
        quoted = c["path"].replace("'", "'\\''")
        f.write(f"file '{quoted}'\ninpoint {c['src']:.6f}\noutpoint {c['src'] + c['dur']:.6f}\n")
conc = ["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "list.txt"]
subprocess.run(conc + ["-map", "0:a:0", "-ac", "1", "-ar", "16000", "audio.wav"], check=True)
os.makedirs("frames", exist_ok=True)
subprocess.run(conc + ["-an", "-vf", "fps=1/2,scale=200:-2", "frames/%04d.jpg"], check=True)
fs = sorted(os.listdir("frames"))
font = ImageFont.truetype("arial.ttf", 18)
PER, COLS = 60, 12
for n in range(0, len(fs), PER):
    part = fs[n:n + PER]
    w, h = Image.open("frames/" + part[0]).size
    sheet = Image.new("RGB", (COLS * w, ((len(part) + COLS - 1) // COLS) * h))
    for i, f in enumerate(part):
        im = Image.open("frames/" + f)
        dr = ImageDraw.Draw(im)
        dr.rectangle((0, 0, 60, 22), fill="black")
        dr.text((3, 1), f"{(n + i) * 2}s", fill="yellow", font=font)
        sheet.paste(im, ((i % COLS) * w, (i // COLS) * h))
    sheet.save(f"sheet_{n // PER}.jpg", quality=80)
if not os.path.exists("plan.py"):
    src = open(os.path.join(HERE, "plan_template.py"), encoding="utf-8").read().replace("__SCRIPTS__", HERE.replace("\\", "/"))
    open("plan.py", "w", encoding="utf-8").write(src)
print(f"{len(clips)} clips, {t:.1f}s, {len(fs) // PER + 1} sheets. Next: transcribe.py audio.wav")
