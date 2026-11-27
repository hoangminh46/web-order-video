"""Write model.json into a CapCut project that still holds only its raw clips, as real layers: native text, separate glass
PNGs, keyframes, one audio track per lane. Backs the folder up first. Run from the work folder.

    PYTHONUTF8=1 python build.py --project "NAME" --broll "E:/.../folder" [--dry-run]
"""
import argparse
import copy
import json
import math
import os
import subprocess
import sys

from PIL import Image

from ccdraft import TPL, capcut_closed, check, nid, probe, project_dir, us, write_draft
from planlib import resolve_asset

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--project", required=True)
ap.add_argument("--broll", default="")
ap.add_argument("--dry-run", action="store_true")
args = ap.parse_args()
if not args.dry_run:
    capcut_closed()
M = json.load(open("model.json", encoding="utf-8"))
CL = json.load(open("clips.json", encoding="utf-8"))
target = project_dir(args.project)
base = json.load(open(os.path.join(target, "draft_content.json"), encoding="utf-8"))
if len(base["tracks"]) != 1 or base["tracks"][0]["type"] != "video":
    raise SystemExit("This project is already edited: patch it, do not rebuild, or the user's work is lost.")
raw_mats = {m["path"]: m for m in base["materials"]["videos"]}
base["tracks"] = []
for k, v in base["materials"].items():
    if isinstance(v, list) and k != "videos":
        v.clear()
base["fps"] = 60.0
base["canvas_config"].update({"width": 1080, "height": 1920, "ratio": "original"})
store = base["materials"]
SKIP_KINDS = ("loudnesses", "beats")     # measured for the reference's own files, wrong for any other sound
GRADE_VALUES = {"contrast": 0.12, "saturation": 0.04}


def add_track(kind, flag=0):
    t = {"attribute": 0, "flag": flag, "id": nid(), "is_default_name": True, "name": "", "segments": [], "type": kind}
    base["tracks"].append(t)
    return t


def lane(pool, kind, a, b, flag=0):
    """The first track of this pool free for a..b, or a new one."""
    for t in pool:
        if all(a >= (s["target_timerange"]["start"] + s["target_timerange"]["duration"]) / 1e6 - 1e-3
               or b <= s["target_timerange"]["start"] / 1e6 + 1e-3 for s in t["segments"]):
            return t
    t = add_track(kind, flag)
    pool.append(t)
    return t


def clone_extras(items, refs=None):
    out = refs if refs is not None else []
    for kind, x in items:
        if kind in SKIP_KINDS:
            continue
        x = copy.deepcopy(x)
        x["id"] = nid()
        store.setdefault(kind, []).append(x)
        out.append(x["id"])
    return out


def kf(prop, pts, base_t=0.0):
    return {"id": nid(), "material_id": "", "property_type": prop, "keyframe_list": [
        {"id": nid(), "curveType": "Line", "time_offset": us(base_t + t), "left_control": {"x": 0.0, "y": 0.0},
         "right_control": {"x": 0.0, "y": 0.0}, "values": [float(v)], "string_value": "", "graphID": ""} for t, v in pts]}


def nx(x):
    return (x - 540) / 540


def ny(y):
    return (960 - y) / 960


def bob_tracks(b, a, d, x, y):
    """Bubble drift: position keyframes on absolute time, so a layer that starts later stays in step with its group."""
    xs, ys = [(0.0, x)], [(0.0, y)]
    sec = b["step"]
    while sec < d - 1e-3:
        age = a + sec - b["t0"] - b["start"]
        if age > 0:
            e = min(1.0, age / b["ease"])
            e = e * e * (3 - 2 * e)
            xs.append((sec, x + e * b["x"] / 540 * math.sin(2 * math.pi * (a + sec) / b["px"] + b["phase"])))
            ys.append((sec, y + e * b["y"] / 960 * math.sin(2 * math.pi * (a + sec) / b["py"] + b["phase"] * 1.3)))
        sec += b["step"]
    return [kf("KFTypePositionX", xs), kf("KFTypePositionY", ys)]


def anim_ref(name):
    x = copy.deepcopy(TPL["anim"][name])
    x["id"] = nid()
    x["animations"] = [a for a in x["animations"] if a["name"] == name][:1]
    store.setdefault("material_animations", []).append(x)
    return x["id"]


def display_size(path):
    j = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                                   "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", path],
                                  capture_output=True).stdout)
    s = j["streams"][0]
    rot = next((sd["rotation"] for sd in s.get("side_data_list", []) if "rotation" in sd), 0)
    w, h = (s["height"], s["width"]) if abs(rot) == 90 else (s["width"], s["height"])
    return w, h, float(j["format"]["duration"])


def video_seg(mat, a, d, src, scale=1.0, volume=0.0, beauty=False, zoom=None, render=0, visible=True, trans=None):
    g = copy.deepcopy(TPL["video_seg"])
    g.update({"id": nid(), "material_id": mat["id"], "speed": 1.0, "volume": float(volume), "last_nonzero_volume": 1.0,
              "render_index": render, "visible": visible, "common_keyframes": [], "raw_segment_id": "", "group_id": ""})
    g["target_timerange"] = {"start": us(a), "duration": us(d)}
    g["source_timerange"] = {"start": us(src), "duration": us(d)}
    g["uniform_scale"] = {"on": True, "value": 1.0}
    g["clip"].update({"scale": {"x": scale, "y": scale}, "transform": {"x": 0.0, "y": 0.0}, "rotation": 0.0, "alpha": 1.0})
    refs = clone_extras(TPL["video_extras"])
    for typ, val in GRADE_VALUES.items():
        e = copy.deepcopy(TPL["grade"][typ])
        e.update({"id": nid(), "value": val})
        store.setdefault("effects", []).append(e)
        refs.append(e["id"])
    if beauty:
        for e in TPL["beauty"]:
            e = copy.deepcopy(e)
            e["id"] = nid()
            store.setdefault("effects", []).append(e)
            refs.append(e["id"])
    if trans:
        x = copy.deepcopy(TPL["trans"][trans])
        x["id"] = nid()
        store.setdefault("transitions", []).append(x)
        refs.append(x["id"])
    g["extra_material_refs"] = refs
    if zoom:
        g["common_keyframes"] = [kf("KFTypeScaleX", zoom, src)]
        g["clip"]["scale"] = {"x": zoom[0][1], "y": zoom[0][1]}
    return g


def photo_seg(path, a, b, x, y, w=None, anim=None, render=2, bob=None, pop=False, native=False, strike=False):
    mw, mh = Image.open(path).size
    m = copy.deepcopy(TPL["photo_mat"])
    m.update({"id": nid(), "path": path, "width": mw, "height": mh, "type": "photo", "duration": 10_800_000_000,
              "material_name": os.path.basename(path), "local_id": "", "local_material_id": "", "extra_type_option": 0})
    store["videos"].append(m)
    fit = min(1080 / mw, 1920 / mh)     # CapCut fits a photo inside the canvas at scale 1
    scale = 1 / fit if native else w / (mw * fit)
    d = b - a
    g = copy.deepcopy(TPL["photo_seg"])
    g.update({"id": nid(), "material_id": m["id"], "render_index": render, "visible": True, "common_keyframes": [], "volume": 1.0})
    g["target_timerange"] = {"start": us(a), "duration": us(d)}
    g["source_timerange"] = {"start": 0, "duration": us(d)}
    g["uniform_scale"] = {"on": True, "value": 1.0}
    g["clip"].update({"scale": {"x": scale, "y": scale}, "transform": {"x": nx(x), "y": ny(y)}})
    refs = clone_extras(TPL["photo_extras"])
    if anim:
        refs.append(anim_ref(anim))
    if strike:
        clone_extras(TPL["strike_extras"], refs)
        g["common_keyframes"] = copy.deepcopy(TPL["strike_kf"])
        for q in g["common_keyframes"]:
            q["id"] = nid()
            for e in q["keyframe_list"]:
                e["id"] = nid()
    g["extra_material_refs"] = refs
    if pop:
        g["common_keyframes"] += [kf("KFTypeScaleX", [(0, scale * 0.86), (0.2, scale * 1.03), (0.32, scale)]),
                                  kf("KFTypeAlpha", [(0, 0.0), (0.16, 1.0)])]
    if bob:
        g["common_keyframes"] += bob_tracks(bob, a, d, nx(x), ny(y))
    return g


def text_seg(t, render):
    m = copy.deepcopy(TPL["text_mat"])
    c = json.loads(m["content"])
    proto = c["styles"][0]
    text, styles, at = "", [], 0
    seen_fonts = []
    for r in t["runs"]:
        frag, size = r[0], r[1]
        fp = r[2] if len(r) > 2 else t["font"]
        s = copy.deepcopy(proto)
        s["size"] = size
        s["font"]["path"] = fp     # a run can carry its own font (the script accent)
        s["range"] = [at, at + len(frag)]
        if t.get("shadow"):
            for sh in s.get("shadows", []):
                sh["alpha"] = t["shadow"]
        styles.append(s)
        if fp and fp not in seen_fonts:
            seen_fonts.append(fp)
        text += frag
        at += len(frag)
    c.update(text=text, styles=styles)
    primary_font = t["font"]
    is_rich = len(styles) > 1
    fonts_meta = [
        {"id": "", "path": fp, "resource_id": "", "title": os.path.splitext(os.path.basename(fp))[0]}
        for fp in seen_fonts
    ] if is_rich else []
    m.update({
        "id": nid(),
        "content": json.dumps(c, ensure_ascii=False),
        "base_content": "",
        "words": {"start_time": [], "end_time": [], "text": []},
        "recognize_task_id": "",
        "group_id": "",
        "alignment": t.get("align", 1),
        "name": "",
        "recognize_text": "",
        "font_size": float(styles[0]["size"]) if styles else 10.0,
        "font_path": primary_font,
        "font_title": os.path.splitext(os.path.basename(primary_font))[0],
        "is_rich_text": is_rich,
        "fonts": fonts_meta,
    })
    if t.get("shadow"):
        m["shadow_alpha"] = t["shadow"]
    if t.get("line_spacing") is not None:
        m["line_spacing"] = t["line_spacing"]
    if t["kind"] != "subtitle":      # the user's rule: only subtitles carry a background
        m.update(background_style=0, background_color="", background_alpha=1.0, background_round_radius=0.0, background_width=0.14, background_height=0.14)
    store["texts"].append(m)
    g = copy.deepcopy(TPL["text_seg"])
    g.update({"id": nid(), "material_id": m["id"], "render_index": render, "visible": True, "common_keyframes": []})
    g["target_timerange"] = {"start": us(t["a"]), "duration": us(t["b"] - t["a"])}
    g["clip"].update({"scale": {"x": t["scale"], "y": t["scale"]}, "transform": {"x": nx(t["x"]), "y": ny(t["y"])}})
    refs = clone_extras(TPL["text_extras"])
    if t.get("anim"):
        refs.append(anim_ref(t["anim"]))
    g["extra_material_refs"] = refs
    if t.get("bob"):
        g["common_keyframes"] = bob_tracks(t["bob"], t["a"], t["b"] - t["a"], nx(t["x"]), ny(t["y"]))
    return g


def source_of(raw):
    for c in CL:
        if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3:
            return c, c["src"] + raw - c["offset"]
    raise SystemExit(f"Raw {raw:.2f}s is outside the clips.")


def resolve(path):
    if path.startswith("ASSET:"):
        return resolve_asset(path[6:])
    return path


# --- main track: the cut A-roll carries the voice until the user isolates it
main = add_track("video")
for p in M["aroll"]:
    c, src = source_of(p["a"])
    main["segments"].append(video_seg(raw_mats[c["path"]], p["t"], p["d"], src, 1.0, 0.0 if p.get("mute") else 1.0, True, p["zoom"], 0,
                                      trans=p.get("transition")))

# --- B-roll, muted, graded, filling the frame
over = add_track("video", 2)
known = {}
for s in M["broll"]:
    path = (s["f"] if os.path.isabs(s["f"]) else os.path.join(args.broll, s["f"])).replace("\\", "/")
    if path not in known:
        w, h, dur = display_size(path)
        m = copy.deepcopy(TPL["video_mat"])
        m.update({"id": nid(), "path": path, "duration": us(dur), "width": w, "height": h, "material_name": os.path.basename(path),
                  "local_id": "", "local_material_id": "", "extra_type_option": 1})
        store["videos"].append(m)
        known[path] = (m, w, h, dur)
    m, w, h, dur = known[path]
    fit = min(1080 / w, 1920 / h)
    if s["src"] + s["b"] - s["a"] > dur + 1e-3:
        raise SystemExit(f"{s['f']} ends before {s['src'] + s['b'] - s['a']:.2f}s")
    fill = max(1080 / (w * fit), 1920 / (h * fit)) * s.get("zoom", 1.0)
    shot_len = s["b"] - s["a"]
    push = [(0.0, fill * s["push"][0]), (shot_len, fill * s["push"][1])] if s.get("push") else None     # push=(1.0, 1.1): the picture drifts in or out over the shot
    g = video_seg(m, s["a"], shot_len, s["src"], fill, zoom=push, render=1)
    g["clip"]["transform"] = {"x": s.get("ox", 0.0), "y": s.get("oy", 0.0)}     # zoom, ox, oy: push in on a small subject
    over["segments"].append(g)

# --- logo, elements, glass
pool = []
if M["logo"]:
    logo = os.path.abspath(os.path.join(HERE, "..", "assets", "el", "logo.png")).replace("\\", "/")
    add_track("video", 2)["segments"].append(photo_seg(logo, 0, M["total"], 540, 960 - 0.8617 * 960, w=441, render=3))
for i, p in enumerate(sorted((p for p in M["photo"] if not p.get("strike")), key=lambda p: p["a"])):
    g = photo_seg(p["path"], p["a"], p["b"], p["x"], p["y"], p.get("w"), p.get("anim"), 5 + i, p.get("bob"), p.get("pop"), p.get("native"), p.get("strike"))
    lane(pool, "video", p["a"], p["b"], 2)["segments"].append(g)

# --- subtitles on one caption track, titles on their own lanes
sub_track = add_track("text", 1)
tpool = []
for i, t in enumerate(sorted(M["text"], key=lambda t: t["a"])):
    g = text_seg(t, 14000 + i)
    if t["kind"] == "subtitle":
        sub_track["segments"].append(g)
    else:
        lane(tpool, "text", t["a"], t["b"])["segments"].append(g)

# --- hidden copies of the A-roll above the product name: the user applies CapCut's cut-out, then turns them on
cut = []
for k, p in enumerate(p for p in M["photo"] if p.get("strike")):      # a strike line crosses its word, so it goes above the text
    g = photo_seg(p["path"], p["a"], p["b"], p["x"], p["y"], p.get("w"), None, 14400 + k, strike=True)
    lane(cut, "video", p["a"], p["b"], 2)["segments"].append(g)
for k, q in enumerate(M["cutouts"]):
    p = next(p for p in M["aroll"] if p["t"] - 1e-3 <= q["a"] < p["t"] + p["d"])
    c, src = source_of(p["a"] + q["a"] - p["t"])
    d = min(q["b"], p["t"] + p["d"]) - q["a"]
    zoom = [(z[0] - (q["a"] - p["t"]), z[1]) for z in (p["zoom"] or []) if z[0] >= q["a"] - p["t"]] or None
    lane(cut, "video", q["a"], q["a"] + d, 2)["segments"].append(video_seg(raw_mats[c["path"]], q["a"], d, src, 1.0, 0.0, True, zoom, 14500 + k, visible=False))

# --- sounds
_SFX_FALLBACK = {
    "pokemon ball sound.mp3": "ball.mp3",
    "Woosh": "woosh.mp3",
    "zoom sfx": "zoom.aac",
    "SFX_POP": "pop1.mp3",
    "pop!": "pop2.mp3",
    "Pop (lower)": "pop3.mp3",
    "Pop!(1479450)": "pop4.mp3",
    "Amount display": "cash.mp3",
    "Data analysis": "scan.wav",
    "【Pencil": "pencil.mp3",
    "滴滴": "wrong.mp3",
    "回答正确": "tada.mp3",
    "Realistic sound": "type.mp3",
    "Remembering woosh": "remember.mp3",
    "Bell ring": "bell.mp3",
}
apool = []
for s in M["sfx"]:
    if os.path.isabs(s["name"]):      # a file from the user's own SFX folder or bundled assets/sfx
        name = os.path.splitext(os.path.basename(s["name"]))[0]
        info = {"path": s["name"], "dur": probe(s["name"]), "kind": "sound"}
    else:
        name = next(k for k in TPL["sfx"] if k.startswith(s["name"]))
        info = dict(TPL["sfx"][name])
        resolved = resolve(info["path"])
        if not os.path.exists(resolved):
            fb = next((v for k, v in _SFX_FALLBACK.items() if name.startswith(k)), None)
            if fb:
                fb_path = resolve_asset(f"sfx/{fb}")
                if os.path.exists(fb_path):
                    info["path"] = fb_path
                    info["dur"] = probe(fb_path)
    m = copy.deepcopy(TPL["sfx_proto"]["mat"])
    m.update({"id": nid(), "path": resolve(info["path"]), "name": name, "duration": us(info["dur"]), "type": info["kind"], "music_id": "",
              "effect_id": "", "resource_id": "", "third_resource_id": "", "local_material_id": "", "source_platform": 0, "check_flag": 1})
    store.setdefault("audios", []).append(m)
    g = copy.deepcopy(TPL["sfx_proto"]["seg"])
    g.update({"id": nid(), "material_id": m["id"], "volume": s["vol"], "last_nonzero_volume": s["vol"], "common_keyframes": []})
    g["target_timerange"] = {"start": us(s["t"]), "duration": us(info["dur"])}
    g["source_timerange"] = {"start": 0, "duration": us(info["dur"])}
    g["extra_material_refs"] = clone_extras(TPL["sfx_proto"]["extras"])
    lane(apool, "audio", s["t"], s["t"] + info["dur"])["segments"].append(g)
if M["music"]:
    mu = TPL["music"]
    m = copy.deepcopy(mu["mat"])
    m["id"] = nid()
    m_path = M["music"].get("path") or resolve(m.get("path", ""))
    if not m_path or not os.path.exists(m_path):
        fallback_bgm = os.path.abspath(os.path.join(HERE, "..", "assets", "music", "bgm.mp3")).replace("\\", "/")
        if os.path.exists(fallback_bgm):
            m_path = fallback_bgm
    if m_path and os.path.exists(m_path):
        m_dur = probe(m_path)
        m.update({"path": m_path, "name": os.path.basename(m_path), "duration": us(m_dur), "local_material_id": "", "music_id": ""})
    store.setdefault("audios", []).append(m)
    g = copy.deepcopy(mu["seg"])
    d = M["music"]["end"]
    src_t = M["music"]["src"]
    if m.get("duration") and us(src_t) >= m["duration"]:
        src_t = src_t % max(1.0, m["duration"] / 1e6)
    g.update({"id": nid(), "material_id": m["id"], "volume": M["music"]["vol"], "last_nonzero_volume": M["music"]["vol"], "common_keyframes": []})
    g["target_timerange"] = {"start": 0, "duration": us(d)}
    g["source_timerange"] = {"start": us(src_t), "duration": us(d)}
    g["extra_material_refs"] = clone_extras(mu["extras"])
    add_track("audio")["segments"].append(g)

for i, t in enumerate(base["tracks"]):
    for s in t["segments"]:
        s["track_render_index"] = i
base["duration"] = us(M["total"])
bad = check(base)
print(f"{M['total']:.2f}s, {len(base['tracks'])} tracks: " + ", ".join(f"{t['type']}:{len(t['segments'])}" for t in base["tracks"]))
for b in bad:
    print(" ", b)
if bad and not args.dry_run:
    raise SystemExit("Problems above: nothing written.")
if args.dry_run:
    print("Dry run: nothing written.")
    sys.exit()
print("Backup:", write_draft(base, target, args.project))
