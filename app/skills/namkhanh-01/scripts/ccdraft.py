"""CapCut draft helpers shared by build.py."""
import json
import os
import shutil
import subprocess
import sys
import time
import uuid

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

STAGED = os.environ.get("CAPCUT_DRAFTS")  # set by the web order app: build in a private folder it installs later
DRAFTS = STAGED or _default_drafts()
HERE = os.path.dirname(os.path.abspath(__file__))
_TPL = os.path.join(HERE, "..", "assets", "tpl.json")
TPL = json.load(open(_TPL, encoding="utf-8")) if os.path.exists(_TPL) else {}  # cloned from the reference project; extract_motion.py adds to it


def _clear_dead_cache(o):
    """Effect paths into another machine's CapCut cache make CapCut show "Couldn't apply feature"; empty, it re-downloads by id."""
    if isinstance(o, dict):
        for k, v in o.items():
            if k.endswith("path") and isinstance(v, str) and "/Cache/effect/" in v.replace("\\", "/") and not os.path.exists(v):
                o[k] = ""
            else:
                _clear_dead_cache(v)
    elif isinstance(o, list):
        for v in o:
            _clear_dead_cache(v)


_clear_dead_cache(TPL)


def project_dir(name):
    """Folder of a project by its CapCut name. CapCut names folders by date, so never guess it from the name."""
    meta = json.load(open(os.path.join(DRAFTS, "root_meta_info.json"), encoding="utf-8"))
    hits = [e["draft_fold_path"] for e in meta["all_draft_store"] if e["draft_name"] == name]
    if not hits:
        raise SystemExit(f'No CapCut project named "{name}". Projects: {sorted(e["draft_name"] for e in meta["all_draft_store"])}')
    return hits[0]


def nid():
    u = str(uuid.uuid4()).upper()
    return u[:14] + u[14:].lower()


def us(t):
    return int(round(t * 1_000_000))


def probe(path):
    j = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
                                  capture_output=True).stdout)
    return float(j["format"]["duration"])


def capcut_closed():
    if STAGED:
        return
    if sys.platform == "darwin":
        res = subprocess.run(["pgrep", "-ix", "CapCut"], capture_output=True)
        if res.returncode == 0:
            raise SystemExit("CapCut is open - close it first, or it will overwrite this edit when it saves.")
    else:
        if "CapCut.exe" in subprocess.run(["tasklist"], capture_output=True, text=True).stdout:
            raise SystemExit("CapCut is open - close it first, or it will overwrite this edit when it saves.")


def check(d, root=None):
    """Problems CapCut would show as broken shots, silent audio or missing media. root is the project folder, for a draft
    CapCut has saved: its compound clips have no path, and its own renders sit under a ##_draftpath_placeholder_..._## path.
    Also flags one material id used by segments of different files, which happens when a patch points a new segment at an
    existing material: CapCut then writes a replacement of one segment into the entry the others use (V11.05)."""
    bad = []
    ids = {x["id"] for v in d["materials"].values() if isinstance(v, list) for x in v if isinstance(x, dict) and "id" in x}
    paths = {}
    for m in d["materials"].get("videos", []):
        paths.setdefault(m["id"], set()).add(m["path"])
    for p in paths.values():
        if len(p) > 1:
            bad.append(f"one material id for different files: {sorted(os.path.basename(x) for x in p)}")
    for t in d["tracks"]:
        segs = sorted(t["segments"], key=lambda g: g["target_timerange"]["start"])
        for a, b in zip(segs, segs[1:]):
            if a["target_timerange"]["start"] + a["target_timerange"]["duration"] > b["target_timerange"]["start"] + 1000:
                bad.append(f"overlap on {t['type']} track at {b['target_timerange']['start'] / 1e6:.2f}s")
        for g in segs:
            at = f"{t['type']} at {g['target_timerange']['start'] / 1e6:.2f}s"
            if g["target_timerange"]["duration"] <= 0:
                bad.append(f"non-positive duration: {at}")
            for r in [g["material_id"]] + g["extra_material_refs"]:
                if r not in ids:
                    bad.append(f"missing material: {at}")
            if g.get("uniform_scale") and g["uniform_scale"]["value"] != 1.0:
                bad.append(f"uniform_scale != 1 (picture squashes under keyframes): {at}")
    for kind in ("videos", "audios"):
        for m in d["materials"][kind]:
            path = m["path"]
            if not path and m.get("material_name", "").startswith(("Clip ghép", "Compound")):
                continue      # a compound clip made in CapCut
            if root and path.startswith("##_draftpath_placeholder_"):
                path = root + path.split("_##", 1)[1]
            if not os.path.exists(path):
                bad.append(f"missing file: {m['path']}")
    for t in d["materials"]["texts"]:
        if t.get("font_path") and not os.path.exists(t["font_path"]):
            bad.append(f"font missing: {t['font_path']}")
        for s in json.loads(t["content"])["styles"]:
            if not os.path.exists(s["font"]["path"]):
                bad.append(f"font missing: {s['font']['path']}")
    return sorted(set(bad))


def write_draft(d, target, name):
    """Back the folder up, then write every copy of the draft: CapCut keeps several and a stale one can win on open."""
    bak = os.path.join(os.path.dirname(os.path.realpath(DRAFTS)), f"backup_{os.path.basename(target)}_{time.strftime('%Y%m%d_%H%M%S')}")
    shutil.copytree(target, bak)
    text = json.dumps(d, ensure_ascii=False)
    for p in ("draft_content.json", "draft_content.json.bak", "draft_info.json", "draft_info.json.bak", "template-2.tmp",
              os.path.join("Timelines", d["id"], "draft_content.json"),
              os.path.join("Timelines", d["id"], "draft_content.json.bak"),
              os.path.join("Timelines", d["id"], "draft_info.json"),
              os.path.join("Timelines", d["id"], "draft_info.json.bak"),
              os.path.join("Timelines", d["id"], "template-2.tmp"),
              os.path.join("Timelines", d["id"], "template.tmp")):
        fp = os.path.join(target, p)
        if os.path.exists(fp):
            open(fp, "w", encoding="utf-8").write(text)
    now = int(time.time() * 1_000_000)
    dm_path = os.path.join(target, "draft_meta_info.json")
    dm = json.load(open(dm_path, encoding="utf-8"))
    dm.update({"tm_duration": d["duration"], "tm_draft_modified": now})
    json.dump(dm, open(dm_path, "w", encoding="utf-8"), ensure_ascii=False)
    root = os.path.join(DRAFTS, "root_meta_info.json")
    meta = json.load(open(root, encoding="utf-8"))
    for e in meta["all_draft_store"]:
        if e["draft_name"] == name:
            e.update({"tm_duration": d["duration"], "tm_draft_modified": now})
    json.dump(meta, open(root, "w", encoding="utf-8"), ensure_ascii=False)
    return bak
