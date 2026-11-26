"""Create a new CapCut project holding only the raw clips on one video track, for when the user gives a source folder and no
project. Copies the skeleton files of the reference project without its media or edit. CapCut must be closed.

    PYTHONUTF8=1 python new_project.py --name "V10.06" "E:/.../IMG_0139.mov" "E:/.../IMG_0142.mov" ...
"""
import argparse
import copy
import json
import os
import shutil
import subprocess
import sys
import time
import uuid

from ccdraft import DRAFTS, TPL, capcut_closed, nid, us

sys.stdout.reconfigure(encoding="utf-8")
SKELETON = "V10.07copy"
SKIP = {"Resources", "matting", "subdraft", "loudness", "video", "smart_crop", "adjust_mask", "qr_upload", "Timelines", ".locked"}
ap = argparse.ArgumentParser()
ap.add_argument("--name", required=True)
ap.add_argument("clips", nargs="+")
args = ap.parse_args()
capcut_closed()

root_path = os.path.join(DRAFTS, "root_meta_info.json")
meta = json.load(open(root_path, encoding="utf-8"))
if any(e["draft_name"] == args.name for e in meta["all_draft_store"]):
    raise SystemExit(f'A project named "{args.name}" already exists.')
where = os.path.join(DRAFTS, args.name).replace("\\", "/")   # what CapCut's index stores
# Projects can be a junction to another drive, and a new folder made through it vanishes while the call reports success
target = os.path.join(os.path.realpath(DRAFTS), args.name).replace("\\", "/")
if os.path.exists(target):
    raise SystemExit(f"Folder exists: {target}")
src_dir = next(e["draft_fold_path"] for e in meta["all_draft_store"] if e["draft_name"] == SKELETON)


def info(path):
    j = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                   "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", path],
                                  capture_output=True).stdout)
    s = j["streams"][0]
    rot = next((sd["rotation"] for sd in s.get("side_data_list", []) if "rotation" in sd), 0)
    w, h = (s["height"], s["width"]) if abs(rot) == 90 else (s["width"], s["height"])
    return w, h, float(j["format"]["duration"])


# --- the raw draft, cloned from the reference's own top level
d = json.load(open(os.path.join(src_dir, "draft_content.json"), encoding="utf-8"))
old_tl = d["id"]
new_tl = nid()
now = int(time.time() * 1_000_000)
for v in d["materials"].values():
    if isinstance(v, list):
        v.clear()
seg_list, t = [], 0
for p in args.clips:
    p = p.replace("\\", "/")
    w, h, dur = info(p)
    m = copy.deepcopy(TPL["video_mat"])
    m.update({"id": nid(), "path": p, "duration": us(dur), "width": w, "height": h, "material_name": os.path.basename(p),
              "local_id": "", "local_material_id": "", "extra_type_option": 0})
    d["materials"]["videos"].append(m)
    g = copy.deepcopy(TPL["video_seg"])
    g.update({"id": nid(), "material_id": m["id"], "speed": 1.0, "volume": 1.0, "last_nonzero_volume": 1.0, "render_index": 0, "visible": True,
              "common_keyframes": [], "extra_material_refs": [], "raw_segment_id": "", "group_id": "", "track_render_index": 0})
    g["target_timerange"] = {"start": t, "duration": us(dur)}
    g["source_timerange"] = {"start": 0, "duration": us(dur)}
    g["uniform_scale"] = {"on": True, "value": 1.0}
    g["clip"].update({"scale": {"x": 1.0, "y": 1.0}, "transform": {"x": 0.0, "y": 0.0}, "rotation": 0.0, "alpha": 1.0})
    seg_list.append(g)
    t += us(dur)
d["tracks"] = [{"attribute": 0, "flag": 0, "id": nid(), "is_default_name": True, "name": "", "segments": seg_list, "type": "video"}]
d.update({"id": new_tl, "duration": t, "create_time": now, "update_time": now, "name": "", "fps": 60.0})
text = json.dumps(d, ensure_ascii=False)

# --- the folder
os.makedirs(target)
for f in os.listdir(src_dir):
    if f in SKIP:
        continue
    p = os.path.join(src_dir, f)
    if os.path.isdir(p):
        os.makedirs(os.path.join(target, f), exist_ok=True)
    else:
        shutil.copy2(p, target)
for f in ("draft_content.json", "draft_content.json.bak", "template-2.tmp"):
    open(os.path.join(target, f), "w", encoding="utf-8").write(text)
tl_dir = os.path.join(target, "Timelines", new_tl)
os.makedirs(os.path.join(tl_dir, "attachment"))
os.makedirs(os.path.join(tl_dir, "common_attachment"))
old = os.path.join(src_dir, "Timelines", old_tl)
for f in ("attachment_editing.json", "attachment_pc_common.json", "draft.extra"):
    if os.path.exists(os.path.join(old, f)):
        shutil.copy2(os.path.join(old, f), tl_dir)
for f in ("draft_content.json", "draft_content.json.bak", "template-2.tmp", "template.tmp"):
    open(os.path.join(tl_dir, f), "w", encoding="utf-8").write(text)
tl = {"create_time": now, "id": new_tl, "is_marked_delete": False, "name": "Dòng thời gian 01", "update_time": now}
proj = {"config": {"color_space": -1, "render_index_track_mode_on": False, "use_float_render": False}, "create_time": now,
        "id": str(uuid.uuid4()).upper(), "main_timeline_id": new_tl, "timelines": [tl], "update_time": now, "version": 0}
for f in ("project.json", "project.json.bak"):
    json.dump(proj, open(os.path.join(target, "Timelines", f), "w", encoding="utf-8"), ensure_ascii=False)
json.dump({"dockItems": [{"dockIndex": 0, "ratio": 1, "timelineIds": [new_tl], "timelineNames": ["Dòng thời gian 01"]}], "layoutOrientation": 1},
          open(os.path.join(target, "timeline_layout.json"), "w", encoding="utf-8"), ensure_ascii=False)
json.dump({}, open(os.path.join(target, "key_value.json"), "w", encoding="utf-8"))
json.dump({"draft_materials": [], "draft_virtual_store": [{"type": 0, "value": [{"creation_time": 0, "display_name": "", "filter_type": 0, "id": "", "import_time": 0,
           "import_time_us": 0, "sort_sub_type": 0, "sort_type": 0, "subdraft_filter_type": 0}]}, {"type": 1, "value": []}, {"type": 2, "value": []}]},
          open(os.path.join(target, "draft_virtual_store.json"), "w", encoding="utf-8"), ensure_ascii=False)
subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1", "-i", args.clips[0], "-frames:v", "1", "-vf", "scale=-2:640", os.path.join(target, "draft_cover.jpg")])
shutil.copy2(os.path.join(target, "draft_cover.jpg"), tl_dir)

# --- its own identity in the project's meta and CapCut's index
draft_id = nid()
dm_path = os.path.join(target, "draft_meta_info.json")
dm = json.load(open(dm_path, encoding="utf-8"))
for group in dm.get("draft_materials", []):
    group["value"] = []
dm.update({"draft_fold_path": where, "draft_id": draft_id, "draft_name": args.name, "draft_root_path": DRAFTS.replace("\\", "/"), "tm_duration": t,
           "tm_draft_create": now, "tm_draft_modified": now, "draft_timeline_materials_size_": 0})
json.dump(dm, open(dm_path, "w", encoding="utf-8"), ensure_ascii=False)
shutil.copy2(root_path, root_path + f".before_{args.name}_{time.strftime('%Y%m%d_%H%M%S')}")
e = copy.deepcopy(next(x for x in meta["all_draft_store"] if x["draft_name"] == SKELETON))
e.update({"draft_cover": where + "\\draft_cover.jpg", "draft_fold_path": where, "draft_id": draft_id, "draft_json_file": where + "\\draft_content.json",
          "draft_name": args.name, "draft_timeline_materials_size": 0, "tm_draft_create": now, "tm_draft_modified": now, "tm_duration": t})
meta["all_draft_store"].insert(0, e)
json.dump(meta, open(root_path, "w", encoding="utf-8"), ensure_ascii=False)
if not os.path.exists(os.path.join(target, "draft_content.json")):
    raise SystemExit("The project folder did not stick.")
print(f'Created "{args.name}" at {target}: {len(seg_list)} clips, {t / 1e6:.1f}s')
