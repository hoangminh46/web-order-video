"""CapCut helpers for thumbnail.py: find a project folder, make sure CapCut is closed."""
import json
import os
import subprocess
import sys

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


def project_dir(name):
    """Folder of a project by its CapCut name. CapCut names folders by date, so never guess it from the name."""
    meta = json.load(open(os.path.join(DRAFTS, "root_meta_info.json"), encoding="utf-8"))
    hits = [e["draft_fold_path"] for e in meta["all_draft_store"] if e["draft_name"] == name]
    if not hits:
        raise SystemExit(f'No CapCut project named "{name}". Projects: {sorted(e["draft_name"] for e in meta["all_draft_store"])}')
    return hits[0]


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
