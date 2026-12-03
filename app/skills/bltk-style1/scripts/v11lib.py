"""High-level builder for the V11.15 CapCut plan workflow (capcutMode: "plan").

Text system shared with bltk-style2 (BANLETAIKHO look):
  - "P" / "BB" / "M" : Montserrat Bold, always italic (lead lines, hero keywords, pills, 2-tier labels)
  - "JL"            : SVN-Justice League (big hook comparison words)
  - "NX"            : SVN-Nexa Rush Sans Black (subtitles, upright)
  - Colours: white #FFFFFF with a hard black shadow, red #FF3000 with a thin white outline,
    red #FF3000 pill (radius 0.2) with white text, subtitles white + #FFF089 key phrases on a 50% black box.
  - 100% native CapCut text layers using ONLY the system's existing #FF3000 pill (no dark tags, no glass PNGs).
  - Real-frame visual zoning (`scan_zones`), bounding-box `COLLISION` / `SAFE_ZONE` /
    `LOW_CONTRAST` / `PERSON_OVERLAP` / `IMBALANCED_PAIR` checks, and `variety()` audit.
"""
import json
import os
import subprocess
import sys

from PIL import Image, ImageFont

from scan_zones import analyze_crop, best_y_for

sys.stdout.reconfigure(encoding="utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.abspath(os.path.join(HERE, "..")).replace("\\", "/")
ASSETS_DIR = f"{SKILL_DIR}/assets"
TPL_PATH = f"{ASSETS_DIR}/tpl.json"
DEFAULT_LOGO = f"{ASSETS_DIR}/el/18e1335628e7e75dcaf1f3b52b62c093.png"
_ENV_SHARED = os.environ.get("SHARED_ASSETS_DIR", "").replace("\\", "/")
_REPO_SHARED = os.path.abspath(os.path.join(SKILL_DIR, "..", "..", "assets", "shared")).replace("\\", "/")
_APP_ASSETS = _ENV_SHARED if (_ENV_SHARED and os.path.isdir(_ENV_SHARED)) else _REPO_SHARED


def _resolve_asset(*rels):
    for rel in rels:
        for root in (ASSETS_DIR, _APP_ASSETS):
            if not root:
                continue
            cand = f"{root}/{rel}"
            if os.path.exists(cand):
                return cand
    return f"{_APP_ASSETS}/{rels[0]}"


# Same 4 author tracks as bltk-style2; "corporate" (89s) is the closest to V11.15's Upbeat Groovy Funk.
BGM = {
    "fashion": _resolve_asset("music/fashion_fun_funk.mp3", "music/bltk/fashion_fun_funk.mp3"),
    "corporate": _resolve_asset("music/upbeat_corporate_funk.mp3", "music/bltk/upbeat_corporate_funk.mp3"),
    "happy": _resolve_asset("music/happy_upbeat.mp3", "music/bltk/happy_upbeat.mp3"),
    "sunshine": _resolve_asset("music/sunshine_in_your_eyes.mp3", "music/bltk/sunshine_in_your_eyes.mp3"),
}
DEFAULT_BGM = BGM["corporate"]

W, H = 1080, 1920
TRACKING_DEFAULT = 0.0
RED = "#FF3000"
WHITE = "#FFFFFF"
HILITE = "#FFF089"
ITALIC_K = 0.1763  # tan(10 deg): CapCut italic slant
SUB_Y = 1560
SUB_MAX_WORDS = 10
SAFE_TOP = 210
SAFE_BOT = 1650
SAFE_RIGHT_X = 945
SAFE_RIGHT_Y = 880
SUB_MAX_W = 2 * (SAFE_RIGHT_X - W / 2) - 40  # widest subtitle line that stays clear of the right UI column
SFX_MAX_TAIL = 1.6  # seconds; longer SFX are trimmed with a fade-out so they never ride over the voice
SFX_TAIL_FADE = 0.45

WARN = []


def _find_font(candidates):
    dirs = [
        f"{ASSETS_DIR}/fonts",
        f"{_APP_ASSETS}/fonts",
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Windows\Fonts"),
        r"C:\Windows\Fonts",
        os.path.expanduser("~/Library/Fonts"),
        "/Library/Fonts",
    ]
    for cand in candidates:
        found = None
        if os.path.isabs(cand) and os.path.exists(cand):
            found = cand
        low = cand.lower()
        for d in dirs:
            if found or not d or not os.path.isdir(d):
                continue
            direct = os.path.join(d, cand)
            if os.path.exists(direct):
                found = direct
                break
            for entry in os.listdir(d):
                if entry.lower() == low:
                    found = os.path.join(d, entry)
                    break
        if found:
            norm = lambda n: "".join(ch for ch in os.path.basename(n).lower() if ch.isalnum())  # noqa: E731
            if norm(cand) != norm(candidates[0]):
                WARN.append(f"FONT FALLBACK: '{candidates[0]}' not installed, using '{os.path.basename(found)}' — install the brand font.")
            return found.replace("\\", "/")
    WARN.append(f"MISSING FONT: '{candidates[0]}' not found in {[d for d in dirs if d]} — install it before building.")
    return candidates[0]


FONTS = {
    "M": _find_font(["Montserrat-Bold.otf", "arialbd.ttf"]),
    "JL": _find_font(["SVN-Justice League.otf", "Montserrat-Bold.otf"]),
    "NX": _find_font(["SVN-Nexa Rush Sans Black.ttf", "Montserrat-Bold.otf"]),
}
FONTS["P"] = FONTS["M"]   # old role names kept so existing plan.py files still run
FONTS["BB"] = FONTS["M"]
_LH = {}


CAPCUT_LINE = 0.922  # CapCut renders every font with ascent+descent = 0.922 * size (measured against CapCut exports)


def _metric_lh(fp):
    """ascent + descent per em of the font file (~1.22 Montserrat, ~0.81 Justice League)."""
    if fp not in _LH:
        try:
            a, d = ImageFont.truetype(fp, 100).getmetrics()
            _LH[fp] = (a + d) / 100.0
        except OSError:
            _LH[fp] = 1.2
    return _LH[fp]


def _font_at(fp, size):
    """PIL font at the em size CapCut actually renders for plan `size`."""
    return ImageFont.truetype(fp, max(8.0, size * CAPCUT_LINE / _metric_lh(fp)))


def lh(font):
    """Rendered line height / size: the same for every font in CapCut."""
    return CAPCUT_LINE


def fit(text, font, size, max_w=940):
    """Largest size <= `size` whose widest line (italic slant included) fits in `max_w` px."""
    s = float(size)
    while s > 20:
        w, _, _ = _measure_runs([{"text": str(text), "size": s, "font": _font_path(font)}], font, s, italic=font != "NX")
        if w <= max_w:
            break
        s -= 2
    return round(s, 1)


def _resolve_sfx_dir():
    for d in (f"{ASSETS_DIR}/sfx", f"{_APP_ASSETS}/sfx/bltk", f"{_APP_ASSETS}/sfx"):
        if os.path.isdir(d) and os.listdir(d):
            return d
    return f"{_APP_ASSETS}/sfx/bltk"


_SFX_DIR = _resolve_sfx_dir()
# The BANLETAIKHO author's own sounds (same set as bltk-style2), keyed by purpose, with the author's volume.
_SFX = {
    # hook opening
    "BOXING_BELL": ("boxing_bell.mp3", 0.50), "FIRE_WHOOSH": ("fire_whoosh.mp3", 0.48), "RISER": ("riser.mp3", 0.36),
    "DING": ("ding.mp3", 0.78), "QUESTION": ("question.mp3", 0.35),
    # cuts & transitions
    "CLICK": ("click.mp3", 0.55), "KASHA": ("kasha.mp3", 0.80), "SWIPE": ("swipe.mp3", 0.80),
    "GLITCH": ("glitch.mp3", 0.60), "PAPER": ("paper.mp3", 1.0), "SLIDE": ("slide.mp3", 1.0),
    # keyword / product reveal
    "TING": ("ting.mp3", 0.60), "KIRATSU": ("kiratsu.mp3", 0.55), "KIRARIN": ("kirarin2.mp3", 0.45),
    "KIRARIN5": ("kirarin5.mp3", 0.42), "GLITTER": ("glitter.mp3", 0.55), "TWINKLE": ("twinkle.mp3", 0.36),
    "TAP": ("tap.mp3", 1.6), "BULB": ("bulb.mp3", 0.50),
    # confirmation
    "CORRECT": ("correct.mp3", 0.85), "JINGLE": ("jingle.mp3", 0.60), "CORRECT2": ("correct_wrong.mp3", 0.45),
    # mistake / warning
    "BONK": ("bonk.mp3", 0.90), "CARTOON": ("cartoon_a.mp3", 0.65), "CARTOON2": ("cartoon_b.mp3", 0.70),
    "CARTOON3": ("cartoon_c.mp3", 0.80),
    # price / promo
    "CASH": ("cash.mp3", 1.0), "WOW": ("wow.mp3", 0.60),
}
# Old V11.15 keys -> nearest sound of the new set, so older plan.py files keep working.
SFX_ALIAS = {"WOOSH": "SWIPE", "WHOOSH_LONG": "FIRE_WHOOSH", "ZOOM": "SWIPE", "POP1": "KIRATSU", "POP2": "KIRATSU",
             "POP3": "KIRATSU", "POP4": "TAP", "SCAN": "KASHA", "PENCIL": "PAPER", "WRONG": "BONK", "RIGHT": "CORRECT",
             "TADA": "CORRECT", "TYPE": "CLICK", "REMEMBER": "BULB", "BELL": "DING", "BALL": "BONK"}
S = {k: f"{_SFX_DIR}/{f}" for k, (f, _) in _SFX.items() if os.path.exists(f"{_SFX_DIR}/{f}")}
S.update({old: S[new] for old, new in SFX_ALIAS.items() if new in S})
SFX_VOL = {k: v for k, (_, v) in _SFX.items()}
SFX_VOL.update({old: SFX_VOL[new] for old, new in SFX_ALIAS.items()})

# ---------------- animations & transitions (bltk-style2 set, assets/tpl.json) ----------------
ANIMS = ("Mini Zoom", "Showing Right", "Showing Up", "Fade In", "Glitch", "Enlarge Letters")
ANIM_ALIAS = {
    "Thu phóng nhỏ": "Mini Zoom", "Mờ hiện ra": "Fade In", "Rõ dần": "Fade In", "Hiện sang phải": "Showing Right",
    "Tiếp xúc bên phải": "Showing Right", "Rebote a la izquierda": "Showing Right", "Lên trên": "Showing Up",
    "Trượt lên": "Showing Up", "Deslizar hacia arriba": "Showing Up", "Cartel publicitario hacia arriba": "Showing Up",
    "Rung": "Enlarge Letters", "Gõ con trỏ": "Glitch",
}
TRANSITION_DUR = {"Glare II": 0.47, "Comparison II": 0.67, "Corner Tear": 0.73, "Color Glitch": 0.47,
                  "Right Flip": 0.7, "Snapshot": 0.8, "Blissful Flare": 0.8, "Blown Smoke": 0.87, "Delay Zoom": 0.4}
# Sound that leads each transition (key, seconds before the cut), as in the reference projects.
TRANSITION_SFX = {
    "Glare II": ("KASHA", 0.23), "Corner Tear": ("PAPER", 0.30), "Blown Smoke": ("SWIPE", 0.33),
    "Right Flip": ("SWIPE", 0.25), "Color Glitch": ("GLITCH", 0.20), "Snapshot": ("KASHA", 0.10),
    "Comparison II": ("KIRATSU", 0.0), "Blissful Flare": ("KIRARIN", 0.20), "Delay Zoom": ("SWIPE", 0.25),
}
TRANS_ALIAS = {"Chói lòa 2": "Glare II", "Sóng cuộn": "Right Flip", "Sóng bên trái": "Corner Tear",
               "Hút vào": "Delay Zoom", "Kéo vào": "Delay Zoom"}
_PUSH_CYCLE = ["out", None, "out", "in", None, "out", None]


def _anim(name):
    if not name:
        return name
    name = ANIM_ALIAS.get(name, name)
    if name not in ANIMS:
        WARN.append(f"OFF-STYLE ANIM '{name}' — use one of {list(ANIMS)}.")
        return "Mini Zoom"
    return name


def _transition(name, cut_t):
    """Resolve a transition name to {name, dur} and place its lead SFX before the cut."""
    if isinstance(name, dict):
        name = name.get("name")
    name = TRANS_ALIAS.get(name, name)
    if name not in TRANSITION_DUR:
        WARN.append(f"UNKNOWN TRANSITION '{name}' — use one of {sorted(TRANSITION_DUR)}.")
        return None
    snd, lead = TRANSITION_SFX[name]
    add_sfx(cut_t - lead, snd)
    return {"name": name, "dur": TRANSITION_DUR[name]}

CLIPS = json.load(open("clips.json", encoding="utf-8")) if os.path.exists("clips.json") else []
AROLL, BROLL, IMAGES, TEXTS, SFXS = [], [], [], [], []
MUSIC = {}
_DUR_CACHE = {}
_POP_IDX = [0]
_BROLL_PUSH_IDX = [0]
_GROUP_IDX = [0]


def _next_group():
    _GROUP_IDX[0] += 1
    return f"grp_{_GROUP_IDX[0]}"


def _font_path(f):
    return FONTS.get(f, str(f)).replace("\\", "/")


def _probe_dur(path):
    if path in _DUR_CACHE:
        return _DUR_CACHE[path]
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        capture_output=True, text=True,
    )
    try:
        dur = float((res.stdout or "").strip())
    except ValueError:
        dur = 0.5
    _DUR_CACHE[path] = dur
    return dur


def _source_of(raw):
    for c in CLIPS:
        if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3:
            return c["path"].replace("\\", "/"), max(0.0, c["src"] + raw - c["offset"])
    raise SystemExit(f"Raw time {raw:.3f}s is outside clips.json.")


def _is_voice(raw):
    """True when raw second `raw` falls in a voice-over file (clips.json "voice": audio only, no picture)."""
    return any(c.get("voice") and c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3 for c in CLIPS)


def C(name, sec):
    """Raw timeline clock (matching audio.wav / transcript.json) for `sec` inside clip `name`."""
    c = next((c for c in CLIPS if c["name"] == name or os.path.basename(c["path"]) == name), None)
    if c is None:
        raise SystemExit(f"No clip named {name}: {[c['name'] for c in CLIPS]}")
    return c["offset"] + sec - c["src"]


def T(raw):
    """Map a raw second to the edited timeline second (raises if the raw time was cut out)."""
    for p in AROLL:
        if p["a"] - 1e-3 <= raw <= p["b"] + 1e-3 and not p["opts"].get("mute"):
            return round(p["t"] + raw - p["a"], 4)
    raise SystemExit(f"Raw {raw:.3f}s is not in kept AROLL.")


def total():
    return round(AROLL[-1]["t"] + AROLL[-1]["d"], 4) if AROLL else 0.0


def best_y(file_or_t, sec=None, region="above_head"):
    """Find the cleanest vertical center `y` (px) on the real frame at `(file, sec)` or timeline second `t`."""
    if isinstance(file_or_t, (int, float)):
        t = float(file_or_t)
        br = next((b for b in BROLL if b["at"] <= t <= b["at"] + b["dur"]), None)
        if br:
            path, s = br["file"], br["from"] + (t - br["at"])
            with_mot = False
        else:
            ar = next((a for a in AROLL if a["t"] <= t <= a["t"] + a["d"] and not a["voice"]), None)
            if not ar:
                return 480
            path, s = _source_of(ar["a"] + (t - ar["t"]))
            with_mot = True
    else:
        path = file_or_t
        s = float(sec or 0.5)
        with_mot = True
    cy, _ = best_y_for(path, s, region=region, with_motion=with_mot)
    return cy


def snap_zoom(dur, peak=1.16, in_t=0.28, hold_to=None, mid=1.05, out_t=0.28, end_scale=None):
    """Build multi-point snap-zoom keyframes for A-roll hook or CTA segments."""
    dur = round(dur, 4)
    in_t = min(in_t, dur * 0.4)
    pts = [(0.0, 1.0), (round(in_t, 3), peak)]
    if hold_to is not None and hold_to > in_t + 0.1 and hold_to + out_t < dur - 0.15:
        pts.append((round(hold_to, 3), peak))
        pts.append((round(hold_to + out_t, 3), mid))
        if end_scale is not None:
            pts.append((round(max(hold_to + out_t + 0.05, dur - out_t), 3), mid))
            pts.append((dur, end_scale))
        else:
            pts.append((dur, mid))
    else:
        pts.append((dur, end_scale if end_scale is not None else peak))
    return pts


def push_zoom(dur, direction="out", amount=1.11):
    """bltk-style2 speaker framing: one slow linear zoom over the whole segment (out: 1.11 -> 1.0, in: 1.0 -> 1.11)."""
    dur = round(dur, 4)
    return [(0.0, amount), (dur, 1.0)] if direction == "out" else [(0.0, 1.0), (dur, amount)]


def set_aroll(rows):
    """Define A-roll cuts: (raw_start, raw_end[, zoom_pts[, opts_dict]]). opts may hold transition="Glare II"."""
    t = 0.0
    for row in rows:
        a, b = float(row[0]), float(row[1])
        zoom = row[2] if len(row) > 2 else None
        opts = dict(row[3]) if len(row) > 3 and row[3] else {}
        d = round(b - a, 4)
        voice = _is_voice(a)
        if voice and (zoom or opts.get("transition")):
            WARN.append(f"VOICE ROW at raw {a:.2f}s: zoom/transition only work on A-roll on camera — put them on the broll() shots covering it.")
            zoom = None
            opts.pop("transition", None)
        if opts.get("transition"):  # plays at the END of this cut (CapCut stores it on the left clip)
            tr = _transition(opts["transition"], t + d)
            if tr:
                opts["transition"] = tr
            else:
                opts.pop("transition")
        AROLL.append(dict(a=a, b=b, t=round(t, 4), d=d, zoom=zoom, opts=opts, voice=voice))
        t += d


def broll(file, src, a, b, push="auto", zoom=1.0, ox=0.0, oy=0.0, transition=None, amount=1.10, zoom_lens=False, speed=None):
    """Add a B-roll shot over [a, b] (1.0-2.5 s) with the bltk-style2 motion.

    push="auto": about half the shots move — mostly a slow zoom-OUT `amount` -> 1.0, sometimes a zoom-in,
    the rest stay handheld. Force with "out" / "in" / None, or a (start, end) tuple.
    zoom_lens=True: snappy punch for 0.6-0.9 s montage shots.
    transition: plays at the END of this shot into the next adjacent B-roll shot (CapCut keeps it on the left
    clip); its lead SFX is added automatically before that cut.
    """
    path = file.replace("\\", "/")
    if not os.path.exists(path):
        WARN.append(f"MISSING BROLL: {path}")
    if push == "auto":
        push = _PUSH_CYCLE[_BROLL_PUSH_IDX[0] % len(_PUSH_CYCLE)]
        _BROLL_PUSH_IDX[0] += 1
    if push == "out":
        push = (amount, 1.0)
    elif push == "in":
        push = (1.0, amount)
    dur = round(b - a, 4)
    kf = {}
    if zoom_lens:
        kf["scale"] = [[0.0, zoom], [round(min(0.12, dur * 0.2), 3), round(1.08 * zoom, 3)],
                       [round(min(0.3, dur * 0.45), 3), round(1.03 * zoom, 3)], [dur, round(1.05 * zoom, 3)]]
    elif push:
        kf["scale"] = [[0.0, round(push[0] * zoom, 3)], [dur, round(push[1] * zoom, 3)]]
    item = {
        "file": path,
        "at": round(a, 4),
        "dur": dur,
        "from": round(src, 4),
        "volume": 0.0,
    }
    if kf:
        item["keyframes"] = kf
    elif zoom != 1.0:
        item["scale"] = round(zoom, 3)
    if ox or oy:
        item["x"] = round(W / 2 + ox * (W / 2), 1)
        item["y"] = round(H / 2 - oy * (H / 2), 1)
    if speed and abs(speed - 1.0) > 1e-3:
        item["speed"] = float(speed)
    if transition:
        tr = _transition(transition, b)  # plays at the END of this shot, into the next one on the B-roll track
        if tr:
            item["transition"] = tr
    BROLL.append(item)
    return item


def _measure_runs(runs, default_font, default_size, tracking=TRACKING_DEFAULT, italic=False):
    """Measure pixel width and max font size across multi-line runs."""
    lines = [[]]
    for r in runs:
        txt = r.get("text", "")
        sz = float(r.get("size") or default_size)
        fp = _font_path(r.get("font") or default_font)
        parts = txt.split("\n")
        for idx, part in enumerate(parts):
            if idx:
                lines.append([])
            if part:
                lines[-1].append((part, sz, fp))
    max_w = 0.0
    max_sz = float(default_size)
    for ln in lines:
        w = 0.0
        for part, sz, fp in ln:
            max_sz = max(max_sz, sz)
            try:
                f = _font_at(fp, sz)
                w += f.getlength(part) + tracking * sz * max(0, len(part) - 1)
            except OSError:
                w += len(part) * sz * 0.55
        if italic and ln:
            w += ITALIC_K * max(q[1] for q in ln)
        max_w = max(max_w, w)
    return max_w, max_sz, len(lines)


def stack_gap(size_a, size_b, margin=10, font_a="M", font_b="M"):
    """Centre-to-centre distance (px) so two stacked lines never touch (room for Vietnamese stacked accents)."""
    return round(0.5 * lh(font_a) * size_a + 0.5 * lh(font_b) * size_b + margin)


def _wrap_two_lines(text, font, size, max_w):
    """Split `text` into 2 balanced lines when it is wider than `max_w`. Returns (text, widest_line_px)."""
    full, _, _ = _measure_runs([{"text": text, "size": size, "font": font}], font, size)
    words = text.split()
    if full <= max_w or len(words) < 2:
        return text, full
    best = None
    for i in range(1, len(words)):
        l1, l2 = " ".join(words[:i]), " ".join(words[i:])
        w1, _, _ = _measure_runs([{"text": l1, "size": size, "font": font}], font, size)
        w2, _, _ = _measure_runs([{"text": l2, "size": size, "font": font}], font, size)
        cand = (max(w1, w2), f"{l1}\n{l2}")
        if best is None or cand[0] < best[0]:
            best = cand
    return best[1], best[0]


def runs_text(*parts):
    """Build multi-style `runs` inside one text layer (M / JL / NX), e.g. ('chỉ từ ', 52, 'M', '#FFFFFF')."""
    out = []
    for p in parts:
        txt, sz = p[0], p[1]
        fp = _font_path(p[2] if len(p) > 2 else "P")
        col = p[3] if len(p) > 3 else "#FFFFFF"
        out.append({"text": str(txt), "size": sz, "font": fp, "color": col})
    return out


def title(
    text,
    a,
    b,
    x=540,
    y=520,
    font="P",
    size=72,
    color="#FFFFFF",
    anim="Mini Zoom",
    out=None,
    loop=None,
    stroke=0.06,
    shadow=0.75,
    tracking=TRACKING_DEFAULT,
    bg=None,
    align="center",
    sfx=None,
    pop=False,
    kind="title",
    _group=None,
    italic=None,
):
    """Add a native CapCut text layer (string or `runs` list) with width checks and optional pop keyframe.

    Look (bltk-style2 text system): red text gets a thin white outline and no shadow, white text a hard
    black shadow and no outline, boxed text neither. Montserrat / Justice League are italic, Nexa Rush upright.
    """
    fp = _font_path(font)
    if italic is None:
        italic = fp != FONTS["NX"]
    if str(color).upper() == "#B83A1B":  # the old dark-red variant is no longer in the palette
        color = RED
    if bg:
        stroke = None
        shadow = False
    elif str(color).upper() == RED:
        stroke = {"color": WHITE, "width": 0.03 if fp == FONTS["JL"] else 0.04}
        shadow = False
    elif str(color).upper() == WHITE and kind != "subtitle":
        stroke = None
        shadow = 0.9
    runs = text if isinstance(text, list) else [{"text": str(text), "color": color, "size": size, "font": fp}]
    for r in runs:
        if "font" in r:
            r["font"] = _font_path(r["font"])
    wid, max_sz, n_lines = _measure_runs(runs, fp, size, tracking, italic=italic)
    label = "".join(r.get("text", "") for r in runs).replace("\n", " | ")
    if align == "center" and (x - wid / 2 < 12 or x + wid / 2 > W - 12):
        WARN.append(f"TOO WIDE ({wid:.0f}px at x={x}): {label}")
    if b <= a:
        WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {label}")

    dur = round(b - a, 4)
    item = {
        "at": round(a, 4),
        "dur": dur,
        "x": round(x, 1),
        "y": round(y, 1),
        "size": round(max_sz, 1),
        "color": color,
        "font": fp,
        "align": align,
        "tracking": tracking,
        "_kind": kind,
        "_wid": wid,
        "_nlines": n_lines,
        "_label": label,
        "_group": _group,
        "_has_bg": bool(bg),
        "_lh": lh(fp),
        "italic": bool(italic),
    }
    if isinstance(text, list):
        item["runs"] = runs
    else:
        item["text"] = str(text)
    if bg:
        item["bg"] = bg
    if stroke:
        item["stroke"] = stroke if isinstance(stroke, dict) else {"color": "#1A1A1A", "width": float(stroke)}
    if shadow is not False and shadow is not None:
        item["shadow"] = shadow
    elif shadow is False:
        item["shadow"] = False
    if anim:
        item["in"] = _anim(anim)
    if out:
        item["out"] = _anim(out)
    if loop:
        item["loop"] = _anim(loop)
    if pop:
        item["keyframes"] = {
            "scale": [[0.0, 0.88], [round(min(0.18, dur * 0.35), 3), 1.03], [round(min(0.30, dur * 0.6), 3), 1.0]],
        }

    TEXTS.append(item)
    if sfx:
        add_sfx(a, sfx)
    return item


def sub(a, b, text, y=SUB_Y, size=44, hi=()):
    """Bottom subtitle: Nexa Rush Black, white, `hi` phrases painted #FFF089, 50% black box. Auto-wraps to 2 balanced lines."""
    words = len(text.split())
    if words > SUB_MAX_WORDS:
        WARN.append(f"LONG SUB ({words} words): {text}")
    wrapped, widest = _wrap_two_lines(text, FONTS["NX"], size, SUB_MAX_W)
    if widest > SUB_MAX_W:
        WARN.append(f"LONG SUB ({widest:.0f}px > {SUB_MAX_W:.0f}px even on 2 lines): {text} — split the sentence into 2 subs.")
    if "\n" in wrapped and y + size * 1.18 + 9 > SAFE_BOT:
        y = SAFE_BOT - size * 1.18 - 9
    low = wrapped.replace("\n", " ").lower()
    spans = []
    for h in hi:
        j = low.find(h.lower())
        if j < 0:
            WARN.append(f"HILITE NOT FOUND '{h}' in sub '{text}'")
        else:
            spans.append((j, j + len(h)))
    content = wrapped
    if spans:
        content, i = [], 0
        for s0, s1 in sorted(spans):
            if s0 > i:
                content.append({"text": wrapped[i:s0], "color": WHITE, "size": size, "font": FONTS["NX"]})
            content.append({"text": wrapped[s0:s1], "color": HILITE, "size": size, "font": FONTS["NX"]})
            i = s1
        if i < len(wrapped):
            content.append({"text": wrapped[i:], "color": WHITE, "size": size, "font": FONTS["NX"]})
    return title(
        content,
        a,
        b,
        x=W / 2,
        y=y,
        font="NX",
        size=size,
        color=WHITE,
        anim=None,
        stroke=None,
        shadow=False,
        bg={"color": "#000000", "alpha": 0.5, "radius": 0.2},
        kind="subtitle",
        italic=False,
    )


def pair(
    top_text,
    bot_text,
    a,
    b,
    x=540,
    y_top=490,
    y_bot=None,
    stagger=0.0,
    top_font="M",
    top_size=60,
    top_color="#FFFFFF",
    top_anim="Mini Zoom",
    bot_font="M",
    bot_size=88,
    bot_color="#FF3000",
    bot_anim="Mini Zoom",
    top_sfx=None,
    bot_sfx=None,
    bot_pop=False,
    stroke=0.07,
    shadow=0.85,
):
    """2-line pair: white italic lead + red #FF3000 keyword, both in together with Mini Zoom (bltk-style2 timing).

    `y_bot=None` places the second line `stack_gap(top_size, bot_size)` below the first (490 -> ~594 by default).
    """
    top_size = fit(top_text, top_font, top_size, 940)
    bot_size = fit(bot_text, bot_font, bot_size, 940)
    if y_bot is None:
        y_bot = y_top + stack_gap(top_size, bot_size, font_a=top_font, font_b=bot_font)
    grp = _next_group()
    t1 = title(top_text, a, b, x=x, y=y_top, font=top_font, size=top_size, color=top_color, anim=top_anim, stroke=stroke, shadow=shadow, sfx=top_sfx, _group=grp)
    b_start = min(a + stagger, b - 0.35)
    t2 = title(bot_text, b_start, b, x=x, y=y_bot, font=bot_font, size=bot_size, color=bot_color, anim=bot_anim, stroke=stroke, shadow=shadow, sfx=bot_sfx, pop=bot_pop, _group=grp)
    return t1, t2


def pill(
    text,
    a,
    b,
    x,
    y,
    size=52,
    font="M",
    color="#FFFFFF",
    anim="Mini Zoom",
    loop=None,
    sfx=None,
    pop=False,
    _group=None,
):
    """Native V11.15 #FF3000 brand pill (the single box style of the system, 100% consistent with 2-tier CTA)."""
    if sfx is None:
        sfx = "KIRATSU"  # the author's sound for successive list items
        _POP_IDX[0] += 1
    return title(
        text,
        a,
        b,
        x=x,
        y=y,
        font=font,
        size=size,
        color=color,
        anim=anim,
        loop=loop,
        bg={"color": "#ff3000", "alpha": 1.0, "radius": 0.2},
        stroke=None,
        shadow=False,
        sfx=sfx,
        pop=pop,
        _group=_group,
    )


def label_2tier(
    top_text,
    red_text,
    a,
    b,
    x=540,
    y_top=1470,
    y_red=1575,
    size=48,
    stagger=0.0,
    top_anim="Mini Zoom",
    red_anim="Mini Zoom",
    red_loop=None,
    top_sfx=None,
    red_sfx="TING",
):
    """Native V11.15 2-tier label: clean white UTM Bebas on top + #FF3000 red pill below."""
    grp = _next_group()
    size = min(fit(top_text, "M", size, 760), fit(red_text, "M", size, 720))
    t1 = title(top_text, a, b, x=x, y=y_top, font="M", size=size, color="#FFFFFF", anim=top_anim, sfx=top_sfx, _group=grp)
    r_start = min(a + stagger, b - 0.35)
    t2 = pill(red_text, r_start, b, x=x, y=y_red, size=size, anim=red_anim, loop=red_loop, sfx=red_sfx, _group=grp)
    return t1, t2


def compare_hook(
    lead_text,
    left_text,
    mid_text,
    right_text,
    t_lead,
    t_left,
    t_mid,
    t_right,
    end_t,
    y_center=None,
    mode="vertical",
):
    """Smart comparison hook placed cleanly above the speaker's head (no stickers/emoji).

    mode="vertical" (default, recommended for 9:16): 3-tier center-aligned vertical stack
      auto-placed in the cleanest dark pocket above the speaker's head.
    mode="columns": symmetrical 2-column #FF3000 pills (use only when both options are short & balanced).
    """
    if y_center is None:
        if AROLL:
            t_mid_hook = (t_lead + t_left) * 0.5
            vp, vs, _ = _visible_source_at(t_mid_hook)
            base_y = best_y(t_mid_hook, region="above_head")
            if vp and os.path.exists(vp):
                cands = sorted({max(460, min(565, int(base_y))), 520, 555})
                scored = []
                for cy in cands:
                    st = analyze_crop(vp, vs, 280, cy - 170, 800, cy + 150)
                    if st and _person_share(st) < 0.08:
                        scored.append((st["bright_pct"] * 120.0 + st["luma"] * 0.4, cy))
                y_center = min(scored)[1] if scored else max(480, min(565, int(base_y)))
            else:
                y_center = max(420, min(585, int(base_y)))
        else:
            y_center = 520
    y_center = max(400, min(600, int(y_center)))
    grp = _next_group()

    if mode == "columns":
        title(lead_text, t_lead, t_left, x=540, y=y_center, font="M", size=fit(lead_text, "M", 60), color="#FFFFFF", anim="Mini Zoom", sfx="FIRE_WHOOSH", _group=grp)
        pill(left_text, t_left, end_t, x=265, y=y_center, size=fit(left_text, "M", 48, 380), sfx="TING")
        title(mid_text, t_mid, end_t, x=540, y=y_center, font="M", size=52, color="#FFFFFF", anim="Mini Zoom", _group=grp)
        pill(right_text, t_right, end_t, x=815, y=y_center, size=fit(right_text, "M", 48, 380), sfx="KIRATSU")
        add_sfx(0.0, "BOXING_BELL")
        return

    title(lead_text, t_lead, t_left, x=540, y=y_center, font="M", size=fit(lead_text, "M", 62), color="#FFFFFF", anim="Mini Zoom", sfx="FIRE_WHOOSH", _group=grp)
    add_sfx(0.0, "BOXING_BELL")
    m_size = 54
    r_clean = right_text.replace("\n", " ") if len(right_text.replace("\n", " ")) <= 18 else right_text
    l_size = fit(left_text, "JL", 150, 900)
    r_size = fit(r_clean, "JL", 120 if len(r_clean) <= 18 else 92, 900)
    r_lines = r_clean.count("\n") + 1
    y1 = y_center - stack_gap(l_size, m_size, font_a="JL")
    y3 = y_center + stack_gap(m_size, r_size * r_lines, font_b="JL")
    title(left_text, t_left, end_t, x=540, y=y1, font="JL", size=l_size, color="#FF3000", anim="Mini Zoom", sfx="TING", _group=grp)
    title(mid_text, t_mid, end_t, x=540, y=y_center, font="M", size=m_size, color="#FFFFFF", anim="Mini Zoom", _group=grp)
    title(r_clean, t_right, end_t, x=540, y=y3, font="JL", size=r_size, color="#FFFFFF", anim="Mini Zoom", sfx="KIRATSU", _group=grp)


def logo(path=None, a=0.0, b=None, x=110, y=240, width=92, fade=True):
    """Add the brand logo PNG in top-left safe margin (only for matching brand orders)."""
    lp = (path or DEFAULT_LOGO).replace("\\", "/")
    if not os.path.exists(lp):
        WARN.append(f"MISSING LOGO: {lp}")
    h = width
    if os.path.exists(lp):
        iw, ih = Image.open(lp).size
        h = width * ih / max(1, iw)
    end_t = total() if b is None else b
    dur = round(end_t - a, 4)
    item = {"file": lp, "at": round(a, 4), "dur": dur, "x": round(x, 1), "y": round(y, 1), "width": round(width, 1), "_kind": "logo", "_h": h}
    if fade:
        item["keyframes"] = {"opacity": [[0.0, 0.0], [round(min(0.25, dur * 0.3), 3), 1.0]]}
    IMAGES.append(item)
    return item


def add_sfx(t, name_or_path, vol=None, dur=None, full=True):
    """Place an SFX at `t` with its natural tail (the author lets sounds ring) at the author's volume (`SFX_VOL`).

    Keys: see `S` / references/style.md. Pass `dur` to cut a long sound short (it then fades out).
    The same sound asked twice within 0.12 s (e.g. by a template and a transition) is placed once.
    """
    path = S.get(name_or_path, name_or_path).replace("\\", "/")
    if not os.path.exists(path):
        raise SystemExit(f"Unknown or missing SFX {name_or_path}. Available keys: {sorted(S)}")
    t = max(0.0, t)
    dup = next((x for x in SFXS if x["file"] == path and abs(x["at"] - t) < 0.12), None)
    if dup:
        return dup
    if vol is None:
        vol = SFX_VOL.get(name_or_path, 0.6)
    nat_dur = _probe_dur(path)
    want = nat_dur if dur is None else min(dur, nat_dur)
    use_dur = round(max(0.05, min(want, nat_dur)), 3)
    item = {"file": path, "at": round(t, 4), "dur": use_dur, "volume": float(vol), "_nat": nat_dur}
    if use_dur < nat_dur - 0.05:
        item["fadeOut"] = round(min(SFX_TAIL_FADE, use_dur * 0.5), 3)
    SFXS.append(item)


def prelap_sfx(cut_t, name="SWIPE", lead=0.25, vol=None):
    """Place a whoosh slightly BEFORE a cut to lead the viewer's ear into it (author: 0.13-0.33 s early)."""
    add_sfx(max(0.0, cut_t - lead), name, vol=vol)


def cut_click(cut_t, lead=0.13):
    """Camera-shutter click 0.13 s before a plain cut (the author's most used sound)."""
    add_sfx(max(0.0, cut_t - lead), "CLICK")


def music(src=0.0, end=None, vol=0.18, fade_in=0.3, fade_out=0.8, path=None, name="corporate"):
    """Set background music: one of the BGM keys (default "corporate"), or an explicit path."""
    resolved = (path or BGM.get(name, name)).replace("\\", "/")
    if not os.path.exists(resolved):
        WARN.append(f"MISSING BGM: {resolved}")
    avail = _probe_dur(resolved)
    end_t = total() if end is None else float(end)
    if avail > 1.0 and src + end_t > avail:
        if end_t > avail:
            WARN.append(f"BGM TOO SHORT ({avail:.1f}s < video {end_t:.1f}s): music stops early — pick a longer track (BGM keys {sorted(BGM)}) or add a 2nd music() item.")
            src = 0.0
        else:
            src = max(0.0, avail - end_t)
    MUSIC.update({"file": resolved, "at": 0.0, "dur": round(end_t, 4), "from": round(src, 4), "volume": float(vol), "fadeIn": fade_in, "fadeOut": fade_out})


def _pack_lanes(items, prefix):
    lanes = []
    for it in sorted(items, key=lambda x: x["at"]):
        placed = False
        for lane in lanes:
            last = lane[-1]
            if last["at"] + last["dur"] <= it["at"] + 0.001:
                lane.append(it)
                placed = True
                break
        if not placed:
            lanes.append([it])
    return [{"type": None, "name": f"{prefix}-{i + 1}" if len(lanes) > 1 else prefix, "items": ln} for i, ln in enumerate(lanes)]


def _is_aroll_covered(ar):
    s0, s1 = ar["t"] + 0.02, ar["t"] + ar["d"] - 0.02
    spans = sorted((max(s0, b["at"]), min(s1, b["at"] + b["dur"])) for b in BROLL if b["at"] < s1 and b["at"] + b["dur"] > s0)
    cur = s0
    for a, b in spans:
        if a > cur + 0.05:
            return False
        cur = max(cur, b)
    return cur >= s1 - 0.05


def _bbox_of_text(t):
    bw = max(40.0, t["_wid"] + (28.0 if t.get("_has_bg") else 12.0))
    bh = max(30.0, t["size"] * t.get("_nlines", 1) * t.get("_lh", 1.2) + (18.0 if t.get("_has_bg") else 4.0))
    if t.get("align", "center") == "left":
        x0, x1 = t["x"], t["x"] + bw
    elif t.get("align", "center") == "right":
        x0, x1 = t["x"] - bw, t["x"]
    else:
        x0, x1 = t["x"] - bw / 2, t["x"] + bw / 2
    return (x0, t["y"] - bh / 2, x1, t["y"] + bh / 2)


def _bbox_of_image(im):
    w = float(im.get("width", 100))
    h = float(im.get("_h", w))
    return (im["x"] - w / 2, im["y"] - h / 2, im["x"] + w / 2, im["y"] + h / 2)


def _boxes_collide(b1, b2, pad=18.0):
    return not (b1[2] + pad <= b2[0] or b2[2] + pad <= b1[0] or b1[3] + pad <= b2[1] or b2[3] + pad <= b1[1])


def _person_share(stats):
    """Share of a crop covered by the speaker: face-based when a detector exists, else a strict skin fallback."""
    if stats.get("person_pct") is not None:
        return stats["person_pct"]
    # No face detected: wood / cotto tiles / beige marble fall in the skin range, so only very skin-heavy crops count.
    return stats["skin_pct"] if stats["skin_pct"] > 0.30 else 0.0


def _visible_source_at(t_sec):
    """Return (video_path, source_sec, is_aroll) visible on screen at timeline `t_sec`."""
    br = next((b for b in BROLL if b["at"] <= t_sec < b["at"] + b["dur"]), None)
    if br:
        return br["file"], br["from"] + (t_sec - br["at"]), False
    ar = next((a for a in AROLL if a["t"] <= t_sec < a["t"] + a["d"] and not a["voice"]), None)
    if ar:
        p, src = _source_of(ar["a"] + (t_sec - ar["t"]))
        return p, src, True
    return None, 0.0, False


def _audit_visual_layout():
    """Check bounding-box collisions, platform safe-zones, imbalanced comparisons, and real-frame contrast/person overlap."""
    boxes = []
    for t in TEXTS:
        boxes.append({
            "kind": t.get("_kind", "title"),
            "label": t["_label"],
            "a": t["at"],
            "b": t["at"] + t["dur"],
            "box": _bbox_of_text(t),
            "group": t.get("_group"),
            "has_bg": t.get("_has_bg"),
            "color": t.get("color", "#FFFFFF"),
        })
    for im in IMAGES:
        boxes.append({
            "kind": im.get("_kind", "overlay"),
            "label": os.path.basename(im["file"]),
            "a": im["at"],
            "b": im["at"] + im["dur"],
            "box": _bbox_of_image(im),
            "group": im.get("_group"),
            "has_bg": True,
            "color": None,
        })

    for idx, it in enumerate(boxes):
        x0, y0, x1, y1 = it["box"]
        if it["kind"] != "logo":
            if y0 < SAFE_TOP:
                WARN.append(f"SAFE_ZONE TOP (y0={y0:.0f} < {SAFE_TOP}) at {it['a']:.2f}s: {it['label']}")
            if y1 > SAFE_BOT:
                WARN.append(f"SAFE_ZONE BOT (y1={y1:.0f} > {SAFE_BOT}) at {it['a']:.2f}s: {it['label']}")
            if x1 > SAFE_RIGHT_X and y1 > SAFE_RIGHT_Y:
                WARN.append(f"SAFE_ZONE RIGHT-UI (x1={x1:.0f}, y1={y1:.0f}) at {it['a']:.2f}s: {it['label']}")

        for other in boxes[idx + 1:]:
            if min(it["b"], other["b"]) - max(it["a"], other["a"]) <= 0.05:
                continue
            if it["group"] and it["group"] == other["group"]:
                # Lines of one pair/hook/label are meant to sit close, but must not touch.
                if _boxes_collide(it["box"], other["box"], pad=0.0):
                    WARN.append(f"TIGHT STACK at {max(it['a'], other['a']):.2f}s: '{it['label']}' <-> '{other['label']}' — use stack_gap(size_a, size_b) for the y spacing.")
                continue
            if _boxes_collide(it["box"], other["box"], pad=16.0):
                WARN.append(f"COLLISION at {max(it['a'], other['a']):.2f}s: '{it['label']}' <-> '{other['label']}'")

    titles = [t for t in TEXTS if t.get("_kind") != "subtitle"]
    for idx, p in enumerate(titles):
        for q in titles[idx + 1:]:
            if min(p["at"] + p["dur"], q["at"] + q["dur"]) - max(p["at"], q["at"]) <= 0.05:
                continue
            if abs(p["y"] - q["y"]) < 120 and abs(p["x"] - q["x"]) > 180:
                if p.get("_has_bg") and q.get("_has_bg"):
                    continue
                if p.get("_nlines", 1) != q.get("_nlines", 1):
                    WARN.append(f"IMBALANCED_PAIR at {p['at']:.2f}s: '{p['_label']}' ({p['_nlines']}L) vs '{q['_label']}' ({q['_nlines']}L) — stack vertically instead.")

    for it in boxes:
        if it["kind"] != "title" or it["has_bg"]:
            continue
        col = (it["color"] or "#FFFFFF").upper()
        is_light = col == "#FFFFFF"
        is_red = col in ("#FF3000", "#B83A1B")
        t_sample = min(it["a"] + 0.45, (it["a"] + it["b"]) * 0.5)
        vpath, vsec, is_ar = _visible_source_at(t_sample)
        if not vpath or not os.path.exists(vpath):
            continue
        x0, y0, x1, y1 = it["box"]
        stats = analyze_crop(vpath, vsec, x0, y0, x1, y1)
        if not stats:
            continue
        if is_light and (stats["luma"] > 165 or stats["bright_pct"] > 0.40):
            WARN.append(f"LOW_CONTRAST at {it['a']:.2f}s (luma={stats['luma']:.0f}, bright={stats['bright_pct']*100:.0f}%): '{it['label']}' — move to a darker y (best_y) or turn it into a #FF3000 pill().")
        if is_red and (stats["red_pct"] > 0.30 or (95 <= stats["luma"] <= 120 and stats["busy"] > 14)):
            WARN.append(f"LOW_CONTRAST RED at {it['a']:.2f}s (red={stats['red_pct']*100:.0f}%, luma={stats['luma']:.0f}): '{it['label']}' — red text on brick/wood/red background; move y (best_y) or switch this line to white.")
        share = _person_share(stats)
        if is_ar and y0 < 1360 and share > 0.10:
            WARN.append(f"PERSON_OVERLAP at {it['a']:.2f}s (speaker={share*100:.0f}%): '{it['label']}' — keep above speaker head.")


def variety():
    """Audit anti-mould rules (2-font discipline, layout variety, stagger, animation diversity, B-roll motion, SFX, visual layout)."""
    used_fonts = {os.path.basename(t["font"]) for t in TEXTS}
    for t in TEXTS:
        for r in t.get("runs", []):
            if r.get("font"):
                used_fonts.add(os.path.basename(r["font"]))
    allowed = {os.path.basename(FONTS[k]) for k in ("M", "JL", "NX")}
    if used_fonts - allowed:
        WARN.append(f"OFF-STYLE FONT {sorted(used_fonts - allowed)} — use M (Montserrat), JL (Justice League) or NX (Nexa Rush) only.")
    cols = {str(t.get("color", "")).upper() for t in TEXTS} | {str(r.get("color", "")).upper() for t in TEXTS for r in t.get("runs", [])}
    if cols - {WHITE, RED, HILITE}:
        WARN.append(f"OFF-PALETTE COLOR {sorted(cols - {WHITE, RED, HILITE})} — white, #FF3000 and #FFF089 only.")

    subs = sorted((t for t in TEXTS if t.get("_kind") == "subtitle"), key=lambda t: t["at"])
    for p, q in zip(subs, subs[1:]):
        if p["at"] + p["dur"] > q["at"] + 0.002:
            WARN.append(f"SUBS OVERLAP at {q['at']:.2f}s: {q['_label']}")

    titles = sorted((t for t in TEXTS if t.get("_kind") != "subtitle"), key=lambda t: t["at"])
    # (bltk-style2 motion: Mini Zoom on most titles and pairs that enter together are intended, so the
    #  old animation-variety / stagger / mould checks are gone.)

    for b in BROLL:
        if b["dur"] > 3.6:
            WARN.append(f"LONG SHOT {b['dur']:.2f}s at {b['at']:.2f}s — cut every 1.0-2.5 s; split it.")
    cuts = [x for x in AROLL[1:]] + BROLL
    n_tr = sum(1 for x in AROLL if x["opts"].get("transition")) + sum(1 for b in BROLL if b.get("transition"))
    if len(cuts) >= 4 and n_tr == 0:
        WARN.append("NO TRANSITION: put Glare II on every 3-5 cuts and one special transition per section.")
    elif cuts and n_tr > len(cuts) * 0.5:
        WARN.append(f"TOO MANY TRANSITIONS ({n_tr}/{len(cuts)} cuts) — keep most cuts hard (~25-35%).")

    for b in BROLL:
        if b.get("transition") and not any(abs(o["at"] - (b["at"] + b["dur"])) < 0.05 for o in BROLL if o is not b):
            WARN.append(f"TRANSITION GOES NOWHERE at {b['at'] + b['dur']:.2f}s: '{b['transition']['name']}' is on the last shot of a B-roll run "
                        "(transitions play at the END of the clip that holds them) — put it on the shot before the cut instead.")
    if AROLL and AROLL[-1]["opts"].get("transition"):
        WARN.append("TRANSITION GOES NOWHERE: the last A-roll cut has a transition but nothing follows it.")

    for idx, ar in enumerate(AROLL):
        if ar["voice"]:
            if not _is_aroll_covered(ar):
                WARN.append(f"NO PICTURE: voice-over #{idx} ({ar['t']:.2f}-{ar['t'] + ar['d']:.2f}s) is not fully covered by broll() — the screen goes black.")
            continue
        if ar["d"] >= 2.0 and not ar.get("zoom") and not _is_aroll_covered(ar):
            WARN.append(f"NO ZOOM: visible A-roll segment #{idx} ({ar['t']:.2f}s, {ar['d']:.2f}s) has no keyframes — use push_zoom(d).")

    if total() > 6:
        rate = len(SFXS) / total()
        if rate < 0.22:
            WARN.append(f"FEW SFX ({len(SFXS)} in {total():.0f}s) — one every ~2-3 s on cuts and keywords.")
        if rate > 0.75:
            WARN.append(f"TOO MANY SFX ({len(SFXS)} in {total():.0f}s).")
    stamps = sorted(x["at"] for x in SFXS if x["at"] > 0.1)  # the hook may open on 2 stacked sounds
    for a_, b_ in zip(stamps, stamps[1:]):
        if b_ - a_ < 0.08:
            WARN.append(f"SFX STACK at {b_:.2f}s — two sounds start together; drop one.")

    for s in SFXS:
        if s["_nat"] > 0.35 and s["dur"] < s["_nat"] * 0.7 and not s.get("fadeOut"):
            WARN.append(f"TRUNCATED SFX at {s['at']:.2f}s ({os.path.basename(s['file'])}: {s['dur']:.2f}s < {s['_nat']:.2f}s)")

    # Guard against mixing #FF3000 pills into single answer/body beats alongside #FF3000/#B83A1B hero text
    pills = [t for t in titles if t.get("bg", {}).get("color", "").lower() == "#ff3000"]
    heroes = [t for t in titles if not t.get("_has_bg") and t.get("color", "").upper() == RED]
    for pl in pills:
        if pl.get("_group"):
            continue
        # Check if part of a >=2-item list (another ungrouped pill within 2.5s)
        near_pills = [o for o in pills if o is not pl and not o.get("_group") and abs(o["at"] - pl["at"]) <= 2.5]
        if not near_pills:
            WARN.append(f"LONE PILL at {pl['at']:.2f}s: '{pl['_label']}' — use pair() (white lead + red keyword) for single answer/body beats.")
        for sc in heroes:
            if min(pl["at"] + pl["dur"], sc["at"] + sc["dur"]) - max(pl["at"], sc["at"]) > 0.1:
                WARN.append(f"STYLE MIX at {pl['at']:.2f}s: '{pl['_label']}' (#FF3000 pill) overlaps '{sc['_label']}' (hero text).")

    sys.path.insert(0, os.path.abspath(os.path.join(_APP_ASSETS, "..", "..", "scripts", "preprocess")))
    from speech_gaps import pause_warnings
    marks = [(b["at"], "B-roll cut") for b in BROLL] + [(t["at"], f"text '{t['_label']}'") for t in titles]
    WARN.extend(pause_warnings(AROLL, [(b["at"], b["at"] + b["dur"]) for b in BROLL], marks))

    _audit_visual_layout()


def _clean(obj):
    return {k: v for k, v in obj.items() if not k.startswith("_")}


def finish(out_plan="../capcut/plan.json", grade=True):
    """Run variety & real-frame visual layout checks and export `capcut/plan.json`."""
    variety()
    if not AROLL:
        raise SystemExit("AROLL is empty; call set_aroll() first.")

    aroll_items, voice_items = [], []
    for p in AROLL:
        path, src = _source_of(p["a"])
        opts = p["opts"]
        if p["voice"]:
            voice_items.append({"file": path, "at": p["t"], "dur": p["d"], "from": round(src, 4),
                                "volume": 0.0 if opts.get("mute") else float(opts.get("volume", 1.0))})
            continue
        it = {
            "file": path,
            "at": p["t"],
            "dur": p["d"],
            "from": round(src, 4),
            "volume": 0.0 if opts.get("mute") else float(opts.get("volume", 1.0)),
            "beauty": bool(opts.get("beauty", True)),
        }
        if opts.get("speed") and abs(opts["speed"] - 1.0) > 1e-3:
            it["speed"] = float(opts["speed"])
        if opts.get("transition"):
            it["transition"] = opts["transition"]
        if p.get("zoom"):
            it["keyframes"] = {"scale": [[round(t, 3), round(v, 3)] for t, v in p["zoom"]]}
        aroll_items.append(it)

    # No A-roll on camera (voice-over only): B-roll becomes the main picture track.
    tracks = [{"type": "video", "name": "A-roll", "items": aroll_items}] if aroll_items else []
    if BROLL:
        tracks.append({"type": "video", "name": "B-roll", "items": [_clean(b) for b in sorted(BROLL, key=lambda x: x["at"])]})

    logos = [_clean(im) for im in IMAGES if im.get("_kind") == "logo"]
    overlays = [_clean(im) for im in IMAGES if im.get("_kind") != "logo"]
    if logos:
        for tr in _pack_lanes(logos, "Brand-Logo"):
            tr["type"] = "image"
            tracks.append(tr)
    if overlays:
        for tr in _pack_lanes(overlays, "Overlay"):
            tr["type"] = "image"
            tracks.append(tr)

    subs = [_clean(t) for t in TEXTS if t.get("_kind") == "subtitle"]
    titles = [_clean(t) for t in TEXTS if t.get("_kind") != "subtitle"]
    if subs:
        tracks.append({"type": "text", "name": "Subtitles", "items": sorted(subs, key=lambda x: x["at"])})
    if titles:
        for tr in _pack_lanes(titles, "Text"):
            tr["type"] = "text"
            tracks.append(tr)

    if voice_items:
        tracks.append({"type": "audio", "name": "Giọng đọc", "items": voice_items})
    if SFXS:
        for tr in _pack_lanes([_clean(s) for s in SFXS], "SFX"):
            tr["type"] = "audio"
            tracks.append(tr)
    if MUSIC:
        tracks.append({"type": "audio", "name": "BGM", "music": True, "items": [MUSIC]})

    plan = {
        "canvas": [W, H],
        "template": TPL_PATH,
        "grade": grade,
        "font": FONTS["P"],
        "tracks": tracks,
    }
    os.makedirs(os.path.dirname(os.path.abspath(out_plan)), exist_ok=True)
    # House loudness standard (voice -16, music bed -28, SFX under voice), shared by every skill.
    sys.path.insert(0, os.path.abspath(os.path.join(_APP_ASSETS, "..", "..", "scripts", "preprocess")))
    from audio_master import master_plan
    for note in master_plan(plan, os.path.join(os.path.dirname(os.path.abspath(out_plan)), "assets", "audio")):
        print("  [AUDIO]", note)
    with open(out_plan, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=2)

    print(
        f"{total():.2f}s | {len(aroll_items)} A-roll | {len(voice_items)} voice-over | {len(BROLL)} B-roll | {len(subs)} subs | "
        f"{len(titles)} titles | {len(IMAGES)} overlays | {len(SFXS)} SFX -> {os.path.abspath(out_plan)}"
    )
    for w in WARN:
        print("  [WARN]", w)
    return plan
