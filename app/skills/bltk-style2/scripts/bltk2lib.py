"""Plan builder for the bltk-style2 look (capcutMode: "plan").

The look is measured from 5 BANLETAIKHO CapCut projects ("eco-x", "LƯU Ý LẮP BỒN CẦU", "3 bồn cầu as",
"3 điều", "VF-1862"):
  - One picture layer ("Hình chính") carrying every visible shot: the speaker (`face()`) or B-roll (`broll()`),
    1.0-2.5 s per shot, joined by the author's transitions (Glare II most of all) so transitions also work
    between speaker and B-roll. The cut A-roll underneath only carries the voice.
  - Montserrat Bold *italic* titles: white with a hard drop shadow, red #FF3000 with a thin white stroke,
    and the red #FF3000 pill with white italic text. SVN-Justice League for the giant hook word/number.
  - Two-line subtitles in SVN-Nexa Rush Sans Black, white with the key phrase in #FFF089, on a 50 % black box,
    one subtitle per shot, sitting around y=1200 (not at the bottom).
  - Brand header (square logo + white category line + red "BÁN LẺ TẠI KHO ...") during the body, logo badge
    under the hook, animated logo outro with a camera-shutter click.
  - SFX on almost every cut and keyword, picked by meaning (see `S`), leading cuts by 0.13-0.33 s.
"""
import json
import math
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
EL = f"{ASSETS_DIR}/el"
LOGO_SQUARE = f"{EL}/logo_square.png"
LOGO_BADGE = f"{EL}/logo_badge.png"
HOOK_SHADE = f"{EL}/hook_shade.png"
OUTRO_CLIP = f"{EL}/outro_logo.mp4"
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


def _resolve_dir(*rels):
    for rel in rels:
        for root in (ASSETS_DIR, _APP_ASSETS):
            if not root:
                continue
            cand = f"{root}/{rel}"
            if os.path.isdir(cand) and os.listdir(cand):
                return cand
    return f"{_APP_ASSETS}/{rels[0]}"


MUSIC_DIR = _resolve_dir("music", "music/bltk")
BGM = {
    "fashion": _resolve_asset("music/fashion_fun_funk.mp3", "music/bltk/fashion_fun_funk.mp3"),
    "corporate": _resolve_asset("music/upbeat_corporate_funk.mp3", "music/bltk/upbeat_corporate_funk.mp3"),
    "happy": _resolve_asset("music/happy_upbeat.mp3", "music/bltk/happy_upbeat.mp3"),
    "sunshine": _resolve_asset("music/sunshine_in_your_eyes.mp3", "music/bltk/sunshine_in_your_eyes.mp3"),
}

W, H = 1080, 1920
RED = "#FF3000"
WHITE = "#FFFFFF"
HILITE = "#FFF089"
SAFE_TOP, SAFE_BOT = 210, 1650
SAFE_RIGHT_X, SAFE_RIGHT_Y = 945, 880
SUB_Y = 1200
SUB_Y_FACE = 1490  # under the speaker's chest when the speaker is on screen
SUB_SIZE = 44
SUB_MAX_LINE = 760
ITALIC_K = math.tan(math.radians(10))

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
        for d in dirs:
            if not d or not os.path.isdir(d):
                continue
            for entry in os.listdir(d):
                if entry.lower() == cand.lower():
                    found = os.path.join(d, entry).replace("\\", "/")
                    if cand != candidates[0]:
                        WARN.append(f"FONT FALLBACK: '{candidates[0]}' missing, using '{entry}'.")
                    return found
    WARN.append(f"MISSING FONT: '{candidates[0]}' — copy it into {ASSETS_DIR}/fonts.")
    return candidates[0]


FONTS = {
    "M": _find_font(["Montserrat-Bold.otf", "arialbd.ttf"]),            # titles, pills, header (always italic)
    "JL": _find_font(["SVN-Justice League.otf", "Montserrat-Bold.otf"]),  # giant hook word / number
    "NX": _find_font(["SVN-Nexa Rush Sans Black.ttf", "Montserrat-Bold.otf"]),  # subtitles
}

# --- SFX library: the author's own sounds (shared/sfx/bltk or assets/sfx), keyed by what they are used for. ---
_SFX_DIR = _resolve_dir("sfx/bltk", "sfx")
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
S = {k: f"{_SFX_DIR}/{f}" for k, (f, _) in _SFX.items() if os.path.exists(f"{_SFX_DIR}/{f}")}
SFX_VOL = {k: v for k, (_, v) in _SFX.items()}
# Which SFX leads each transition (seconds before the cut), as in the reference projects.
TRANSITION_SFX = {
    "Glare II": ("KASHA", 0.23), "Corner Tear": ("PAPER", 0.30), "Blown Smoke": ("SWIPE", 0.33),
    "Right Flip": ("SWIPE", 0.25), "Color Glitch": ("GLITCH", 0.20), "Snapshot": ("KASHA", 0.10),
    "Comparison II": ("KIRATSU", 0.0), "Blissful Flare": ("KIRARIN", 0.20), "Delay Zoom": ("SWIPE", 0.25),
}
TRANSITION_DUR = {"Glare II": 0.47, "Comparison II": 0.67, "Corner Tear": 0.73, "Color Glitch": 0.47,
                  "Right Flip": 0.7, "Snapshot": 0.8, "Blissful Flare": 0.8, "Blown Smoke": 0.87, "Delay Zoom": 0.4}

CLIPS = json.load(open("clips.json", encoding="utf-8")) if os.path.exists("clips.json") else []
AROLL, SHOTS, IMAGES, TEXTS, SFXS = [], [], [], [], []
MUSIC = {}
_DUR = {}
_PUSH = [0]
_GROUP = [0]
_PUSH_CYCLE = ["out", None, "out", "in", None, "out", None]


def _grp():
    _GROUP[0] += 1
    return f"g{_GROUP[0]}"


def _probe_dur(path):
    if path not in _DUR:
        r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                           capture_output=True, text=True)
        try:
            _DUR[path] = float((r.stdout or "").strip())
        except ValueError:
            _DUR[path] = 0.5
    return _DUR[path]


# --- time mapping (same contract as the preprocess step: clips.json / audio.wav raw clock) ------------------
def _source_of(raw):
    for c in CLIPS:
        if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3:
            return c["path"].replace("\\", "/"), max(0.0, c["src"] + raw - c["offset"])
    raise SystemExit(f"Raw time {raw:.3f}s is outside clips.json.")


def _is_voice(raw):
    """True when raw second `raw` falls in a voice-over file (clips.json "voice": audio only, no picture)."""
    return any(c.get("voice") and c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3 for c in CLIPS)


def C(name, sec):
    """Raw clock (audio.wav / transcript.json) for second `sec` of clip `name`."""
    c = next((c for c in CLIPS if c["name"] == name or os.path.basename(c["path"]) == name), None)
    if c is None:
        raise SystemExit(f"No clip named {name}: {[c['name'] for c in CLIPS]}")
    return c["offset"] + sec - c["src"]


def T(raw):
    """Raw second -> edited timeline second (raises if that moment was cut out)."""
    for p in AROLL:
        if p["a"] - 1e-3 <= raw <= p["b"] + 1e-3:
            return round(p["t"] + raw - p["a"], 4)
    raise SystemExit(f"Raw {raw:.3f}s is not in the kept A-roll.")


def total():
    return round(AROLL[-1]["t"] + AROLL[-1]["d"], 4) if AROLL else 0.0


def set_aroll(rows):
    """Voice cuts: [(raw_start, raw_end), ...] in speaking order. Drop stumbles and repeated takes here."""
    t = 0.0
    for row in rows:
        a, b = float(row[0]), float(row[1])
        AROLL.append(dict(a=a, b=b, t=round(t, 4), d=round(b - a, 4)))
        t += b - a


# --- picture layer ---------------------------------------------------------------------------------------------
def _push_kf(push, dur, amount):
    if push == "out":
        return [[0.0, round(amount, 3)], [round(dur, 3), 1.0]]
    if push == "in":
        return [[0.0, 1.0], [round(dur, 3), round(amount, 3)]]
    return None


def broll(file, src, a, b, push="auto", amount=1.10, transition=None, speed=None, volume=0.0, zoom_lens=False):
    """One B-roll shot on the picture layer over timeline [a, b] (author: 1.0-2.5 s, median 1.6 s).

    push="auto" follows the author's mix: about half the shots move, mostly a slow zoom-OUT 1.06-1.16 -> 1.0,
    sometimes a zoom-in, the rest are left handheld/static. Force with "out" / "in" / None.
    transition: name from TRANSITION_DUR, played on the cut INTO this shot (finish() stores it on the shot
    before, which is how CapCut keeps it); its lead SFX is added automatically.
    zoom_lens=True: quick 0.6-0.9 s montage shots get a snappy punch (the author's "Zoom Lens" effect).
    """
    path = file.replace("\\", "/")
    if not os.path.exists(path):
        WARN.append(f"MISSING BROLL: {path}")
    dur = round(b - a, 4)
    if push == "auto":
        push = _PUSH_CYCLE[_PUSH[0] % len(_PUSH_CYCLE)]
        _PUSH[0] += 1
    item = {"file": path, "at": round(a, 4), "dur": dur, "from": round(src, 4), "volume": float(volume), "_kind": "broll"}
    kf = _push_kf(push, dur, amount)
    if zoom_lens:
        kf = [[0.0, 1.0], [round(min(0.12, dur * 0.2), 3), 1.08], [round(min(0.3, dur * 0.45), 3), 1.03], [dur, 1.05]]
    if kf:
        item["keyframes"] = {"scale": kf}
    if speed and abs(speed - 1.0) > 1e-3:
        item["speed"] = float(speed)
    if transition:
        _set_transition(item, transition)
    SHOTS.append(item)
    return item


def face(a, b, push=None, amount=1.11, transition=None, beauty=True):
    """Show the speaker on the picture layer for timeline [a, b] (same moment as the voice underneath).

    Splits automatically when [a, b] crosses several voice cuts. The author keeps the speaker for the hook
    and/or the closing line and frames her with a light zoom (1.11 -> 1.0) — pass push="out"/"in" for that.
    """
    made = []
    for p in AROLL:
        s0, s1 = max(a, p["t"]), min(b, p["t"] + p["d"])
        if s1 - s0 < 0.04:
            continue
        if _is_voice(p["a"]):
            WARN.append(f"FACE ON VOICE-OVER {s0:.2f}-{s1:.2f}s: a voice-over file has no picture — cover it with broll().")
            continue
        path, src = _source_of(p["a"] + (s0 - p["t"]))
        dur = round(s1 - s0, 4)
        it = {"file": path, "at": round(s0, 4), "dur": dur, "from": round(src, 4), "volume": 0.0,
              "beauty": bool(beauty), "_kind": "face"}
        kf = _push_kf(push, dur, amount)
        if kf:
            it["keyframes"] = {"scale": kf}
        made.append(it)
    if not made:
        WARN.append(f"FACE OUTSIDE VOICE: {a:.2f}-{b:.2f}")
        return []
    if push and len(made) > 1:
        # one continuous move across the pieces
        span = b - a
        for it in made:
            t0, t1 = (it["at"] - a) / span, (it["at"] + it["dur"] - a) / span
            v = (lambda x: amount + (1.0 - amount) * x) if push == "out" else (lambda x: 1.0 + (amount - 1.0) * x)
            it["keyframes"] = {"scale": [[0.0, round(v(t0), 4)], [it["dur"], round(v(t1), 4)]]}
    if transition:
        _set_transition(made[0], transition)
    SHOTS.extend(made)
    return made


def _set_transition(item, name):
    if name not in TRANSITION_DUR:
        WARN.append(f"UNKNOWN TRANSITION '{name}'. Use one of {sorted(TRANSITION_DUR)}.")
        return
    # The user says "into this shot"; CapCut plays a transition at the END of the clip that holds it,
    # so finish() moves it onto the shot just before this one.
    item["_tin"] = {"name": name, "dur": TRANSITION_DUR[name]}
    snd, lead = TRANSITION_SFX.get(name, (None, 0))
    if snd:
        add_sfx(item["at"] - lead, snd, _auto=True)


def outro(at=None, click=True):
    """Animated BANLETAIKHO logo (2.93 s) closing the video on the picture layer; voice keeps running under it.

    Default start = total() - 2.93 so it lands on the last words like every reference project.
    """
    d = round(_probe_dur(OUTRO_CLIP) or 2.93, 3)
    at = round(max(0.0, (total() - d) if at is None else at), 4)
    for s in SHOTS:  # the outro takes over: trim whatever still runs at that moment
        if s["at"] < at < s["at"] + s["dur"]:
            s["dur"] = round(at - s["at"], 4)
            if s.get("keyframes", {}).get("scale"):
                s["keyframes"]["scale"][-1][0] = min(s["keyframes"]["scale"][-1][0], s["dur"])
    SHOTS.append({"file": OUTRO_CLIP, "at": at, "dur": round(min(d, max(0.3, total() - at)), 4), "from": 0.0,
                  "volume": 0.0, "_kind": "outro", "grade": False})
    if click:
        add_sfx(at - 0.13, "CLICK", _auto=True)
    return at


# --- text ------------------------------------------------------------------------------------------------------
def _fp(f):
    return FONTS.get(f, f).replace("\\", "/")


def text_w(text, font="M", size=80, italic=True):
    """Pixel width of the widest line, Montserrat/JL italic slant included."""
    try:
        f = ImageFont.truetype(_fp(font), max(8.0, size * CAPCUT_LINE / _metric_lh(font)))
        w = max(f.getlength(ln) for ln in str(text).split("\n"))
    except OSError:
        w = len(str(text)) * size * 0.6
    return w + (ITALIC_K * size if italic else 0)


_LH = {}


CAPCUT_LINE = 0.922  # CapCut renders every font with ascent+descent = 0.922 * size (measured against CapCut exports)


def _metric_lh(font):
    """ascent + descent per em of the font file (~1.22 Montserrat, ~0.81 Justice League)."""
    if font not in _LH:
        try:
            a, d = ImageFont.truetype(_fp(font), 100).getmetrics()
            _LH[font] = (a + d) / 100.0
        except OSError:
            _LH[font] = 1.2
    return _LH[font]


def lh(font):
    """Rendered line height / size: the same for every font in CapCut."""
    return CAPCUT_LINE


def gap(font1, size1, font2, size2, pad=12):
    """Centre-to-centre distance for two stacked lines that must not touch."""
    return 0.5 * lh(font1) * size1 + 0.5 * lh(font2) * size2 + pad


def maxw(y):
    """Usable text width at height y: narrower below y=860 so nothing enters the right-side UI column."""
    return 780 if y > 860 else 940


def fit(text, font, size, max_w):
    """Largest size <= `size` whose line fits in `max_w` px."""
    s = float(size)
    while s > 20 and text_w(text, font, s) > max_w:
        s -= 2
    return round(s, 1)


def title(text, a, b, x=540, y=600, font="M", size=90, color=WHITE, italic=True, anim="Mini Zoom", out=None,
          loop=None, stroke=None, shadow=None, bg=None, align="center", sfx=None, kind="title", _group=None, runs=None):
    """Native CapCut text layer. Defaults reproduce the author's white italic title with a hard shadow."""
    if shadow is None:
        shadow = 0.9 if (color.upper() == WHITE and not bg and not stroke) else False
    if b <= a:
        WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {text}")
    wid = text_w(text, font, size, italic)
    nl = str(text).count("\n") + 1
    item = {"at": round(a, 4), "dur": round(b - a, 4), "x": round(x, 1), "y": round(y, 1), "size": round(size, 1),
            "color": color, "font": _fp(font), "align": align, "tracking": 0.0, "italic": bool(italic),
            "_kind": kind, "_wid": wid + (size * 0.55 if bg else 0), "_nl": nl, "_group": _group, "_bg": bool(bg),
            "_lh": lh(font),
            "_label": (str(text) if not runs else "".join(r["text"] for r in runs)).replace("\n", " | ")}
    if runs:
        item["runs"] = [{"text": r["text"], "color": r.get("color", color), "size": r.get("size", size),
                         "font": _fp(r.get("font_key", font))} for r in runs]
    else:
        item["text"] = str(text)
    if bg:
        item["bg"] = bg
    if stroke:
        item["stroke"] = stroke
    item["shadow"] = shadow if shadow else False
    if anim:
        item["in"] = anim
    if out:
        item["out"] = out
    if loop:
        item["loop"] = loop
    if align == "center" and (x - item["_wid"] / 2 < 14 or x + item["_wid"] / 2 > W - 14):
        WARN.append(f"TOO WIDE ({item['_wid']:.0f}px at x={x:.0f}): {item['_label']} — shorten or use fit().")
    TEXTS.append(item)
    if sfx:
        add_sfx(a, sfx)
    return item


def white(text, a, b, x=540, y=600, size=90, **kw):
    """White Montserrat Bold Italic with the author's hard black drop shadow."""
    return title(text, a, b, x=x, y=y, size=size, color=WHITE, shadow=0.9, **kw)


def red(text, a, b, x=540, y=600, size=80, **kw):
    """Red #FF3000 Montserrat Bold Italic with a thin white outline (no box)."""
    return title(text, a, b, x=x, y=y, size=size, color=RED, stroke={"color": WHITE, "width": 0.04}, shadow=False, **kw)


def pill(text, a, b, x=540, y=600, size=84, **kw):
    """The author's signature: white Montserrat Bold Italic on a solid #FF3000 rounded box (radius 0.2)."""
    return title(text, a, b, x=x, y=y, size=size, color=WHITE, bg={"color": RED.lower(), "alpha": 1.0, "radius": 0.2},
                 shadow=False, **kw)


def giant(text, a, b, x=540, y=430, size=340, color=RED, **kw):
    """SVN-Justice League display word/number for the hook (red with white outline, or white with shadow)."""
    if color.upper() == RED:
        return title(text, a, b, x=x, y=y, font="JL", size=size, color=RED, stroke={"color": WHITE, "width": 0.03},
                     shadow=False, **kw)
    return title(text, a, b, x=x, y=y, font="JL", size=size, color=WHITE, shadow=0.9, **kw)


def key(lead, pill_text, a, b, y_lead=413, y_pill=520, lead_size=90, pill_size=80, sfx="TING", loop=None):
    """Showroom keyword beat (VF-1862 look): white italic lead + red pill under it, both in together with Mini Zoom.

    One per shot / phrase, lasting the whole shot. Sits in the upper third (y 413 / 520) so the product stays clear.
    """
    g = _grp()
    ls = fit(lead, "M", lead_size, maxw(y_lead))
    ps = fit(pill_text, "M", pill_size, maxw(y_pill) - 40 - pill_size * 0.55)
    y_pill = max(y_pill, y_lead + gap("M", ls, "M", ps, 22))
    t1 = white(lead, a, b, y=y_lead, size=ls, _group=g, loop=loop)
    t2 = pill(pill_text, a, b, y=y_pill, size=ps, _group=g)
    if sfx:
        add_sfx(a, sfx)
    return t1, t2


def sub(a, b, text, hi=(), y=None, size=SUB_SIZE, anim=None):
    """Subtitle (LƯU Ý / 3 điều / 3 bồn cầu look): Nexa Rush Black, white + key phrase(s) in #FFF089, 50% black box.

    `hi`: phrases of `text` to paint yellow (1-2 per line, the words that carry the meaning).
    Wider than ~760 px -> split into 2 balanced lines automatically. Keep it lower-case like spoken text.
    Show one subtitle per shot: start/end it on the cuts.
    y=None: 1200 over B-roll (author), 1490 when the speaker is on screen (resolved in finish()).
    """
    words = text.split()
    line = text
    if text_w(text, "NX", size, False) > SUB_MAX_LINE and len(words) > 1:
        best = None
        for i in range(1, len(words)):
            l1, l2 = " ".join(words[:i]), " ".join(words[i:])
            m = max(text_w(l1, "NX", size, False), text_w(l2, "NX", size, False))
            if best is None or m < best[0]:
                best = (m, f"{l1}\n{l2}")
        line = best[1]
        if best[0] > SUB_MAX_LINE + 60:
            WARN.append(f"LONG SUB ({best[0]:.0f}px per line): {text} — split into 2 subs.")
    runs, i, low = [], 0, line.replace("\n", " ").lower()
    spans = []
    for h in hi:
        j = low.find(h.lower())
        if j < 0:
            WARN.append(f"HILITE NOT FOUND '{h}' in sub '{text}'")
        else:
            spans.append((j, j + len(h)))
    spans.sort()
    for s0, s1 in spans:
        if s0 > i:
            runs.append({"text": line[i:s0], "color": WHITE})
        runs.append({"text": line[s0:s1], "color": HILITE})
        i = s1
    if i < len(line):
        runs.append({"text": line[i:], "color": WHITE})
    for r in runs:
        r["font_key"] = "NX"
        r["size"] = size
    it = title(line, a, b, x=540, y=SUB_Y if y is None else y, font="NX", size=size, color=WHITE, italic=False, anim=anim,
               shadow=False, bg={"color": "#000000", "alpha": 0.5, "radius": 0.2}, kind="subtitle", runs=runs)
    it["_auto_y"] = y is None
    return it


def section(label, red_text, a, b, x=540, y=760, label_size=110, red_size=80, sfx="SLIDE"):
    """Section card ("LƯU Ý 1" + "NƠI BÁN UY TÍN"): big white italic label, red outlined line right under it."""
    g = _grp()
    ls = fit(label, "M", label_size, maxw(y))
    rs = fit(red_text, "M", red_size, maxw(y + 100))
    t1 = white(label, a, b, x=x, y=y, size=ls, _group=g)
    t2 = red(red_text, a, b, x=x, y=y + gap("M", ls, "M", rs, 4), size=rs, _group=g)
    if sfx:
        add_sfx(a + 0.05, sfx)
    return t1, t2


def brand_header(category, a, b=None, tagline="BÁN LẺ TẠI KHO HẢI PHÒNG"):
    """Persistent top-left header of the body: square logo + white category line + red tagline (Showing Right in).

    `category` = product family or brand of the video ("THIẾT BỊ VỆ SINH INAX", "BỒN CẦU VF - 1862").
    Change `tagline` when the store is not the Hải Phòng one. Default end = start of the outro.
    """
    if b is None:
        b = next((s["at"] for s in SHOTS if s.get("_kind") == "outro"), total())
    g = _grp()
    logo(LOGO_SQUARE, a, b, x=135, y=355, width=108, _group=g)
    left = 205
    rs = fit(tagline, "M", 56, W - left - 40)
    cs = fit(category, "M", min(50, rs * 0.9), W - left - 40)
    cw, rw = text_w(category, "M", cs), text_w(tagline, "M", rs)
    white(category, a, b, x=left + cw / 2, y=326, size=cs, anim="Showing Right", _group=g, kind="header")
    red(tagline, a, b, x=left + rw / 2, y=326 + gap("M", cs, "M", rs, 6), size=rs, anim="Showing Right", _group=g, kind="header")


def logo(path, a, b, x, y, width, fade=True, kind="logo", _group=None):
    lp = path.replace("\\", "/")
    h = width
    if os.path.exists(lp):
        iw, ih = Image.open(lp).size
        h = width * ih / max(1, iw)
    else:
        WARN.append(f"MISSING IMAGE: {lp}")
    dur = round(b - a, 4)
    it = {"file": lp, "at": round(a, 4), "dur": dur, "x": round(x, 1), "y": round(y, 1), "width": round(width, 1),
          "_kind": kind, "_h": h, "_group": _group}
    if fade:
        it["keyframes"] = {"opacity": [[0.0, 0.0], [round(min(0.5, dur * 0.3), 3), 1.0]]}
    IMAGES.append(it)
    return it


def shade(a, b):
    """Dark gradient over the upper half behind hook titles (the author blurs + darkens the top of the hook frame)."""
    return logo(HOOK_SHADE, a, b, x=540, y=960, width=1080, fade=False, kind="shade")


def badge(a, b, x=540, y=1740, width=470):
    """BANLETAIKHO logo badge under the hook (author: bottom of frame during the first 2.7-3.9 s)."""
    return logo(LOGO_BADGE, a, b, x=x, y=y, width=width, kind="badge")


# --- hooks (first 2.7-3.9 s; every hook opens with BOXING_BELL + a whoosh/glitch at 0) -----------------------
def _hook_sound(first):
    add_sfx(0.0, "BOXING_BELL", _auto=True)
    add_sfx(0.0, first, _auto=True)


def hook_alert(big, line, pill_text, end, bang=True, y=430, dark=True):
    """"LƯU Ý ! / KHI LẮP ĐẶT / [BỒN CẦU 1 KHỐI]": giant red word, white italic line, red pill. All in at 0 (Mini Zoom)."""
    g = _grp()
    gs = fit(big, "JL", 340, 760 if bang else 900)
    giant(big, 0.0, end, x=520 if bang else 540, y=y, size=gs, _group=g)
    if bang:
        bx = 520 + text_w(big, "JL", gs) / 2 + 0.2 * gs
        giant("!", 0.0, end, x=min(bx, 990), y=y + 0.12 * gs, size=gs * 0.55, _group=g)
    ls = fit(line, "M", 122, 960)
    y2 = y + gap("JL", gs, "M", ls, 18)
    white(line, 0.0, end, y=y2, size=ls, _group=g)
    y3 = y2 + gap("M", ls, "M", 94, 26)
    ps = fit(pill_text, "M", 94, maxw(y3 + 60) - 40 - 94 * 0.55)
    pill(pill_text, 0.0, end, y=y3, size=ps, _group=g)
    if dark:
        shade(0.0, end)
    badge(0.0, end)
    _hook_sound("FIRE_WHOOSH")
    add_sfx(end - 0.3, "PAPER", _auto=True)


def hook_question(lead, pill_text, end, y=413, dark=False):
    """"BẠN ĐANG TÌM KIẾM / [THIẾT BỊ VỆ SINH?]": white lead with a breathing loop + red pill (VF-1862)."""
    g = _grp()
    ls = fit(lead, "M", 92, 940)
    white(lead, 0.0, end, y=y, size=ls, loop="Enlarge Letters", _group=g)
    ps = fit(pill_text, "M", 100, 900 - 100 * 0.55)
    pill(pill_text, 0.0, end, y=y + gap("M", ls, "M", ps, 24), size=ps, _group=g)
    if dark:
        shade(0.0, end)
    _hook_sound("RISER")
    add_sfx(min(1.9, end * 0.5), "KIRARIN", _auto=True)


def hook_number(num, red_line, top, bottom, pill_text, end, pill_at=None, y=420):
    """"3 | ĐIỀU MẤT TIỀN / KHÔNG AI NÓI? / CHO BẠN KHI MUA / [THIẾT BỊ VỆ SINH]" (3 điều): Glitch in, pill later."""
    g = _grp()
    ns = 400
    nx = 175
    giant(num, 0.0, end, x=nx, y=y + 10, size=ns, color=WHITE, anim="Glitch", _group=g)
    right_c, right_w = 650, 640
    ts = fit(top, "M", 92, right_w)
    rs = fit(red_line, "JL", 160, right_w)
    bs = fit(bottom, "M", 92, right_w)
    y_red = y
    white(top, 0.0, end, x=right_c, y=y_red - gap("JL", rs, "M", ts, 6), size=ts, anim="Glitch", _group=g)
    giant(red_line, 0.0, end, x=right_c, y=y_red, size=rs, anim="Glitch", _group=g)
    y_bot = y_red + gap("JL", rs, "M", bs, 6)
    white(bottom, 0.0, end, x=right_c, y=y_bot, size=bs, anim="Glitch", _group=g)
    ps = fit(pill_text, "M", 112, 960 - 112 * 0.55)
    pa = end * 0.6 if pill_at is None else pill_at
    pill(pill_text, pa, end, y=y_bot + gap("M", bs, "M", ps, 40), size=ps, anim="Showing Up", _group=g)
    shade(0.0, end)
    badge(0.0, end, x=380, y=1745)
    add_sfx(0.0, "GLITCH", _auto=True)
    add_sfx(0.0, "BOXING_BELL", _auto=True)
    add_sfx(pa, "TING", _auto=True)


def hook_lower(lead, pill_text, end, y=1258, pill_size=180):
    """Talking-head hook (3 bồn cầu): face fills the top, "LỰA CHỌN ĐÚNG" white + huge [BỒN CẦU] pill in the lower third."""
    g = _grp()
    ls = fit(lead, "M", 112, maxw(y))
    t1 = white(lead, 0.0, end, y=y, size=ls, _group=g)
    y2 = y + gap("M", ls, "M", pill_size, 26)
    ps = fit(pill_text, "M", pill_size, maxw(y2 + 60) - 40 - pill_size * 0.55)
    t2 = pill(pill_text, 0.0, end, y=y2, size=ps, _group=g)
    t1["_body_ok"] = t2["_body_ok"] = True  # the author lays this hook over the speaker's torso, never the face
    add_sfx(0.0, "DING", _auto=True)
    add_sfx(0.0, "BOXING_BELL", _auto=True)


# --- sound -----------------------------------------------------------------------------------------------------
def add_sfx(t, name, vol=None, dur=None, _auto=False):
    """SFX at timeline `t`, natural length (the author lets tails ring). `vol` defaults to the author's level."""
    path = S.get(name, name).replace("\\", "/")
    if not os.path.exists(path):
        raise SystemExit(f"Unknown SFX {name}. Keys: {sorted(S)}")
    dup = next((x for x in SFXS if x["file"] == path and abs(x["at"] - max(0.0, t)) < 0.12), None)
    if dup:  # e.g. a hook template and a transition both asking for the same sound
        return dup
    nat = _probe_dur(path)
    use = round(min(nat, dur) if dur else nat, 3)
    if total() and t + use > total():
        use = round(max(0.05, total() - t), 3)
    it = {"file": path, "at": round(max(0.0, t), 4), "dur": use, "volume": float(vol if vol is not None else SFX_VOL.get(name, 0.6)),
          "_name": name, "_auto": _auto}
    if use < nat - 0.05:
        it["fadeOut"] = round(min(0.3, use * 0.4), 3)
    SFXS.append(it)
    return it


def cut_click(t, lead=0.13):
    """Camera-shutter click 0.13 s before a plain cut (the author's most used sound)."""
    return add_sfx(t - lead, "CLICK")


def music(name="fashion", src=0.17, vol=0.30, fade_in=0.0, fade_out=0.8, path=None):
    """Background music: the author's upbeat funk tracks, ~0.30-0.45 under the voice."""
    p = (path or BGM.get(name, name)).replace("\\", "/")
    if not os.path.exists(p):
        WARN.append(f"MISSING BGM: {p}")
    avail = _probe_dur(p)
    end_t = total()
    if avail and src + end_t > avail:
        if end_t > avail:
            WARN.append(f"BGM TOO SHORT ({avail:.1f}s < {end_t:.1f}s): pick another track (BGM keys {sorted(BGM)}).")
        src = max(0.0, avail - end_t)
    MUSIC.update({"file": p, "at": 0.0, "dur": round(end_t, 4), "from": round(src, 4), "volume": float(vol),
                  "fadeIn": fade_in, "fadeOut": fade_out})


# --- checks ----------------------------------------------------------------------------------------------------
def _box(t):
    w = max(40.0, t["_wid"] + (24 if t["_bg"] else 10))
    h = t["size"] * t["_nl"] * t.get("_lh", 1.2) + (20 if t["_bg"] else 4)
    return (t["x"] - w / 2, t["y"] - h / 2, t["x"] + w / 2, t["y"] + h / 2)


def _ibox(im):
    return (im["x"] - im["width"] / 2, im["y"] - im["_h"] / 2, im["x"] + im["width"] / 2, im["y"] + im["_h"] / 2)


def _hit(b1, b2, pad):
    return not (b1[2] + pad <= b2[0] or b2[2] + pad <= b1[0] or b1[3] + pad <= b2[1] or b2[3] + pad <= b1[1])


def _visible(t):
    s = next((s for s in SHOTS if s["at"] <= t < s["at"] + s["dur"]), None)
    if s:
        sp = s.get("speed", 1.0)
        return s["file"], s["from"] + (t - s["at"]) * sp, s.get("_kind") == "face"
    return None, 0.0, False


def best_y(t, region="above_head"):
    """Clean vertical centre (px) on the real frame shown at timeline `t` ("above_head", "mid", "lower")."""
    p, s, is_face = _visible(t)
    if not p:
        return 480
    cy, _ = best_y_for(p, s, region=region, with_motion=is_face)
    return cy


def _place_transitions():
    shots = sorted(SHOTS, key=lambda s: s["at"])
    for prev, cur in zip(shots, shots[1:]):
        if cur.get("_tin"):
            if abs(prev["at"] + prev["dur"] - cur["at"]) < 0.05:
                prev["transition"] = cur["_tin"]
            else:
                WARN.append(f"TRANSITION DROPPED at {cur['at']:.2f}s: no shot ends right before it on the picture layer.")
    if shots and shots[0].get("_tin"):
        WARN.append("TRANSITION DROPPED on the first shot: a transition needs a shot before it.")


def _audit():
    # picture layer coverage & rhythm
    shots = sorted(SHOTS, key=lambda s: s["at"])
    cur = 0.0
    for s in shots:
        if s["at"] > cur + 0.04:
            WARN.append(f"PICTURE GAP {cur:.2f}-{s['at']:.2f}s: the speaker take underneath shows (or black over a voice-over) — cover it with face()/broll().")
        if s["at"] < cur - 0.04:
            WARN.append(f"PICTURE OVERLAP at {s['at']:.2f}s ({os.path.basename(s['file'])}).")
        cur = max(cur, s["at"] + s["dur"])
        if s.get("_kind") == "broll" and s["dur"] > 3.6:
            WARN.append(f"LONG SHOT {s['dur']:.2f}s at {s['at']:.2f}s — the author cuts every 1.0-2.5 s; split it.")
        if s.get("_kind") == "face" and s["dur"] > 4.5:
            WARN.append(f"LONG FACE {s['dur']:.2f}s at {s['at']:.2f}s — cover part of it with B-roll.")
    if cur < total() - 0.05:
        WARN.append(f"PICTURE ENDS at {cur:.2f}s < {total():.2f}s.")
    sys.path.insert(0, os.path.abspath(os.path.join(_APP_ASSETS, "..", "..", "scripts", "preprocess")))
    from speech_gaps import pause_warnings
    covers = [(s["at"], s["at"] + s["dur"]) for s in shots if s.get("_kind") != "face"]
    marks = [(s["at"], "shot cut") for s in shots[1:]] + [(t["at"], f"text '{t['_label']}'") for t in TEXTS if t["_kind"] != "subtitle"]
    WARN.extend(pause_warnings([dict(p, voice=_is_voice(p["a"])) for p in AROLL], covers, marks))
    if not any(s.get("_kind") == "outro" for s in SHOTS):
        WARN.append("NO OUTRO: every reference ends on outro() (animated logo + click).")
    trans = [s for s in shots if s.get("transition")]
    cuts = max(1, len(shots) - 1)
    if not trans:
        WARN.append("NO TRANSITION: add Glare II every 3-5 shots and one special transition per section.")
    elif len(trans) > cuts * 0.5:
        WARN.append(f"TOO MANY TRANSITIONS ({len(trans)}/{cuts} cuts) — the author keeps most cuts hard (~25-35%).")
    # sound density
    if total() > 6:
        rate = len(SFXS) / total()
        if rate < 0.22:
            WARN.append(f"FEW SFX ({len(SFXS)} in {total():.0f}s) — the author places one every ~2-3 s (cuts, keywords).")
        if rate > 0.75:
            WARN.append(f"TOO MANY SFX ({len(SFXS)} in {total():.0f}s).")
    stamps = sorted(s["at"] for s in SFXS if s["at"] > 0.1)  # the hook opens on 2 stacked sounds by design
    for p, q in zip(stamps, stamps[1:]):
        if q - p < 0.08:
            WARN.append(f"SFX STACK at {q:.2f}s — two sounds start together; drop one.")
    # fonts & palette
    fonts = {os.path.basename(t["font"]) for t in TEXTS} | {os.path.basename(r["font"]) for t in TEXTS for r in t.get("runs", [])}
    extra = fonts - {os.path.basename(FONTS[k]) for k in FONTS}
    if extra:
        WARN.append(f"OFF-STYLE FONT {sorted(extra)} — use M / JL / NX only.")
    cols = {t["color"].upper() for t in TEXTS} | {r["color"].upper() for t in TEXTS for r in t.get("runs", [])}
    if cols - {WHITE, RED, HILITE}:
        WARN.append(f"OFF-PALETTE COLOR {sorted(cols - {WHITE, RED, HILITE})} — white, #FF3000 and #FFF089 only.")
    subs = sorted((t for t in TEXTS if t["_kind"] == "subtitle"), key=lambda t: t["at"])
    for p, q in zip(subs, subs[1:]):
        if p["at"] + p["dur"] > q["at"] + 0.002:
            WARN.append(f"SUBS OVERLAP at {q['at']:.2f}s: {q['_label']}")
    # layout
    items = [dict(kind=t["_kind"], label=t["_label"], a=t["at"], b=t["at"] + t["dur"], box=_box(t), g=t["_group"],
                  bg=t["_bg"], color=t["color"]) for t in TEXTS]
    items += [dict(kind=im["_kind"], label=os.path.basename(im["file"]), a=im["at"], b=im["at"] + im["dur"],
                   box=_ibox(im), g=im.get("_group"), bg=True, color=None) for im in IMAGES if im["_kind"] != "shade"]
    for i, it in enumerate(items):
        x0, y0, x1, y1 = it["box"]
        if it["kind"] not in ("badge", "logo", "header"):
            if y0 < SAFE_TOP or y1 > SAFE_BOT:
                WARN.append(f"SAFE_ZONE y={y0:.0f}-{y1:.0f} at {it['a']:.2f}s: {it['label']}")
            if x1 > SAFE_RIGHT_X and y1 > SAFE_RIGHT_Y:
                WARN.append(f"SAFE_ZONE RIGHT-UI at {it['a']:.2f}s: {it['label']}")
        for o in items[i + 1:]:
            if min(it["b"], o["b"]) - max(it["a"], o["a"]) <= 0.05:
                continue
            same = it["g"] and it["g"] == o["g"]
            if _hit(it["box"], o["box"], 0.0 if same else 14.0):
                WARN.append(f"{'TIGHT STACK' if same else 'COLLISION'} at {max(it['a'], o['a']):.2f}s: '{it['label']}' <-> '{o['label']}'")
    for t in TEXTS:
        if t["_bg"] or t["_kind"] in ("header",):
            continue
        vp, vs, is_face = _visible(min(t["at"] + 0.45, t["at"] + t["dur"] / 2))
        if not vp or not os.path.exists(vp) or vp == OUTRO_CLIP:
            continue
        st = analyze_crop(vp, vs, *_box(t))
        if not st:
            continue
        if t["color"].upper() == WHITE and (st["luma"] > 175 or st["bright_pct"] > 0.45) and not any(
                im["_kind"] == "shade" and im["at"] <= t["at"] < im["at"] + im["dur"] for im in IMAGES):
            WARN.append(f"LOW_CONTRAST at {t['at']:.2f}s (luma={st['luma']:.0f}): '{t['_label']}' — move y (best_y), add shade(), or turn it into a pill().")
        if t["color"].upper() == RED and st["red_pct"] > 0.30:
            WARN.append(f"LOW_CONTRAST RED at {t['at']:.2f}s: '{t['_label']}' — red on red/wood; move it or use pill().")
        share = st.get("person_pct") if st.get("person_pct") is not None else 0.0
        if is_face and share > 0.10 and not t.get("_body_ok"):
            WARN.append(f"PERSON_OVERLAP at {t['at']:.2f}s ({share*100:.0f}%): '{t['_label']}' — move off the face/body (best_y).")


def _clean(o):
    return {k: v for k, v in o.items() if not k.startswith("_")}


def _lanes(items, prefix, typ):
    lanes = []
    for it in sorted(items, key=lambda x: x["at"]):
        for ln in lanes:
            if ln[-1]["at"] + ln[-1]["dur"] <= it["at"] + 0.001:
                ln.append(it)
                break
        else:
            lanes.append([it])
    return [{"type": typ, "name": f"{prefix} {i + 1}" if len(lanes) > 1 else prefix, "items": ln} for i, ln in enumerate(lanes)]


def finish(out_plan="../capcut/plan.json", grade=True):
    """Run the style checks and write capcut/plan.json. Fix every [WARN] before building."""
    if not AROLL:
        raise SystemExit("set_aroll() first.")
    for t in TEXTS:
        if t.get("_auto_y"):
            _, _, is_face = _visible(t["at"] + min(0.3, t["dur"] / 2))
            if is_face:
                t["y"] = SUB_Y_FACE
    _place_transitions()
    _audit()
    voice, voice_over = [], []
    for p in AROLL:
        path, src = _source_of(p["a"])
        it = {"file": path, "at": p["t"], "dur": p["d"], "from": round(src, 4), "volume": 1.0}
        if _is_voice(p["a"]):
            voice_over.append(it)
        else:
            voice.append({**it, "beauty": False})
    pics = []
    for s in sorted(SHOTS, key=lambda s: s["at"]):
        it = _clean(s)
        if s.get("_kind") == "outro":
            it["grade"] = False
        pics.append(it)
    # Voice-over files are audio only; with no A-roll at all the picture layer becomes the main track.
    tracks = ([{"type": "video", "name": "Voice (A-roll)", "items": voice}] if voice else []) + \
             [{"type": "video", "name": "Hình chính", "items": pics}]
    if voice_over:
        tracks.append({"type": "audio", "name": "Giọng đọc", "items": voice_over})
    tracks += _lanes([_clean(i) for i in IMAGES if i["_kind"] == "shade"], "Shade", "image")
    tracks += _lanes([_clean(i) for i in IMAGES if i["_kind"] != "shade"], "Logo", "image")
    subs = [_clean(t) for t in TEXTS if t["_kind"] == "subtitle"]
    if subs:
        tracks.append({"type": "text", "name": "Phụ đề", "items": sorted(subs, key=lambda x: x["at"])})
    tracks += _lanes([_clean(t) for t in TEXTS if t["_kind"] != "subtitle"], "Chữ", "text")
    tracks += _lanes([_clean(s) for s in SFXS], "SFX", "audio")
    if MUSIC:
        tracks.append({"type": "audio", "name": "BGM", "music": True, "items": [MUSIC]})
    plan = {"canvas": [W, H], "template": TPL_PATH, "grade": grade, "font": FONTS["M"], "tracks": tracks}
    os.makedirs(os.path.dirname(os.path.abspath(out_plan)), exist_ok=True)
    # House loudness standard (voice -16, music bed -28, SFX under voice), shared by every skill.
    sys.path.insert(0, os.path.abspath(os.path.join(_APP_ASSETS, "..", "..", "scripts", "preprocess")))
    from audio_master import master_plan
    for note in master_plan(plan, os.path.join(os.path.dirname(os.path.abspath(out_plan)), "assets", "audio")):
        print("  [AUDIO]", note)
    with open(out_plan, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=2)
    n_b = sum(1 for s in SHOTS if s.get("_kind") == "broll")
    n_f = sum(1 for s in SHOTS if s.get("_kind") == "face")
    print(f"{total():.2f}s | {len(AROLL)} voice cuts | {n_f} face + {n_b} B-roll shots | "
          f"{sum(1 for s in SHOTS if s.get('transition'))} transitions | {len(subs)} subs | "
          f"{len(TEXTS) - len(subs)} titles | {len(SFXS)} SFX -> {os.path.abspath(out_plan)}")
    for w in dict.fromkeys(WARN):
        print("  [WARN]", w)
    return plan
