"""Shared core for every plan-based video editing skill (capcutMode: "plan").

Provides everything identical across skills:
  - Raw clock of clips.json/audio.wav: C(), set_aroll(), T(), total(), source_of(), is_voice()
  - Asset & font discovery (skill assets/ first, then SHARED_ASSETS_DIR)
  - ffprobe media probing, PIL image sizing, CapCut font metrics & bounding boxes
  - Track lane splitting, SFX/BGM/B-roll/image item builders, lightweight Plan builder
  - Shared pause audit, plan.json visual/layout audit, audio mastering & warning report

Ready-made layouts (red bars, poster words, glass pills, stickers...) are in layouts/, for any skill to use.
Simple / learned skills use Plan(...) directly.
"""
import json
import os
import struct
import subprocess
import sys

from PIL import Image, ImageFont

sys.stdout.reconfigure(encoding="utf-8")

KIT_DIR = os.path.dirname(os.path.abspath(__file__))
PREPROCESS_DIR = os.path.abspath(os.path.join(KIT_DIR, "..", "preprocess"))
if KIT_DIR not in sys.path:
    sys.path.insert(0, KIT_DIR)
if PREPROCESS_DIR not in sys.path:
    sys.path.insert(0, PREPROCESS_DIR)

_REPO_SHARED = os.path.abspath(os.path.join(KIT_DIR, "..", "..", "assets", "shared")).replace("\\", "/")
_ENV_SHARED = os.environ.get("SHARED_ASSETS_DIR", "").replace("\\", "/")
SHARED_DIRS = list(dict.fromkeys(r for r in (_ENV_SHARED, _REPO_SHARED) if r and os.path.isdir(r)))
SHARED_ASSETS = SHARED_DIRS[0] if SHARED_DIRS else _REPO_SHARED
SHARED_TPL = f"{SHARED_ASSETS}/capcut/tpl.json"  # CapCut animations, transitions and grade every style can use

# The skill's header fields (work/style.json, written by skills.js applySkill): colours, pace limit, text animation...
SKILL_STYLE = json.load(open("style.json", encoding="utf-8")) if os.path.exists("style.json") else {}


def order_color(key, default):
    """Colour picked on the order form (ORDER_COLORS env JSON, set by the worker), else the skill's, else the layout's."""
    try:
        picked = json.loads(os.environ.get("ORDER_COLORS") or "{}").get(key)
    except (ValueError, AttributeError):
        picked = None
    for c in (picked, (SKILL_STYLE.get("colors") or {}).get(key)):
        if isinstance(c, str) and len(c) == 7 and c[0] == "#" and all(ch in "0123456789abcdefABCDEF" for ch in c[1:]):
            return c.upper()
    return default


def style_number(key, default):
    """A number from the skill's header; an editor may write 1,2 for 1.2."""
    raw = str(SKILL_STYLE.get(key) or "").strip().replace(",", ".")
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        WARN.append(f"SKILL HEADER: '{key}: {raw}' is not a number, using {default}.")
        return default


W, H = 1080, 1920
CAPCUT_LINE = 0.922
PX_PER_SIZE = 6.8  # capcut.js: one CapCut size unit at scale 1 on a 1080 px canvas
# Vertical Safe-Zone matches the centered 4:5 (1080x1350) feed frame at top (285px) with a tighter 1620px bottom margin.
SAFE_TOP, SAFE_BOT = 285, 1620
SAFE_RIGHT_X, SAFE_RIGHT_Y = 945, 880

WARN = []
CLIPS = json.load(open("clips.json", encoding="utf-8")) if os.path.exists("clips.json") else []
AROLL = []


# --- assets & fonts --------------------------------------------------------------------------------------------
def asset_roots(skill_assets):
    """The skill's own assets/ first, then the system's shared assets."""
    return [r for r in [skill_assets.replace("\\", "/")] + SHARED_DIRS if os.path.isdir(r)] or [skill_assets]


def find_asset(roots, *rels, isdir=False):
    """First rel that exists under a root (a folder must be non-empty when isdir); else the first guess, for the error."""
    for rel in rels:
        for root in roots:
            cand = f"{root}/{rel.lstrip('/')}"
            if (os.path.isdir(cand) and os.listdir(cand)) if isdir else os.path.exists(cand):
                return cand
    return f"{roots[0]}/{rels[0]}"


def find_font(candidates, roots):
    """First font file found (case-insensitive) in the assets' fonts/ folders, then the system font folders."""
    dirs = [f"{r}/fonts" for r in roots] + [
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Windows\Fonts"), r"C:\Windows\Fonts",
        os.path.expanduser("~/Library/Fonts"), "/Library/Fonts",
        "/System/Library/Fonts/Supplemental", "/System/Library/Fonts",
        "/usr/share/fonts",
    ]
    for cand in candidates:
        if os.path.isabs(cand) and os.path.exists(cand):
            return cand.replace("\\", "/")
        for d in dirs:
            if not os.path.isdir(d):
                continue
            entry = next((e for e in os.listdir(d) if e.lower() == cand.lower()), None)
            if entry:
                if cand != candidates[0]:
                    WARN.append(f"FONT FALLBACK: '{candidates[0]}' missing, using '{entry}'.")
                return os.path.join(d, entry).replace("\\", "/")
    WARN.append(f"MISSING FONT: '{candidates[0]}' — copy it into {SHARED_ASSETS}/fonts.")
    return candidates[0]


# --- media probe, image size & font metrics --------------------------------------------------------------------
_PROBE = {}
_IMG_SIZE = {}
_LINE_RATIO = {}
_CAPCUT_SCALE = {}
_FONT_CACHE = {}


def probe(path):
    """(width, height, duration) as shown, rotation applied; width/height are 0 for a sound, duration 0.5 if unreadable."""
    if path not in _PROBE:
        r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                            "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", path],
                           capture_output=True)
        try:
            j = json.loads(r.stdout or b"{}")
            dur = float(j["format"]["duration"])
        except (ValueError, KeyError):
            j, dur = {}, 0.5
        s = (j.get("streams") or [{}])[0]
        rot = next((sd["rotation"] for sd in s.get("side_data_list", []) if "rotation" in sd), 0)
        w, h = s.get("width", 0), s.get("height", 0)
        _PROBE[path] = (h, w, dur) if abs(rot) == 90 else (w, h, dur)
    return _PROBE[path]


def probe_dur(path):
    return probe(path)[2]


def image_size(path):
    """(width, height) of an image file (cached); (0, 0) if missing or unreadable."""
    p = str(path or "").replace("\\", "/")
    if p not in _IMG_SIZE:
        try:
            with Image.open(p) as im:
                _IMG_SIZE[p] = im.size
        except OSError:
            _IMG_SIZE[p] = (0, 0)
    return _IMG_SIZE[p]


def capcut_font_scale(font_path):
    """Same OS/2 typo vs hhea ratio capcut.js scales text by (capcutFontScale)."""
    fp = str(font_path or "").replace("\\", "/")
    if fp not in _CAPCUT_SCALE:
        k = 1.0
        try:
            with open(fp, "rb") as f:
                b = f.read()
            u16 = lambda o: struct.unpack(">H", b[o:o + 2])[0]  # noqa: E731
            s16 = lambda o: struct.unpack(">h", b[o:o + 2])[0]  # noqa: E731
            at = {
                b[12 + 16 * i:16 + 16 * i].decode("latin1"): struct.unpack(">I", b[20 + 16 * i:24 + 16 * i])[0]
                for i in range(u16(4))
            }
            hhea = s16(at["hhea"] + 4) - s16(at["hhea"] + 6)
            os2 = at["OS/2"]
            typo = s16(os2 + 68) - s16(os2 + 70)
            line = typo if u16(os2 + 62) & 128 else hhea
            if typo > 0 and line > 0:
                k = typo / line
        except (OSError, KeyError, struct.error, UnicodeDecodeError):
            k = 1.0
        _CAPCUT_SCALE[fp] = k
    return _CAPCUT_SCALE[fp]


def font_line_ratio(font_path):
    """(ascent + descent) / 100 from Pillow metrics, cached."""
    fp = str(font_path or "").replace("\\", "/")
    if fp not in _LINE_RATIO:
        try:
            a, d = ImageFont.truetype(fp, 100).getmetrics()
            _LINE_RATIO[fp] = (a + d) / 100.0 if (a + d) > 0 else 1.14
        except OSError:
            _LINE_RATIO[fp] = 1.14
    return _LINE_RATIO[fp]


def capcut_font(font_path, size):
    """Pillow FreeTypeFont scaled to match CapCut's line height for `size` px."""
    fp = str(font_path or "").replace("\\", "/")
    sz = max(8.0, float(size) * CAPCUT_LINE / font_line_ratio(fp))
    key = (fp, round(sz, 1))
    if key not in _FONT_CACHE:
        try:
            _FONT_CACHE[key] = ImageFont.truetype(fp, sz)
        except OSError:
            _FONT_CACHE[key] = None
    return _FONT_CACHE[key]


def text_width(text, font_path, size, tracking=0.0):
    """Widest line width in canvas px for `text` at `size` px."""
    f = capcut_font(font_path, size)
    lines = str(text).split("\n")
    if f is None:
        return max((len(ln) * float(size) * (0.48 + float(tracking)) for ln in lines), default=0.0)
    tr = float(tracking or 0.0) * float(size)
    return max((f.getlength(ln) + tr * max(0, len(ln) - 1) for ln in lines), default=0.0)


def fit_text_size(text, font_path, size, max_w, min_size=24.0, step=2.0, tracking=0.0):
    """Shrink `size` down in `step` increments until `text_width` fits within `max_w`."""
    s = float(size)
    while s > min_size and text_width(text, font_path, s, tracking=tracking) > max_w:
        s -= step
    return round(s, 1)


def text_box(item, default_font=None):
    """Canvas bounding box (x0, y0, x1, y1) for any plan.json text item."""
    fp0 = item.get("font") or default_font or ""
    sz0 = float(item.get("size") or 72.0)
    runs = item.get("runs") or [{"text": item.get("text", ""), "size": sz0, "font": fp0}]
    lines = [[]]
    for r in runs:
        rf = r.get("font") or fp0
        rs = float(r.get("size") or sz0)
        for idx, part in enumerate(str(r.get("text", "")).split("\n")):
            if idx:
                lines.append([])
            if part:
                lines[-1].append((part, rs, rf))
    max_sz = max((rs for ln in lines for _, rs, _ in ln), default=sz0)
    line_h = max_sz * CAPCUT_LINE
    tr = float(item.get("tracking") or 0.0)
    widths = []
    for ln in lines:
        w = 0.0
        for s, rs, rf in ln:
            f = capcut_font(rf, rs)
            if f is None:
                w += len(s) * rs * (0.48 + tr)
            else:
                w += f.getlength(s) + tr * rs * max(0, len(s) - 1)
        widths.append(w)
    has_bg = bool(item.get("bg"))
    if has_bg:
        bw = max(widths, default=20.0) + max(24.0, max_sz * 0.48)
        bh = len(lines) * line_h + max(14.0, max_sz * 0.24)
    else:
        bw = max(40.0, max(widths, default=0.0) + 10.0)
        bh = len(lines) * line_h + 4.0
    x = float(item.get("x", W / 2))
    y = float(item.get("y", H / 2))
    align = item.get("align", "center")
    if align == "left":
        x0, x1 = x, x + bw
    elif align == "right":
        x0, x1 = x - bw, x
    else:
        x0, x1 = x - bw / 2, x + bw / 2
    return (x0, y - bh / 2, x1, y + bh / 2)


def image_box(item):
    """Canvas bounding box (x0, y0, x1, y1) for any plan.json image item."""
    iw, ih = image_size(item.get("file", ""))
    w = float(item.get("width") or iw or 100.0)
    h = w * ih / iw if iw > 0 and ih > 0 else w
    x = float(item.get("x", W / 2))
    y = float(item.get("y", H / 2))
    return (x - w / 2, y - h / 2, x + w / 2, y + h / 2)


# --- the raw clock (clips.json / audio.wav / transcript.json) ----------------------------------------------------
def C(name, sec):
    """Raw time of a second in a named clip's source (name as in clips.json, or the file name)."""
    c = next((c for c in CLIPS if c["name"] == name or os.path.basename(c["path"]) == name), None)
    if c is None:
        raise SystemExit(f"No clip named {name}: {[c['name'] for c in CLIPS]}")
    return c["offset"] + sec - c["src"]


def set_aroll(rows):
    """Kept speech in speaking order: (raw start, raw end[, zoom[, options]]). zoom is [(seconds into the piece, scale)]
    or None; options are the skill's own (e.g. transition=..., mute=True for a replay that carries no voice)."""
    t = 0.0
    for row in rows:
        a, b = float(row[0]), float(row[1])
        AROLL.append(dict(a=a, b=b, t=round(t, 4), d=round(b - a, 4), zoom=row[2] if len(row) > 2 else None,
                          **(row[3] if len(row) > 3 else {})))
        t += b - a


def T(raw):
    """Timeline second of a raw second. Raises for a time that was cut, so a wrong row cannot pass unnoticed."""
    for p in AROLL:
        if p["a"] - 1e-3 <= raw <= p["b"] + 1e-3 and not p.get("mute"):
            return round(p["t"] + raw - p["a"], 4)
    raise SystemExit(f"Raw {raw:.3f}s is not in the kept A-roll.")


def total():
    return round(AROLL[-1]["t"] + AROLL[-1]["d"], 4) if AROLL else 0.0


def source_of(raw):
    """(file, second in that file) of a raw second."""
    c = next((c for c in CLIPS if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3), None)
    if c is None:
        raise SystemExit(f"Raw {raw:.3f}s is outside clips.json.")
    return c["path"].replace("\\", "/"), round(max(0.0, c["src"] + raw - c["offset"]), 4)


def is_voice(raw):
    """True inside a separate voice-over recording (no picture)."""
    return any(c.get("voice") and c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3 for c in CLIPS)


# --- shared item builders (video, image, audio) ----------------------------------------------------------------
def push_keyframes(push, dur, amount=1.06):
    """Scale keyframes for a subtle zoom push: 'in', 'out', or a (start_scale, end_scale) tuple."""
    if not push:
        return None
    if isinstance(push, (tuple, list)) and len(push) == 2:
        return [[0.0, round(float(push[0]), 4)], [round(float(dur), 4), round(float(push[1]), 4)]]
    if push == "out":
        return [[0.0, round(float(amount), 3)], [round(float(dur), 3), 1.0]]
    if push == "in":
        return [[0.0, 1.0], [round(float(dur), 3), round(float(amount), 3)]]
    return None


def make_broll_item(file, src, a, b, scale=1.0, x=None, y=None, push=None, amount=1.06, speed=None, volume=0.0, transition=None, push_dur=None):
    """Build one standard plan.json B-roll video item over [a, b]. push_dur: finish the push in this many seconds, then hold."""
    path = str(file).replace("\\", "/")
    if not os.path.exists(path):
        WARN.append(f"MISSING BROLL: {path}")
    dur = round(float(b) - float(a), 4)
    item = {"file": path, "at": round(float(a), 4), "dur": dur, "from": round(float(src), 4), "volume": float(volume)}
    if abs(float(scale) - 1.0) > 1e-4:
        item["scale"] = round(float(scale), 4)
    if x is not None:
        item["x"] = round(float(x), 1)
    if y is not None:
        item["y"] = round(float(y), 1)
    kf = push_keyframes(push, min(dur, push_dur or dur), amount)
    if kf:
        if abs(float(scale) - 1.0) > 1e-4 and isinstance(push, (tuple, list)):
            kf = [[t, round(v * float(scale), 4)] for t, v in kf]
        item["keyframes"] = {"scale": kf}
    if speed and abs(float(speed) - 1.0) > 1e-3:
        item["speed"] = float(speed)
    if transition:
        item["transition"] = transition
    return item


def make_image_item(file, a, b, x, y, width=None, fade=False, backdrop=False):
    """Build one standard plan.json image overlay item."""
    path = str(file).replace("\\", "/")
    iw, _ = image_size(path)
    if not os.path.exists(path):
        WARN.append(f"MISSING IMAGE: {path}")
    w = float(width if width is not None else (iw or 100.0))
    dur = round(float(b) - float(a), 4)
    item = {"file": path, "at": round(float(a), 4), "dur": dur, "x": round(float(x), 1), "y": round(float(y), 1), "width": round(w, 1)}
    if fade:
        item["keyframes"] = {"opacity": [[0.0, 0.0], [round(min(0.4, dur * 0.3), 3), 1.0]]}
    if backdrop:
        item["backdrop"] = True
    return item


def make_sfx_item(at, path, volume=0.55, dur=None, existing=None, dedup_window=0.12):
    """Build one standard plan.json SFX item with probe_dur, end clamping, auto fadeOut, and optional dedup."""
    fp = str(path).replace("\\", "/")
    t0 = round(max(0.0, float(at)), 4)
    if existing is not None:
        dup = next((x for x in existing if x.get("file") == fp and abs(x.get("at", -9) - t0) < dedup_window), None)
        if dup is not None:
            return dup, False
    nat = probe_dur(fp)
    use = round(min(nat, float(dur)) if dur else nat, 3)
    tot = total()
    if tot and t0 + use > tot:
        use = round(max(0.05, tot - t0), 3)
    it = {"file": fp, "at": t0, "dur": use, "volume": float(volume)}
    if use < nat - 0.05:
        it["fadeOut"] = round(min(0.25, use * 0.4), 3)
    return it, True


def make_music_item(path, src=0.0, dur=None, volume=0.25, fade_in=0.0, fade_out=0.7, choices=None):
    """Build one standard plan.json BGM item, checking file existence and track length."""
    fp = str(path).replace("\\", "/")
    if not os.path.exists(fp):
        WARN.append(f"MISSING BGM: {fp}")
    end_t = round(total() if dur is None else float(dur), 4)
    src_t = float(src)
    avail = probe_dur(fp) if os.path.exists(fp) else 0.0
    if avail and src_t + end_t > avail:
        if end_t > avail:
            hint = f" ({sorted(choices)})" if choices else ""
            WARN.append(f"BGM TOO SHORT ({avail:.1f}s < {end_t:.1f}s): pick another track{hint}.")
        src_t = max(0.0, avail - end_t)
    it = {"file": fp, "at": 0.0, "dur": end_t, "from": round(src_t, 4), "volume": float(volume)}
    if fade_in:
        it["fadeIn"] = float(fade_in)
    if fade_out:
        it["fadeOut"] = float(fade_out)
    return it


# --- plan.json & shared audit ----------------------------------------------------------------------------------
def lanes(items, name, typ, **extra):
    """Items that overlap in time go on separate tracks of the same kind."""
    out = []
    for it in sorted(items, key=lambda i: i["at"]):
        for ln in out:
            if ln[-1]["at"] + ln[-1]["dur"] <= it["at"] + 1e-3:
                ln.append(it)
                break
        else:
            out.append([it])
    return [{"type": typ, "name": f"{name} {i + 1}" if len(out) > 1 else name, "items": ln, **extra} for i, ln in enumerate(out)]


def sfx_lanes(items, name="SFX", max_lanes=2, min_keep=0.5, fade_out=0.15, **extra):
    """Pack SFX into at most `max_lanes` tracks by softly trimming long tails instead of spawning extra tracks."""
    out = []
    for it in sorted(items, key=lambda i: i["at"]):
        placed = False
        for ln in out:
            if ln[-1]["at"] + ln[-1]["dur"] <= it["at"] + 1e-3:
                ln.append(it)
                placed = True
                break
        if placed:
            continue
        if len(out) < max_lanes:
            out.append([it])
            continue
        candidates = [ln for ln in out if it["at"] - ln[-1]["at"] >= min_keep]
        if candidates:
            best = min(candidates, key=lambda ln: ln[-1]["at"])
            prev = best[-1]
            new_dur = round(max(0.05, it["at"] - prev["at"]), 4)
            prev["dur"] = new_dur
            prev["fadeOut"] = round(min(fade_out, new_dur * 0.4), 3)
            best.append(it)
        else:
            out.append([it])
    return [{"type": "audio", "name": f"{name} {i + 1}" if len(out) > 1 else name, "items": ln, **extra} for i, ln in enumerate(out)]


def clean_item(o):
    """An item without the lib's private _keys."""
    return {k: v for k, v in o.items() if not k.startswith("_")}


def pause_audit(covers, marks):
    """System check of every skill: pauses left inside the kept A-roll, and cuts/titles that land in one.
    covers: timeline spans where B-roll hides the speaker; marks: (timeline second, label) of cuts and text entrances."""
    from speech_gaps import pause_warnings
    pieces = [dict(p, voice=is_voice(p["a"])) for p in AROLL if not p.get("mute")]
    WARN.extend(pause_warnings(pieces, covers, marks))


def run_plan_audit(plan, check_frames=True, skip_cover=True):
    """Run the system-wide plan.json audit (Safe-Zone, collisions, contrast, face overlap, gaps, SFX stack)."""
    from audit import audit_plan
    issues = audit_plan(plan, check_frames=check_frames, skip_cover=skip_cover)
    for iss in issues:
        WARN.append(iss["warn"])
    return issues


LAYOUTS = {}  # layout library (skillkit/layouts) -> fn(shots) returning its (tracks, sfx items)


def other_layouts(owner, shots=()):
    """What the layout libraries that do not close this plan have placed, so one video can mix their pieces."""
    tracks, sfx = [], []
    for name, layers in LAYOUTS.items():
        if name != owner:
            t, s = layers(list(shots))
            tracks += t
            sfx += s
    return tracks, sfx


def write_plan(plan, out_plan="../capcut/plan.json", audit=True, audit_opts=None):
    """Audit plan.json (if audit=True), master audio to the system standard, and write capcut/plan.json."""
    if audit:
        run_plan_audit(plan, **(audit_opts or {}))
    from audio_master import master_plan
    out_dir = os.path.dirname(os.path.abspath(out_plan))
    os.makedirs(out_dir, exist_ok=True)
    for note in master_plan(plan, os.path.join(out_dir, "assets", "audio").replace("\\", "/")):
        print("  [AUDIO]", note)
    with open(out_plan, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=1)
    return plan


def report(summary):
    """The one-line summary of the edit, then every distinct warning."""
    print(summary)
    for w in dict.fromkeys(WARN):
        print("  [WARN]", w)


# --- learned motion presets (tpl.json "motion", written by learn-capcut.py) -----------------------------------
def load_motions(tpl_path):
    """Motion presets learned from the sample CapCut projects: {name: {"target", "desc", "keys"}}."""
    try:
        with open(tpl_path, encoding="utf-8") as f:
            return json.load(f).get("motion") or {}
    except (OSError, ValueError):
        return {}


def motion(item, preset):
    """Give a plan item a learned motion, around where the item rests (its x, y, scale, rotate).

    Preset keys hold [t, v]: t from the item's start (negative: from its end); x/y/rotate are offsets,
    scale a factor, opacity the value itself.
    """
    dur = float(item["dur"])
    rest = {"x": item.get("x", W / 2), "y": item.get("y", H / 2), "scale": item.get("scale", 1.0), "rotate": item.get("rotate", 0.0)}
    keyframes = {}
    for prop, points in (preset.get("keys") or {}).items():
        out = []
        for t, v in points:
            t = min(max(t if t >= 0 else dur + t, 0.0), dur)
            value = v if prop == "opacity" else rest[prop] * v if prop == "scale" else rest[prop] + v
            out.append([round(t, 3), round(value, 4)])
        out.sort()
        if len(out) >= 2:
            keyframes[prop] = out
    if keyframes:
        item["keyframes"] = keyframes
    return item


# --- lightweight Plan builder (for learned / simple skills that need no custom lib) ----------------------------
class Plan:
    """Generic plan builder on top of plancore, so new or learned skills need only their assets/config."""

    def __init__(self, template=None, font=None, grade=True, sfx_map=None, bgm_map=None, sfx_vol=None):
        self.template = template.replace("\\", "/") if template else None
        self.font = (font or find_font(["Montserrat-Bold.otf"], SHARED_DIRS)).replace("\\", "/")
        self.grade = grade
        self.sfx_map = {k: v.replace("\\", "/") for k, v in (sfx_map or {}).items()}
        self.bgm_map = {k: v.replace("\\", "/") for k, v in (bgm_map or {}).items()}
        self.sfx_vol = dict(sfx_vol or {})
        self.brolls = []
        self.images = []
        self.texts = []
        self.sfxs = []
        self.effects = []
        self.bgm = None

    def aroll(self, rows):
        set_aroll(rows)
        return self

    def broll(self, file, src, a, b, **kw):
        it = make_broll_item(file, src, a, b, **kw)
        self.brolls.append(it)
        return it

    def image(self, file, a, b, x, y, width=None, fade=False, backdrop=False):
        it = make_image_item(file, a, b, x, y, width=width, fade=fade, backdrop=backdrop)
        self.images.append(it)
        return it

    def text(self, text, a, b, x=540, y=420, size=80, color="#FFFFFF", font=None, anim=None, out=None,
             bg=None, stroke=None, shadow=0.45, align="center", tracking=0.0, max_w=None, sfx=None, runs=None):
        fp = (font or self.font or "").replace("\\", "/")
        sz = float(size)
        if max_w and not runs:
            sz = fit_text_size(text, fp, sz, max_w, tracking=tracking)
        if b <= a:
            WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {str(text)[:40]}")
        it = {
            "at": round(float(a), 4), "dur": round(float(b) - float(a), 4),
            "x": round(float(x), 1), "y": round(float(y), 1), "size": round(sz, 1),
            "color": color, "font": fp, "align": align, "tracking": float(tracking),
            "shadow": shadow,
        }
        if runs:
            it["runs"] = runs
        else:
            it["text"] = str(text)
        if bg:
            it["bg"] = bg
        if stroke:
            it["stroke"] = stroke
        if anim:
            it["in"] = anim
        if out:
            it["out"] = out
        self.texts.append(it)
        if sfx:
            self.sfx(a, sfx)
        return it

    def sfx(self, t, name, vol=None, dur=None):
        fp = self.sfx_map.get(name, name).replace("\\", "/")
        if not os.path.exists(fp):
            WARN.append(f"MISSING SFX: {name} ({fp})")
            return None
        v = vol if vol is not None else self.sfx_vol.get(name, 0.55)
        it, added = make_sfx_item(t, fp, volume=v, dur=dur, existing=self.sfxs)
        if added:
            self.sfxs.append(it)
        return it

    def effect(self, name, a, b):
        """A CapCut video effect from the template (tpl.json "effect"); CapCut project only, the web video has none."""
        it = {"name": name, "at": round(float(a), 4), "dur": round(float(b) - float(a), 4)}
        self.effects.append(it)
        return it

    def music(self, name_or_path, src=0.0, vol=0.25, fade_in=0.0, fade_out=0.7):
        fp = self.bgm_map.get(name_or_path, name_or_path)
        self.bgm = make_music_item(fp, src=src, volume=vol, fade_in=fade_in, fade_out=fade_out, choices=self.bgm_map)
        return self.bgm

    def to_plan(self):
        if not AROLL:
            raise SystemExit("Call set_aroll() / p.aroll() first.")
        aroll_v, voice_a = [], []
        for p in AROLL:
            path, src = source_of(p["a"])
            it = {"file": path, "at": p["t"], "dur": p["d"], "from": round(src, 4), "volume": 0.0 if p.get("mute") else 1.0}
            if is_voice(p["a"]):
                voice_a.append(it)
            else:
                zoom = [list(z) for z in p.get("zoom") or [] if 0 <= z[0] <= p["d"] + 1e-3]
                if zoom:
                    it["scale"] = zoom[0][1]
                    it["keyframes"] = {"scale": zoom}
                if p.get("transition"):
                    it["transition"] = p["transition"]
                aroll_v.append(it)

        tracks = []
        if aroll_v:
            tracks.append({"type": "video", "name": "A-roll", "items": aroll_v})
        if self.brolls:
            tracks += lanes([clean_item(b) for b in self.brolls], "B-roll", "video")
        if voice_a:
            tracks.append({"type": "audio", "name": "Giọng đọc", "items": voice_a})
        tracks += lanes([clean_item(i) for i in self.images], "Đồ hoạ", "image")
        tracks += lanes([clean_item(t) for t in self.texts], "Chữ", "text")
        more, more_sfx = other_layouts(None, self.brolls)
        tracks += more
        tracks += sfx_lanes([clean_item(s) for s in self.sfxs] + more_sfx, "SFX")
        if self.bgm:
            tracks.append({"type": "audio", "name": "BGM", "music": True, "items": [self.bgm]})

        plan = {"canvas": [W, H], "grade": self.grade, "tracks": [tr for tr in tracks if tr["items"]]}
        if self.effects:
            plan["effects"] = self.effects
        if self.template:
            plan["template"] = self.template
        if self.font:
            plan["font"] = self.font
        return plan

    def finish(self, out_plan="../capcut/plan.json", audit=True, audit_opts=None):
        covers = [(b["at"], b["at"] + b["dur"]) for b in self.brolls]
        marks = [(b["at"], "B-roll cut") for b in self.brolls] + [
            (t["at"], f"text '{(t.get('text') or ''.join(r.get('text', '') for r in t.get('runs', [])))[:24]}'")
            for t in self.texts
        ]
        pause_audit(covers, marks)
        plan = self.to_plan()
        write_plan(plan, out_plan, audit=audit, audit_opts=audit_opts)
        report(
            f"{total():.2f}s | {len(AROLL)} voice cuts | {len(self.brolls)} B-roll | "
            f"{len(self.images)} images | {len(self.texts)} texts | {len(self.sfxs)} SFX -> {os.path.abspath(out_plan)}"
        )
        return plan
