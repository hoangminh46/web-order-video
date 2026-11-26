"""Adds text animations and transitions the user has already used to assets/tpl.json, so a plan can vary its motion.
Reads every readable draft, including compound clips, and writes nothing to them. Keeps entries already in tpl.json.
Takes only effects whose file is in CapCut's cache on this machine. Run again after using new effects in CapCut."""
import glob
import json
import os
import shutil
import sys

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
TPL = os.path.join(HERE, "..", "assets", "tpl.json")
def _default_drafts():
    if sys.platform == "darwin":
        mac = os.path.expanduser("~/Movies/CapCut/User Data/Projects/com.lveditor.draft")
        if os.path.exists(mac):
            return mac
        mas = os.path.expanduser("~/Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data/Projects/com.lveditor.draft")
        if os.path.exists(mas):
            return mas
        return mac
    return os.path.expandvars(r"%LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft")

DRAFTS = os.environ.get("CAPCUT_DRAFTS") or _default_drafts()
# Chói lòa stays out: it is the Ann Healing Spa signature, and these styles should stay apart.
SKIP = {"Chói lòa 1", "Chói lòa 2", "Chói lòa 3"}
anims, trans = {}, {}


def walk(d):
    m = d.get("materials", {})
    for rec in m.get("material_animations", []):
        for a in rec.get("animations", []):
            if a.get("category_name") == "text" and a.get("type") == "in":
                e = anims.setdefault(a["name"], {"n": 0, "rec": rec, "a": a})
                e["n"] += 1
    for t in m.get("transitions", []):
        e = trans.setdefault(t["name"], {"n": 0, "rec": t})
        e["n"] += 1
    for c in m.get("drafts", []):
        if isinstance(c.get("draft"), dict):
            walk(c["draft"])


for p in glob.glob(os.path.join(DRAFTS, "*", "draft_content.json")):
    try:
        walk(json.load(open(p, encoding="utf-8")))
    except (ValueError, UnicodeDecodeError):
        pass       # an encrypted draft

T = json.load(open(TPL, encoding="utf-8"))
shutil.copy2(TPL, TPL + ".before_motion")
added_a, added_t = [], []
for name, e in sorted(anims.items(), key=lambda x: -x[1]["n"]):
    if name not in T["anim"] and e["n"] >= 2 and os.path.exists(e["a"].get("path", "")):
        rec = dict(e["rec"])
        rec["animations"] = [e["a"]]
        T["anim"][name] = rec
        added_a.append(f"{name} ({e['n']})")
for name, e in sorted(trans.items(), key=lambda x: -x[1]["n"]):
    if name not in T["trans"] and name not in SKIP and os.path.exists(e["rec"].get("path", "")):
        T["trans"][name] = e["rec"]
        added_t.append(f"{name} ({e['n']})")
json.dump(T, open(TPL, "w", encoding="utf-8"), ensure_ascii=False)
print("text animations added:", ", ".join(added_a))
print("transitions added:", ", ".join(added_t))
print("totals:", len(T["anim"]), "animations,", len(T["trans"]), "transitions")
