"""Rebuild assets/tpl.json and assets/el from the user's reference project, so the skill clones CapCut's own structures
instead of guessing them. Run only when the reference project changes.

    PYTHONUTF8=1 python extract_tpl.py --project "V10.07copy"
"""
import argparse
import copy
import json
import os
import re
import shutil
import sys

from ccdraft import project_dir

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "..", "assets")
ap = argparse.ArgumentParser()
ap.add_argument("--project", default="V10.07copy")
args = ap.parse_args()
target = project_dir(args.project)
d = json.load(open(os.path.join(target, "draft_content.json"), encoding="utf-8"))


def index(D):
    return {x["id"]: (k, x) for k, v in D["materials"].items() if isinstance(v, list) for x in v if isinstance(x, dict) and "id" in x}


def walk(D):
    """Every (draft, track, segment), nested compound clips included."""
    for t in D["tracks"]:
        for s in t["segments"]:
            yield D, t, s
    for m in D["materials"].get("drafts", []):
        if m.get("draft"):
            yield from walk(m["draft"])


top = index(d)
named = {}
for D, t, s in walk(d):
    i = index(D)
    k, m = i.get(s["material_id"], ("", {}))
    if k == "videos":
        named.setdefault(m["material_name"], (i, s, m))
    if k == "texts":
        named.setdefault("text:" + json.loads(m["content"])["text"], (i, s, m))


def extras(i, s, kinds):
    return [(i[r][0], copy.deepcopy(i[r][1])) for r in s["extra_material_refs"] if r in i and i[r][0] in kinds]


BASIC = ("canvases", "speeds", "placeholder_infos", "sound_channel_mappings", "material_colors", "vocal_separations")
tpl = {"anim": {}, "sfx": {}}
i, s, m = named["IMG_0109.MOV"]
tpl["video_seg"], tpl["video_mat"] = copy.deepcopy(s), copy.deepcopy(m)
tpl["video_extras"] = extras(i, s, BASIC)
tpl["grade"] = {e["type"]: e for k, e in extras(i, s, ("effects",)) if e["type"] in ("contrast", "saturation")}
tpl["beauty"] = [e for k, e in extras(i, s, ("effects",)) if e["type"] not in ("contrast", "saturation")]
for a in ("video_seg", "video_mat"):
    tpl[a].pop("common_keyframes", None)
i, s, m = named["1@2000x.png"]
tpl["photo_seg"], tpl["photo_mat"] = copy.deepcopy(s), copy.deepcopy(m)
tpl["photo_extras"] = extras(i, s, BASIC)
i, s, m = named["text:thế nhưng mà tại sao "]
tpl["text_seg"], tpl["text_mat"] = copy.deepcopy(s), copy.deepcopy(m)
tpl["text_extras"] = extras(i, s, ("sound_channel_mappings", "placeholder_infos", "speeds", "vocal_separations", "material_colors"))
for D, t, s in walk(d):
    i = index(D)
    for r in s.get("extra_material_refs", []):
        k, x = i.get(r, ("", {}))
        if k == "material_animations":
            for a in x["animations"]:
                tpl["anim"].setdefault(a["name"], x)
tpl["trans"] = {x["name"]: x for x in d["materials"]["transitions"]}
i, s, m = named["horizontal-red-line-png-701751694604730eliiovssol.png"]
tpl["strike_extras"] = extras(i, s, ("common_mask",))
tpl["strike_kf"] = copy.deepcopy(s["common_keyframes"])
tpl["strike_scale"] = s["clip"]["scale"]["x"]
os.makedirs(os.path.join(ASSETS, "sfx"), exist_ok=True)
for t in d["tracks"]:
    if t["type"] != "audio":
        continue
    for s in t["segments"]:
        m = top[s["material_id"]][1]
        if m["name"].startswith("Giọng hát"):
            tpl.setdefault("voice_seg", copy.deepcopy(s))
            continue
        if m["type"] == "music" and "Driving" in m["name"]:
            tpl["music"] = {"seg": copy.deepcopy(s), "mat": copy.deepcopy(m), "extras": extras(top, s, ("sound_channel_mappings", "speeds", "beats", "loudnesses", "vocal_separations", "placeholder_infos"))}
            continue
        path = m["path"]
        if "combination" in path:         # lives inside this one project's folder, so keep a copy with the skill
            dst = os.path.join(ASSETS, "sfx", "zoom.aac")
            shutil.copy(re.sub(r"##_draftpath_placeholder_[^#]*_##", lambda _: target, path), dst)
            path = "ASSET:sfx/zoom.aac"
        tpl["sfx"].setdefault(m["name"].split("##")[0], {"path": path, "dur": s["source_timerange"]["duration"] / 1e6, "kind": m["type"]})
        tpl.setdefault("sfx_proto", {"seg": copy.deepcopy(s), "mat": copy.deepcopy(m), "extras": extras(top, s, ("sound_channel_mappings", "speeds", "beats", "loudnesses", "vocal_separations", "placeholder_infos"))})
for name in ("1@2000x.png", "horizontal-red-line-png-701751694604730eliiovssol.png", "Money_Bag_Emoji_large.webp",
             "pngtree-d-magnifying-glass-icon-with-glossy-lens-modern-search-and-find-png-image_17428690.webp"):
    p = named[name][2]["path"]
    short = {"1@": "logo.png", "ho": "red_line.png", "Mo": "money_bag.webp", "pn": "magnifier.webp"}[name[:2]]
    shutil.copy(p, os.path.join(ASSETS, "el", short))
def neutral_voice(x):
    """The reference's own voice separation must not travel: removed_sounds ["human"] silences the speaker of every new video."""
    if isinstance(x, dict):
        if x.get("type") == "vocal_separation":
            x.update(choice=0, enter_from="", final_algorithm="", production_path="", removed_sounds=[], time_range=None)
        for v in x.values():
            neutral_voice(v)
    elif isinstance(x, list):
        for v in x:
            neutral_voice(v)


neutral_voice(tpl)
json.dump(tpl, open(os.path.join(ASSETS, "tpl.json"), "w", encoding="utf-8"), ensure_ascii=False)
print("anim:", sorted(tpl["anim"]))
print("sfx:", json.dumps({k: (round(v["dur"], 2), v["path"][-30:]) for k, v in tpl["sfx"].items()}, ensure_ascii=False, indent=0))
print("beauty:", [(e.get("name"), e["type"], round(e.get("value", 0), 2)) for e in tpl["beauty"]])
