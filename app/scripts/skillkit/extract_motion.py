"""Adds text animations and transitions the user has already used in CapCut drafts to a skill's assets/tpl.json.
Reads every readable draft, including compound clips, and writes nothing to them. Keeps entries already in tpl.json.
Takes only effects whose file is in CapCut's cache on this machine. Run again after using new effects in CapCut.

    PYTHONUTF8=1 python extract_motion.py --tpl <skill_dir>/assets/tpl.json [--skip "Name 1" "Name 2"]
"""
import argparse
import glob
import json
import os
import shutil
import sys

sys.stdout.reconfigure(encoding="utf-8")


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


def main():
    ap = argparse.ArgumentParser(description="Add CapCut text animations and transitions from local drafts to a skill's tpl.json.")
    ap.add_argument("--tpl", required=True, help="Path to the skill's assets/tpl.json")
    ap.add_argument("--drafts", default="", help="CapCut drafts folder (defaults to CAPCUT_DRAFTS or system folder)")
    ap.add_argument("--min-uses", type=int, default=2, help="Minimum appearances for a text animation to be added")
    ap.add_argument("--skip", nargs="*", default=[], help="Transition names to exclude")
    args = ap.parse_args()

    tpl_path = os.path.abspath(args.tpl)
    if not os.path.exists(tpl_path):
        raise SystemExit(f"tpl.json not found: {tpl_path}")

    drafts = args.drafts or os.environ.get("CAPCUT_DRAFTS") or _default_drafts()
    skip = set(args.skip)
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

    names = ("draft_info.json", "draft_content.json") if sys.platform == "darwin" else ("draft_content.json", "draft_info.json")
    for proj in glob.glob(os.path.join(drafts, "*")):
        if not os.path.isdir(proj):
            continue
        found = [os.path.join(proj, n) for n in names if os.path.isfile(os.path.join(proj, n))]
        p = max(found, key=os.path.getmtime) if found else None  # a stale copy would hide the editor's latest choices
        if not p:
            continue
        try:
            walk(json.load(open(p, encoding="utf-8")))
        except (ValueError, UnicodeDecodeError):
            pass  # encrypted draft

    tpl = json.load(open(tpl_path, encoding="utf-8"))
    tpl.setdefault("anim", {})
    tpl.setdefault("trans", {})
    shutil.copy2(tpl_path, tpl_path + ".before_motion")
    added_a, added_t = [], []
    for name, e in sorted(anims.items(), key=lambda x: -x[1]["n"]):
        if name not in tpl["anim"] and e["n"] >= args.min_uses and os.path.exists(e["a"].get("path", "")):
            rec = dict(e["rec"])
            rec["animations"] = [e["a"]]
            tpl["anim"][name] = rec
            added_a.append(f"{name} ({e['n']})")
    for name, e in sorted(trans.items(), key=lambda x: -x[1]["n"]):
        if name not in tpl["trans"] and name not in skip and os.path.exists(e["rec"].get("path", "")):
            tpl["trans"][name] = e["rec"]
            added_t.append(f"{name} ({e['n']})")
    json.dump(tpl, open(tpl_path, "w", encoding="utf-8"), ensure_ascii=False)
    print("text animations added:", ", ".join(added_a))
    print("transitions added:", ", ".join(added_t))
    print("totals:", len(tpl["anim"]), "animations,", len(tpl["trans"]), "transitions")


if __name__ == "__main__":
    main()
