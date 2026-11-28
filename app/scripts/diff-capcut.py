"""Compare an AI-generated CapCut draft with a user-edited CapCut draft and summarize what changed.

Usage:
  python diff-capcut.py --base "<order/capcut/project/draft_content.json>" --edited "<capcut/project/draft_content.json>" [--merge-tpl "<skill/assets/tpl.json>"]
"""
import argparse
import copy
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")


def load_json_draft(path):
    if not os.path.isfile(path):
        raise ValueError(f"Không tìm thấy file: {path}")
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()
    if not raw.lstrip().startswith("{"):
        raise ValueError(f"File đã bị CapCut mã hoá (không phải JSON thuần): {path}")
    return json.loads(raw)


def walk(d):
    for t in d.get("tracks", []):
        for s in t.get("segments", []):
            yield d, t, s
    for m in d.get("materials", {}).get("drafts", []):
        if isinstance(m.get("draft"), dict):
            yield from walk(m["draft"])


def index_mat(d):
    return {
        x["id"]: (k, x)
        for k, v in d.get("materials", {}).items()
        if isinstance(v, list)
        for x in v
        if isinstance(x, dict) and "id" in x
    }


def summarize_draft(d):
    texts = []
    fonts = set()
    anims = set()
    trans = set()
    music_vols = []
    video_segs = 0
    for cur_d, t, s in walk(d):
        idx = index_mat(cur_d)
        k, m = idx.get(s.get("material_id"), ("", {}))
        if t.get("type") == "video" and k == "videos" and m.get("type") != "photo":
            video_segs += 1
        if k == "texts":
            try:
                content = json.loads(m.get("content") or "{}")
            except Exception:
                content = {}
            txt = (content.get("text") or "").strip()
            styles = content.get("styles") or []
            st0 = styles[0] if styles else {}
            fpath = (st0.get("font") or {}).get("path") or m.get("font_path") or ""
            fname = os.path.basename(fpath) if fpath else ""
            if fname:
                fonts.add(fname)
            tf = (s.get("clip") or {}).get("transform") or {}
            if txt:
                texts.append({
                    "text": txt,
                    "visible": s.get("visible", True),
                    "font": fname,
                    "size": round(float(st0.get("size") or m.get("font_size") or 0), 2),
                    "y": round(float(tf.get("y", 0.0)), 3),
                })
        if k == "audios" and m.get("type") in ("music", "extract_music"):
            music_vols.append(round(float(s.get("volume", 1.0)), 2))
        for ref in s.get("extra_material_refs", []):
            ek, ex = idx.get(ref, ("", {}))
            if ek == "material_animations":
                for a in ex.get("animations", []):
                    if a.get("name"):
                        anims.add(a["name"])
            elif ek == "transitions" and ex.get("name"):
                trans.add(ex["name"])
    for tr in d.get("materials", {}).get("transitions", []):
        if tr.get("name"):
            trans.add(tr["name"])
    return {
        "durationS": round((d.get("duration") or 0) / 1e6, 2),
        "videoSegments": video_segs,
        "texts": texts,
        "fonts": sorted(fonts),
        "animations": sorted(anims),
        "transitions": sorted(trans),
        "musicVolumes": music_vols,
    }


def merge_tpl(edited_d, tpl_path):
    if not tpl_path or not os.path.isfile(tpl_path):
        return {"addedAnimations": [], "addedTransitions": []}
    with open(tpl_path, "r", encoding="utf-8") as f:
        tpl = json.load(f)
    tpl.setdefault("anim", {})
    tpl.setdefault("trans", {})
    added_a = []
    added_t = []
    for cur_d, _, s in walk(edited_d):
        idx = index_mat(cur_d)
        for ref in s.get("extra_material_refs", []):
            ek, ex = idx.get(ref, ("", {}))
            if ek == "material_animations":
                for a in ex.get("animations", []):
                    name = a.get("name")
                    if name and name not in tpl["anim"]:
                        rec = copy.deepcopy(ex)
                        rec["animations"] = [copy.deepcopy(a)]
                        tpl["anim"][name] = rec
                        added_a.append(name)
            elif ek == "transitions":
                name = ex.get("name")
                if name and name not in tpl["trans"]:
                    tpl["trans"][name] = copy.deepcopy(ex)
                    added_t.append(name)
    for tr in edited_d.get("materials", {}).get("transitions", []):
        name = tr.get("name")
        if name and name not in tpl["trans"]:
            tpl["trans"][name] = copy.deepcopy(tr)
            added_t.append(name)
    with open(tpl_path, "w", encoding="utf-8") as f:
        json.dump(tpl, f, ensure_ascii=False, indent=2)
    return {"addedAnimations": added_a, "addedTransitions": added_t}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--edited", required=True)
    ap.add_argument("--merge-tpl", default="")
    args = ap.parse_args()

    try:
        base_d = load_json_draft(args.base)
        edited_d = load_json_draft(args.edited)
    except ValueError as err:
        print(str(err), file=sys.stderr)
        raise SystemExit(2)

    b = summarize_draft(base_d)
    e = summarize_draft(edited_d)
    merged = merge_tpl(edited_d, args.merge_tpl)

    b_texts = {t["text"] for t in b["texts"]}
    e_texts = {t["text"] for t in e["texts"]}
    hidden_texts = [t["text"] for t in e["texts"] if not t["visible"]]

    diff = {
        "durationBeforeS": b["durationS"],
        "durationAfterS": e["durationS"],
        "videoSegmentsBefore": b["videoSegments"],
        "videoSegmentsAfter": e["videoSegments"],
        "addedFonts": sorted(set(e["fonts"]) - set(b["fonts"])),
        "removedFonts": sorted(set(b["fonts"]) - set(e["fonts"])),
        "addedAnimations": sorted(set(e["animations"]) - set(b["animations"])),
        "addedTransitions": sorted(set(e["transitions"]) - set(b["transitions"])),
        "addedTexts": sorted(e_texts - b_texts)[:20],
        "removedTexts": sorted(b_texts - e_texts)[:20],
        "hiddenTexts": hidden_texts[:20],
        "musicVolumeBefore": b["musicVolumes"],
        "musicVolumeAfter": e["musicVolumes"],
        "mergedIntoTemplate": merged,
    }
    print(json.dumps(diff, ensure_ascii=False))


if __name__ == "__main__":
    main()
