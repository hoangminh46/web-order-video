"""Plan builder for the BLTK-01 editorial showroom style (capcutMode: "plan").

Style specification:
  - Fast, clean voice-over showcase (~19-24 s, 0.85-1.25 s/shot in body, optional 0.43 s rapid montage in hook).
  - 3-frame (0.10 s) static Cover card at t=0.00-0.10 s: transparent BANLETAIKHO.vn logo at top + 2-tier title.
  - Single primary font: UTM-Bebas (upright ALL-CAPS condensed bold, NO italic), strict 3-color palette
    (#FFFFFF, #000000, #FF3000), sharp-cornered red bars (radius=0.0), NO karaoke subtitles.
  - Adaptive contrast: pure black text (no stroke/shadow) on bright white tiles; white text with soft shadow
    + thin dark stroke on dark/busy showroom backgrounds (`tone="auto"` measures the real frame luminance).
  - Idea-based headlines: 2-6 concise words persisting across 2-4 shots (2-4 s) rather than changing every cut.
  - Clean transitions: ~90% hard cuts + 3-4 warm Light Leak transitions per video (always Hook->Body & CTA->Outro).
  - Real-footage branded Outro (3.5-4.1 s storefront/signboard shots, zero text overlay).
  - Minimal modern SFX (soft pops, dings, chimes, soft transition whoosh; NO cartoon/boxing/glitch sounds).
  - Upbeat corporate funk BGM ("corporate" default).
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
EL = f"{ASSETS_DIR}/el"
LOGO_COVER = f"{EL}/logo_cover.png"
LOGO_BADGE = f"{EL}/logo_badge.png"
HOOK_SHADE = f"{EL}/hook_shade.png"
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
    "corporate": _resolve_asset("music/upbeat_corporate_funk.mp3", "music/bltk/upbeat_corporate_funk.mp3"),
    "fashion": _resolve_asset("music/fashion_fun_funk.mp3", "music/bltk/fashion_fun_funk.mp3"),
    "happy": _resolve_asset("music/happy_upbeat.mp3", "music/bltk/happy_upbeat.mp3"),
    "sunshine": _resolve_asset("music/sunshine_in_your_eyes.mp3", "music/bltk/sunshine_in_your_eyes.mp3"),
}

W, H = 1080, 1920
COVER_DUR = 0.10  # exact 3 frames at 30fps
RED = "#FF3000"
WHITE = "#FFFFFF"
BLACK = "#000000"
SAFE_TOP, SAFE_BOT = 210, 1620
SAFE_RIGHT_X, SAFE_RIGHT_Y = 945, 880
CAPCUT_LINE = 0.922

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
    WARN.append(f"MISSING FONT: '{candidates[0]}' — copy it into {_APP_ASSETS}/fonts.")
    return candidates[0]


FONTS = {
    "B": _find_font(["UTM-Bebas.ttf", "SVN-Bebas Neue.otf", "Montserrat-Bold.otf"]),  # primary upright condensed ALL-CAPS
    "S": _find_font(["SVN-Product Sans Bold.otf", "Montserrat-Bold.otf", "arial.ttf"]),  # rare optional body note only
}

# UTM-Bebas maps U+00B2 (²), U+00B3 (³), U+00B0 (°), U+20AB (₫) to a giant Vietnamese encoding-warning glyph.
_UTM_BAD_MAP = str.maketrans({
    "²": "2",
    "³": "3",
    "°": " DO",
    "₫": "Đ",
    "–": "-",
    "—": "-",
    "“": '"',
    "”": '"',
    "‘": "'",
    "’": "'",
})


def _sanitize_utm(text, upper=True):
    s = str(text).translate(_UTM_BAD_MAP)
    return s.upper() if upper else s


# Clean, modern SFX subset only (no boxing_bell, bonk, cartoon, glitch, paper, fire_whoosh, wow).
_SFX_DIR = _resolve_dir("sfx/bltk", "sfx")
_SFX = {
    "TAP": ("tap.mp3", 1.10),        # soft clean pop/click for headlines & red bars
    "CLICK": ("click.mp3", 0.42),    # crisp subtle tick for typewriter / stat reveal
    "TING": ("ting.mp3", 0.50),      # light bright ding for checklist points & specs
    "DING": ("ding.mp3", 0.60),      # clear chime for Hook opener / key number / price
    "CASH": ("cash.mp3", 0.72),      # price reveal (optional, restrained volume)
    "KIRARIN": ("kirarin2.mp3", 0.42),  # gentle sparkle for showroom / transition accent
    "TWINKLE": ("twinkle.mp3", 0.34),   # airy sparkle for clean feature highlight
    "SWIPE": ("swipe.mp3", 0.58),    # smooth soft whoosh leading Light Leak transitions
}
S = {k: f"{_SFX_DIR}/{f}" for k, (f, _) in _SFX.items() if os.path.exists(f"{_SFX_DIR}/{f}")}
SFX_VOL = {k: v for k, (_, v) in _SFX.items()}

# Transitions: warm Light Leak family only.
TRANSITION_DUR = {
    "light-leak": 0.45,
    "Blissful Flare": 0.55,
    "Glare II": 0.45,
}
TRANSITION_SFX = {
    "light-leak": ("SWIPE", 0.22),
    "Blissful Flare": ("SWIPE", 0.22),
    "Glare II": ("KIRARIN", 0.20),
}

ALLOWED_ANIMS = {"fade", "Fade In", "typewriter", "pop", "letter-drop", "rise", "Showing Up", "Showing Right", None}

CLIPS = json.load(open("clips.json", encoding="utf-8")) if os.path.exists("clips.json") else []
AROLL, SHOTS, IMAGES, TEXTS, SFXS = [], [], [], [], []
MUSIC = {}
_COVER = {"used": False}
_DUR = {}
_LH = {}
_GROUP = [0]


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


# --- time mapping (clips.json / audio.wav raw clock) -----------------------------------------------------------
def _source_of(raw):
    for c in CLIPS:
        if c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3:
            return c["path"].replace("\\", "/"), max(0.0, c["src"] + raw - c["offset"])
    raise SystemExit(f"Raw time {raw:.3f}s is outside clips.json.")


def _is_voice(raw):
    return any(c.get("voice") and c["offset"] - 1e-3 <= raw <= c["offset"] + c["dur"] + 1e-3 for c in CLIPS)


def C(name, sec):
    c = next((c for c in CLIPS if c["name"] == name or os.path.basename(c["path"]) == name), None)
    if c is None:
        raise SystemExit(f"No clip named {name}: {[c['name'] for c in CLIPS]}")
    return c["offset"] + sec - c["src"]


def T(raw):
    for p in AROLL:
        if p["a"] - 1e-3 <= raw <= p["b"] + 1e-3:
            return round(p["t"] + raw - p["a"], 4)
    raise SystemExit(f"Raw {raw:.3f}s is not in the kept A-roll.")


def total():
    return round(AROLL[-1]["t"] + AROLL[-1]["d"], 4) if AROLL else 0.0


def set_aroll(rows):
    """Voice cuts: [(raw_start, raw_end), ...] in speaking order. Trim dead air tightly (0.1-0.25 s pauses)."""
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


def _set_transition(item, name):
    if name not in TRANSITION_DUR:
        WARN.append(f"UNKNOWN TRANSITION '{name}'. BLTK-01 uses warm light-leak only: {sorted(TRANSITION_DUR)}.")
        return
    item["_tin"] = {"name": name, "dur": TRANSITION_DUR[name]}
    snd, lead = TRANSITION_SFX.get(name, (None, 0))
    if snd:
        add_sfx(item["at"] - lead, snd, _auto=True)


def cover(file, src, top_line, red_line, show_logo=True, logo_path=None, dark_top=False, y_top=270):
    """3-frame (0.00-0.10 s) static TikTok/Reels Cover card for BLTK-01.

    Shows a hero still frame + transparent BANLETAIKHO.vn logo at top + 2-tier condensed title (no animation).
    finish() automatically starts the first body/hook shot and any t=0.0 hook text at 0.10 s so nothing collides.
    """
    if _COVER["used"]:
        WARN.append("DUPLICATE COVER: call cover() only once at the start of the video.")
        return None
    _COVER["used"] = True
    path = file.replace("\\", "/")
    if not os.path.exists(path):
        WARN.append(f"MISSING COVER CLIP: {path}")
    SHOTS.append({
        "file": path, "at": 0.0, "dur": COVER_DUR, "from": round(float(src), 4),
        "volume": 0.0, "_kind": "cover",
    })
    if dark_top:
        shade(0.0, COVER_DUR)
    if show_logo:
        lp = (logo_path or LOGO_COVER).replace("\\", "/")
        logo(lp, 0.0, COVER_DUR, x=540, y=130, width=320, fade=False, kind="cover_logo")
    g = _grp()
    tl = _sanitize_utm(top_line)
    rl = _sanitize_utm(red_line)
    ts = fit(tl, "B", 86, 920)
    rs = fit(rl, "B", 86, 880)
    y_red = y_top + gap("B", ts, "B", rs, 24)
    title(tl, 0.0, COVER_DUR, x=540, y=y_top, font="B", size=ts, color=WHITE,
          stroke={"color": BLACK, "width": 0.025}, shadow=0.55, anim=None, kind="cover_text", _group=g)
    red_bar(rl, 0.0, COVER_DUR, x=540, y=y_red, size=rs, anim=None, kind="cover_text", _group=g)
    return COVER_DUR


def broll(file, src, a, b, push=None, amount=1.06, transition=None, speed=None, volume=0.0, kind="broll"):
    """One B-roll shot over timeline [a, b]. Target 0.85-1.25 s/shot in body for snappy BLTK-01 rhythm.

    push defaults to None (real camera/gimbal motion looks cleaner than artificial zoom); pass "out"/"in"
    only on static tripod shots that need subtle movement.
    """
    path = file.replace("\\", "/")
    if not os.path.exists(path):
        WARN.append(f"MISSING BROLL: {path}")
    dur = round(b - a, 4)
    item = {"file": path, "at": round(a, 4), "dur": dur, "from": round(src, 4), "volume": float(volume), "_kind": kind}
    kf = _push_kf(push, dur, amount)
    if kf:
        item["keyframes"] = {"scale": kf}
    if speed and abs(speed - 1.0) > 1e-3:
        item["speed"] = float(speed)
    if transition:
        _set_transition(item, transition)
    SHOTS.append(item)
    return item


def montage(clips, a, b, transition=None):
    """Rapid-fire beat-synced montage (~0.43 s/shot x 4-5 shots) evenly filling [a, b].

    `clips`: list of (file, src) tuples.
    """
    if not clips:
        return []
    step = (b - a) / len(clips)
    made = []
    for i, (fp, src) in enumerate(clips):
        t0 = round(a + i * step, 4)
        t1 = round(b if i == len(clips) - 1 else a + (i + 1) * step, 4)
        made.append(broll(fp, src, t0, t1, push=None, transition=(transition if i == 0 else None), kind="montage"))
    return made


def face(a, b, push=None, amount=1.06, transition=None, beauty=True):
    """Show the speaker on the picture layer (muted; voice track carries audio) for visual demonstration."""
    made = []
    for p in AROLL:
        s0, s1 = max(a, p["t"]), min(b, p["t"] + p["d"])
        if s1 - s0 < 0.04:
            continue
        if _is_voice(p["a"]):
            WARN.append(f"FACE ON VOICE-OVER {s0:.2f}-{s1:.2f}s: voice-over has no picture — cover with broll().")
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
    if transition:
        _set_transition(made[0], transition)
    SHOTS.extend(made)
    return made


def outro_shots(clips, a, b=None, transition="light-leak"):
    """Branded real-footage Outro (3.5-4.1 s storefront/signboard shots, NO text overlay).

    Enters with a warm `light-leak` transition.
    `clips`: list of (file, src) or (file, src, weight) tuples.
    """
    end_t = total() if b is None else float(b)
    if not clips or end_t <= a:
        WARN.append("INVALID OUTRO: provide 2-3 storefront/signboard clips covering the closing address.")
        return []
    weights = [c[2] if len(c) >= 3 else 1.0 for c in clips]
    wsum = sum(weights)
    cur = float(a)
    made = []
    for i, c in enumerate(clips):
        fp, src = c[0], c[1]
        nxt = end_t if i == len(clips) - 1 else round(cur + (end_t - a) * (weights[i] / wsum), 4)
        made.append(broll(fp, src, cur, nxt, push=None, transition=(transition if i == 0 else None), kind="outro"))
        cur = nxt
    return made


# --- text engine -----------------------------------------------------------------------------------------------
def _fp(f):
    return FONTS.get(f, f).replace("\\", "/")


def _metric_lh(font):
    if font not in _LH:
        try:
            a, d = ImageFont.truetype(_fp(font), 100).getmetrics()
            _LH[font] = (a + d) / 100.0
        except OSError:
            _LH[font] = 1.14
    return _LH[font]


def lh(font):
    return CAPCUT_LINE


def text_w(text, font="B", size=88):
    try:
        f = ImageFont.truetype(_fp(font), max(8.0, size * CAPCUT_LINE / _metric_lh(font)))
        return max(f.getlength(ln) for ln in str(text).split("\n"))
    except OSError:
        return len(str(text)) * size * 0.48


def gap(font1, size1, font2, size2, pad=18):
    return 0.5 * lh(font1) * size1 + 0.5 * lh(font2) * size2 + pad


def maxw(y):
    return 780 if y > 860 else 940


def fit(text, font, size, max_w):
    s = float(size)
    while s > 24 and text_w(text, font, s) > max_w:
        s -= 2
    return round(s, 1)


def title(text, a, b, x=540, y=380, font="B", size=88, color=WHITE, anim="fade", out=None,
          stroke=None, shadow=None, bg=None, align="center", sfx=None, kind="title", _group=None, _auto_tone=False):
    """Native upright text layer (UTM-Bebas by default, italic is always False in BLTK-01)."""
    if font == "B":
        text = _sanitize_utm(text, upper=True)
    if b <= a:
        WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {text}")
    if anim not in ALLOWED_ANIMS:
        WARN.append(f"OFF-STYLE ANIM '{anim}' at {a:.2f}s — BLTK-01 uses fade / typewriter / pop / letter-drop / None.")
    if shadow is None:
        shadow = 0.55 if (color.upper() == WHITE and not bg) else False
    wid = text_w(text, font, size)
    nl = str(text).count("\n") + 1
    item = {
        "at": round(a, 4), "dur": round(b - a, 4), "x": round(x, 1), "y": round(y, 1), "size": round(size, 1),
        "color": color, "font": _fp(font), "align": align, "tracking": 0.0, "italic": False,
        "text": str(text), "shadow": shadow if shadow else False,
        "_kind": kind, "_wid": wid + (size * 0.60 if bg else 0), "_nl": nl, "_group": _group,
        "_bg": bool(bg), "_lh": lh(font), "_auto_tone": bool(_auto_tone),
        "_label": str(text).replace("\n", " | "),
    }
    if bg:
        item["bg"] = bg
    if stroke:
        item["stroke"] = stroke
    if anim:
        item["in"] = anim
    if out:
        item["out"] = out
    if align == "center" and (x - item["_wid"] / 2 < 14 or x + item["_wid"] / 2 > W - 14):
        WARN.append(f"TOO WIDE ({item['_wid']:.0f}px at x={x:.0f}): {item['_label']} — shorten or use fit().")
    TEXTS.append(item)
    if sfx:
        add_sfx(a, sfx)
    return item


def red_bar(text, a, b, x=540, y=380, size=88, anim="fade", sfx=None, kind="title", _group=None):
    """Signature BLTK-01 sharp-cornered #FF3000 bar (radius=0.0) with upright white UTM-Bebas text."""
    return title(
        text, a, b, x=x, y=y, font="B", size=size, color=WHITE, anim=anim,
        # height 0.04: samples pad ~0.095×size above/below the caps (CapCut default 0.14 gave ~37px).
        bg={"color": RED.lower(), "alpha": 1.0, "radius": 0.0, "height": 0.04}, shadow=False, stroke=None,
        sfx=sfx, kind=kind, _group=_group,
    )


def bar(text, a, b, x=540, y=380, size=88, anim="fade", sfx="TAP"):
    """Solo sharp red bar for a short spec / point / price (2-6 words, persists across 2-4 shots)."""
    txt = _sanitize_utm(text)
    sz = fit(txt, "B", size, maxw(y) - 60)
    return red_bar(txt, a, b, x=x, y=y, size=sz, anim=anim, sfx=sfx)


def clean(text, a, b, x=540, y=540, size=92, tone="auto", anim="fade", sfx=None, align="center", _group=None):
    """Single clean headline adapting to background luminance:
    - tone="dark": pure black #000000, NO stroke, NO shadow (editorial print on white tiles).
    - tone="light": white #FFFFFF with subtle dark stroke (0.025) + soft drop shadow (0.55).
    - tone="auto": automatically selects black on bright tiles (luma >= 165) or white on dark/busy shots in finish().
    """
    txt = _sanitize_utm(text)
    sz = fit(txt, "B", size, maxw(y))
    if tone == "dark":
        return title(txt, a, b, x=x, y=y, font="B", size=sz, color=BLACK, stroke=None, shadow=False,
                     anim=anim, sfx=sfx, align=align, _group=_group, _auto_tone=False)
    return title(txt, a, b, x=x, y=y, font="B", size=sz, color=WHITE,
                 stroke={"color": BLACK, "width": 0.025}, shadow=0.55,
                 anim=anim, sfx=sfx, align=align, _group=_group, _auto_tone=(tone == "auto"))


def stack(top, red_text, a, b, x=540, y=370, top_size=90, red_size=88, tone="auto",
          anim="fade", red_anim=None, stagger=0.0, sfx="TAP"):
    """2-tier stacked headline: adaptive white/black top line + sharp #FF3000 bar underneath.

    The workhorse layout for hooks, key points, price reveals, and mini-CTAs.
    Use `stagger` (e.g. 0.7 s) when the red bar answers/punches after the lead line.
    """
    g = _grp()
    tl, rl = _sanitize_utm(top), _sanitize_utm(red_text)
    ts = fit(tl, "B", top_size, maxw(y))
    rs = fit(rl, "B", red_size, maxw(y + 100) - 60)
    y_red = y + gap("B", ts, "B", rs, 24)
    t1 = clean(tl, a, b, x=x, y=y, size=ts, tone=tone, anim=anim, sfx=None, _group=g)
    a_red = min(b - 0.15, a + max(0.0, float(stagger)))
    t2 = red_bar(rl, a_red, b, x=x, y=y_red, size=rs, anim=(anim if red_anim is None else red_anim), sfx=None, _group=g)
    if sfx:
        add_sfx(a, sfx)
        if stagger >= 0.4:
            add_sfx(a_red, "TING")
    return t1, t2


def inline(left_text, red_text, a, b, x=540, y=360, size=88, tone="auto", anim="fade", sfx="TAP"):
    """Single-row inline split: adaptive white/black lead on left + sharp red bar on right.

    Examples: `ĐA DẠNG` [KHỔ GẠCH], `KHU ỐP MẪU` [THỰC TẾ], `LÁT NỀN` [PHÒNG KHÁCH].
    """
    g = _grp()
    lt, rt = _sanitize_utm(left_text), _sanitize_utm(red_text)
    sz = float(size)
    box_pad = 54.0
    sep = 22.0
    while sz > 36 and (text_w(lt, "B", sz) + text_w(rt, "B", sz) + box_pad + sep) > maxw(y):
        sz -= 2
    sz = round(sz, 1)
    lw = text_w(lt, "B", sz)
    rw = text_w(rt, "B", sz) + box_pad
    tot = lw + sep + rw
    x_left = x - tot / 2 + lw / 2
    x_right = x + tot / 2 - rw / 2
    t1 = clean(lt, a, b, x=x_left, y=y, size=sz, tone=tone, anim=anim, sfx=None, _group=g)
    t2 = red_bar(rt, a, b, x=x_right, y=y, size=sz, anim=anim, sfx=None, _group=g)
    if sfx:
        add_sfx(a, sfx)
    return t1, t2


def hook_number(num, top_line, red_line, end, a=0.0, y=470, anim="fade", sfx="DING"):
    """Numbered hook: giant number on the left + 2-tier white line and sharp red bar stacked on the right."""
    g = _grp()
    ns_txt, tl, rl = _sanitize_utm(num), _sanitize_utm(top_line), _sanitize_utm(red_line)
    num_size = 250
    num_w = text_w(ns_txt, "B", num_size)
    right_max = 600
    ts = fit(tl, "B", 118, right_max)
    rs = fit(rl, "B", 78, right_max - 50)
    right_w = max(text_w(tl, "B", ts), text_w(rl, "B", rs) + 46)
    sep = 28
    tot = num_w + sep + right_w
    left_edge = 540 - tot / 2
    x_num = left_edge + num_w / 2
    x_right = left_edge + num_w + sep + right_w / 2
    y_top = y - gap("B", ts, "B", rs, 22) * 0.45
    y_red = y_top + gap("B", ts, "B", rs, 22)
    t_num = title(ns_txt, a, end, x=x_num, y=y + 8, font="B", size=num_size, color=WHITE,
                  stroke={"color": BLACK, "width": 0.035}, shadow=0.55, anim=anim, _group=g)
    t_top = title(tl, a, end, x=x_right, y=y_top, font="B", size=ts, color=WHITE,
                  stroke={"color": BLACK, "width": 0.025}, shadow=0.55, anim=anim, _group=g)
    t_red = red_bar(rl, a, end, x=x_right, y=y_red, size=rs, anim=anim, _group=g)
    if sfx:
        add_sfx(a, sfx)
    return t_num, t_top, t_red


def poster_words(lines, a, b, x=240, y=680, size=148, tone="dark", anim="typewriter", sfx="CLICK"):
    """Editorial stacked words on bright negative space (e.g. 'GẠCH\\nKHỔ\\nLỚN')."""
    txt = "\n".join(_sanitize_utm(ln) for ln in lines) if isinstance(lines, (list, tuple)) else _sanitize_utm(lines)
    sz = fit(txt, "B", size, 480 if x < 420 else maxw(y))
    return clean(txt, a, b, x=x, y=y, size=sz, tone=tone, anim=anim, sfx=sfx)


def poster_stat(lead, big_num, unit, a, b, x=260, y=960, tone="dark", anim="typewriter", impact_at=None, sfx="CLICK"):
    """Editorial vertical stat stack (e.g. '1 VIÊN KHOẢNG / 46 / KG' on bright tile space next to speaker)."""
    g = _grp()
    l_txt, n_txt, u_txt = _sanitize_utm(lead), _sanitize_utm(big_num), _sanitize_utm(unit)
    ls = fit(l_txt, "B", 68, 420)
    ns = fit(n_txt, "B", 230, 420)
    us = fit(u_txt, "B", 185, 420)
    y_lead = y - gap("B", ls, "B", ns, 12)
    y_unit = y + gap("B", ns, "B", us, 6)
    a_num = a if impact_at is None else max(a, float(impact_at))
    t1 = clean(l_txt, a, b, x=x, y=y_lead, size=ls, tone=tone, anim=anim, sfx=sfx, _group=g)
    t2 = clean(n_txt, a_num, b, x=x, y=y, size=ns, tone=tone, anim="pop", sfx="DING", _group=g)
    t3 = clean(u_txt, a_num, b, x=x, y=y_unit, size=us, tone=tone, anim="pop", sfx=None, _group=g)
    return t1, t2, t3


def poster_spec(main_spec, sub_unit, a, b, x=540, y=620, size=200, tone="dark", anim=None, sfx=None):
    """Hero centered spec on clean bright tile (e.g. '120x180' + small right-aligned 'CM')."""
    g = _grp()
    m_txt, u_txt = _sanitize_utm(main_spec), _sanitize_utm(sub_unit)
    ms = fit(m_txt, "B", size, 860)
    us = round(ms * 0.42, 1)
    mw = text_w(m_txt, "B", ms)
    uw = text_w(u_txt, "B", us)
    t1 = clean(m_txt, a, b, x=x, y=y, size=ms, tone=tone, anim=anim, sfx=sfx, _group=g)
    t2 = clean(u_txt, a, b, x=x + mw / 2 - uw / 2, y=y + gap("B", ms, "B", us, 4), size=us, tone=tone, anim=anim, _group=g)
    return t1, t2


def note_sub(a, b, text, y=1260, size=42):
    """Rare optional short explanatory note on a 55% black box (only when a sentence has no keyword headline).
    Keep <= 2 lines, lowercase natural phrasing; NEVER use across the whole video.
    """
    words = str(text).split()
    line = str(text)
    if text_w(line, "S", size) > 740 and len(words) > 1:
        best = None
        for i in range(1, len(words)):
            l1, l2 = " ".join(words[:i]), " ".join(words[i:])
            m = max(text_w(l1, "S", size), text_w(l2, "S", size))
            if best is None or m < best[0]:
                best = (m, f"{l1}\n{l2}")
        line = best[1]
    return title(
        line, a, b, x=540, y=y, font="S", size=size, color=WHITE, anim=None,
        shadow=False, bg={"color": "#000000", "alpha": 0.55, "radius": 0.15}, kind="note_sub",
    )


def logo(path, a, b, x, y, width, fade=False, kind="logo", _group=None):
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
        it["keyframes"] = {"opacity": [[0.0, 0.0], [round(min(0.4, dur * 0.3), 3), 1.0]]}
    IMAGES.append(it)
    return it


def shade(a, b):
    return logo(HOOK_SHADE, a, b, x=540, y=960, width=1080, fade=False, kind="shade")


# --- sound -----------------------------------------------------------------------------------------------------
def add_sfx(t, name, vol=None, dur=None, _auto=False):
    path = S.get(name, name).replace("\\", "/")
    if not os.path.exists(path):
        raise SystemExit(f"Unknown SFX '{name}'. BLTK-01 clean SFX keys: {sorted(S)}")
    at = round(max(0.0, t), 4)
    dup = next((x for x in SFXS if x["file"] == path and abs(x["at"] - at) < 0.12), None)
    if dup:
        return dup
    nat = _probe_dur(path)
    use = round(min(nat, dur) if dur else nat, 3)
    if total() and at + use > total():
        use = round(max(0.05, total() - at), 3)
    it = {"file": path, "at": at, "dur": use, "volume": float(vol if vol is not None else SFX_VOL.get(name, 0.55)),
          "_name": name, "_auto": _auto}
    if use < nat - 0.05:
        it["fadeOut"] = round(min(0.25, use * 0.4), 3)
    SFXS.append(it)
    return it


def music(name="corporate", src=0.0, vol=0.28, fade_in=0.0, fade_out=0.7, path=None):
    """Upbeat corporate funk BGM ("corporate" default)."""
    p = (path or BGM.get(name, name)).replace("\\", "/")
    if not os.path.exists(p):
        WARN.append(f"MISSING BGM: {p}")
    avail = _probe_dur(p)
    end_t = total()
    if avail and src + end_t > avail:
        if end_t > avail:
            WARN.append(f"BGM TOO SHORT ({avail:.1f}s < {end_t:.1f}s): pick another track ({sorted(BGM)}).")
        src = max(0.0, avail - end_t)
    MUSIC.update({"file": p, "at": 0.0, "dur": round(end_t, 4), "from": round(src, 4), "volume": float(vol),
                  "fadeIn": fade_in, "fadeOut": fade_out})


# --- geometry, adaptive contrast & audit -----------------------------------------------------------------------
def _box(t):
    w = max(40.0, t["_wid"] + (20 if t["_bg"] else 10))
    h = t["size"] * t["_nl"] * t.get("_lh", CAPCUT_LINE) + (18 if t["_bg"] else 4)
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
    p, s, is_face = _visible(t)
    if not p:
        return 380
    cy, _ = best_y_for(p, s, region=region, with_motion=is_face)
    return cy


def _apply_cover_offset():
    """If cover() occupies 0.00-0.10 s, neatly trim any first non-cover shot and shift any t=0 hook text to 0.10 s."""
    if not _COVER["used"]:
        return
    for s in SHOTS:
        if s.get("_kind") == "cover":
            continue
        if s["at"] < COVER_DUR - 1e-4:
            shift = COVER_DUR - s["at"]
            if s["dur"] > shift + 0.05:
                sp = s.get("speed", 1.0)
                s["at"] = COVER_DUR
                s["from"] = round(s["from"] + shift * sp, 4)
                s["dur"] = round(s["dur"] - shift, 4)
                if s.get("keyframes", {}).get("scale"):
                    s["keyframes"]["scale"][-1][0] = min(s["keyframes"]["scale"][-1][0], s["dur"])
    for t in TEXTS:
        if t.get("_kind") == "cover_text":
            continue
        if t["at"] < COVER_DUR - 1e-4:
            shift = COVER_DUR - t["at"]
            if t["dur"] > shift + 0.05:
                t["at"] = COVER_DUR
                t["dur"] = round(t["dur"] - shift, 4)
    for im in IMAGES:
        if im.get("_kind") in ("cover_logo", "shade") and im["at"] < COVER_DUR and im["dur"] <= COVER_DUR + 1e-3:
            continue
        if im["at"] < COVER_DUR - 1e-4 and im["dur"] > COVER_DUR + 0.05:
            shift = COVER_DUR - im["at"]
            im["at"] = COVER_DUR
            im["dur"] = round(im["dur"] - shift, 4)


def _resolve_auto_tone():
    """Switch tone='auto' headlines to pure black (#000000, no stroke/shadow) on bright tile frames (luma >= 165)."""
    for t in TEXTS:
        if not t.get("_auto_tone") or t["_bg"]:
            continue
        sample_t = min(t["at"] + 0.35, t["at"] + t["dur"] / 2)
        vp, vs, _ = _visible(sample_t)
        if not vp or not os.path.exists(vp):
            continue
        st = analyze_crop(vp, vs, *_box(t))
        if st and (st["luma"] >= 165 or st["bright_pct"] >= 0.55):
            t["color"] = BLACK
            t["shadow"] = False
            t.pop("stroke", None)


def _place_transitions():
    shots = sorted(SHOTS, key=lambda s: s["at"])
    for prev, cur in zip(shots, shots[1:]):
        if cur.get("_tin"):
            if abs(prev["at"] + prev["dur"] - cur["at"]) < 0.05:
                prev["transition"] = cur["_tin"]
            else:
                WARN.append(f"TRANSITION DROPPED at {cur['at']:.2f}s: no shot ends right before it.")
    if shots and shots[0].get("_tin"):
        WARN.append("TRANSITION DROPPED on the first shot.")


def _audit():
    shots = sorted(SHOTS, key=lambda s: s["at"])
    cur = 0.0
    for s in shots:
        if s["at"] > cur + 0.04:
            WARN.append(f"PICTURE GAP {cur:.2f}-{s['at']:.2f}s — cover with broll() / outro_shots().")
        if s["at"] < cur - 0.04:
            WARN.append(f"PICTURE OVERLAP at {s['at']:.2f}s ({os.path.basename(s['file'])}).")
        cur = max(cur, s["at"] + s["dur"])
        if s.get("_kind") == "broll" and s["dur"] > 2.6:
            WARN.append(f"LONG SHOT {s['dur']:.2f}s at {s['at']:.2f}s — BLTK-01 cuts fast (~0.85-1.25 s/shot); split it.")
    if cur < total() - 0.05:
        WARN.append(f"PICTURE ENDS at {cur:.2f}s < {total():.2f}s.")

    if not _COVER["used"]:
        WARN.append("NO COVER: BLTK-01 opens with a 3-frame static cover() card at 0.00-0.10 s.")

    outro_list = [s for s in shots if s.get("_kind") == "outro"]
    if outro_list:
        outro_start = min(s["at"] for s in outro_list)
        for t in TEXTS:
            if t["at"] + t["dur"] > outro_start + 0.05 and t["_kind"] != "cover_text":
                WARN.append(f"TEXT ON OUTRO at {t['at']:.2f}s ('{t['_label']}') — keep storefront Outro clean with no text.")

    sys.path.insert(0, os.path.abspath(os.path.join(_APP_ASSETS, "..", "..", "scripts", "preprocess")))
    from speech_gaps import pause_warnings
    covers = [(s["at"], s["at"] + s["dur"]) for s in shots if s.get("_kind") != "face"]
    marks = [(s["at"], "shot cut") for s in shots[1:]] + [(t["at"], f"text '{t['_label']}'") for t in TEXTS if t["_kind"] != "cover_text"]
    WARN.extend(pause_warnings([dict(p, voice=_is_voice(p["a"])) for p in AROLL], covers, marks))

    trans = [s for s in shots if s.get("transition")]
    cuts = max(1, len(shots) - 1)
    if not trans:
        WARN.append("NO TRANSITION: add warm 'light-leak' at Hook->Body, major section breaks, and CTA->Outro (3-4 per video).")
    elif len(trans) > max(5, int(cuts * 0.40)):
        WARN.append(f"TOO MANY TRANSITIONS ({len(trans)}/{cuts} cuts) — BLTK-01 keeps ~90% hard cuts, only 3-4 Light Leaks.")

    if total() > 6:
        rate = len(SFXS) / total()
        if rate < 0.18:
            WARN.append(f"FEW SFX ({len(SFXS)} in {total():.0f}s) — place 1 clean SFX per headline change / Light Leak (~2.5-3.5 s).")
        if rate > 0.65:
            WARN.append(f"TOO MANY SFX ({len(SFXS)} in {total():.0f}s) — keep BLTK-01 minimal and clean.")
    stamps = sorted(s["at"] for s in SFXS)
    for p, q in zip(stamps, stamps[1:]):
        if q - p < 0.10:
            WARN.append(f"SFX STACK at {q:.2f}s — two sounds overlap; drop one.")

    # Style discipline: fonts, palette, note_sub limit
    fonts = {os.path.basename(t["font"]) for t in TEXTS}
    extra = fonts - {os.path.basename(FONTS[k]) for k in FONTS}
    if extra:
        WARN.append(f"OFF-STYLE FONT {sorted(extra)} — use UTM-Bebas ('B') only.")
    cols = {t["color"].upper() for t in TEXTS}
    if cols - {WHITE, BLACK, RED}:
        WARN.append(f"OFF-PALETTE COLOR {sorted(cols - {WHITE, BLACK, RED})} — #FFFFFF, #000000 and #FF3000 only.")
    n_notes = sum(1 for t in TEXTS if t["_kind"] == "note_sub")
    if n_notes > 3:
        WARN.append(f"TOO MANY SUBTITLES ({n_notes}) — BLTK-01 uses concise 2-6 word headlines, not running subtitles.")

    # Layout, safe-zone & collisions
    items = [dict(kind=t["_kind"], label=t["_label"], a=t["at"], b=t["at"] + t["dur"], box=_box(t), g=t["_group"],
                  bg=t["_bg"], color=t["color"]) for t in TEXTS]
    items += [dict(kind=im["_kind"], label=os.path.basename(im["file"]), a=im["at"], b=im["at"] + im["dur"],
                   box=_ibox(im), g=im.get("_group"), bg=True, color=None) for im in IMAGES if im["_kind"] != "shade"]
    for i, it in enumerate(items):
        x0, y0, x1, y1 = it["box"]
        if it["kind"] not in ("cover_logo", "cover_text", "logo"):
            if y0 < SAFE_TOP or y1 > SAFE_BOT:
                WARN.append(f"SAFE_ZONE y={y0:.0f}-{y1:.0f} at {it['a']:.2f}s: {it['label']}")
            if x1 > SAFE_RIGHT_X and y1 > SAFE_RIGHT_Y:
                WARN.append(f"SAFE_ZONE RIGHT-UI at {it['a']:.2f}s: {it['label']}")
        for o in items[i + 1:]:
            if min(it["b"], o["b"]) - max(it["a"], o["a"]) <= 0.02:
                continue
            same = it["g"] and it["g"] == o["g"]
            if _hit(it["box"], o["box"], 0.0 if same else 14.0):
                WARN.append(f"{'TIGHT STACK' if same else 'COLLISION'} at {max(it['a'], o['a']):.2f}s: '{it['label']}' <-> '{o['label']}'")

    # Contrast & speaker face check
    for t in TEXTS:
        if t["_bg"] or t["_kind"] == "cover_text":
            continue
        vp, vs, is_face = _visible(min(t["at"] + 0.35, t["at"] + t["dur"] / 2))
        if not vp or not os.path.exists(vp):
            continue
        st = analyze_crop(vp, vs, *_box(t))
        if not st:
            continue
        if t["color"].upper() == WHITE and (st["luma"] > 180 or st["bright_pct"] > 0.55):
            WARN.append(f"LOW_CONTRAST WHITE at {t['at']:.2f}s (luma={st['luma']:.0f}): '{t['_label']}' — use tone='dark' or red_bar.")
        if t["color"].upper() == BLACK and st["luma"] < 105:
            WARN.append(f"LOW_CONTRAST BLACK at {t['at']:.2f}s (luma={st['luma']:.0f}): '{t['_label']}' — use tone='light' or red_bar.")
        share = st.get("person_pct") if st.get("person_pct") is not None else 0.0
        if is_face and share > 0.12:
            WARN.append(f"PERSON_OVERLAP at {t['at']:.2f}s ({share*100:.0f}%): '{t['_label']}' — move to clean side or upper zone.")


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
    """Apply cover offset, auto-contrast, audit style rules, master audio, and export capcut/plan.json."""
    if not AROLL:
        raise SystemExit("set_aroll() first.")
    _apply_cover_offset()
    _resolve_auto_tone()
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

    pics = [_clean(s) for s in sorted(SHOTS, key=lambda s: s["at"])]
    tracks = ([{"type": "video", "name": "Voice (A-roll)", "items": voice}] if voice else []) + \
             [{"type": "video", "name": "Hình chính", "items": pics}]
    if voice_over:
        tracks.append({"type": "audio", "name": "Giọng đọc", "items": voice_over})
    tracks += _lanes([_clean(i) for i in IMAGES if i["_kind"] == "shade"], "Shade", "image")
    tracks += _lanes([_clean(i) for i in IMAGES if i["_kind"] != "shade"], "Logo", "image")
    tracks += _lanes([_clean(t) for t in TEXTS], "Chữ", "text")
    tracks += _lanes([_clean(s) for s in SFXS], "SFX", "audio")
    if MUSIC:
        tracks.append({"type": "audio", "name": "BGM", "music": True, "items": [MUSIC]})

    plan = {"canvas": [W, H], "template": TPL_PATH, "grade": grade, "font": FONTS["B"], "tracks": tracks}
    os.makedirs(os.path.dirname(os.path.abspath(out_plan)), exist_ok=True)
    sys.path.insert(0, os.path.abspath(os.path.join(_APP_ASSETS, "..", "..", "scripts", "preprocess")))
    from audio_master import master_plan
    for note in master_plan(plan, os.path.join(os.path.dirname(os.path.abspath(out_plan)), "assets", "audio")):
        print("  [AUDIO]", note)
    with open(out_plan, "w", encoding="utf-8") as f:
        json.dump(plan, f, ensure_ascii=False, indent=2)

    n_b = sum(1 for s in SHOTS if s.get("_kind") in ("broll", "montage", "outro"))
    n_f = sum(1 for s in SHOTS if s.get("_kind") == "face")
    print(f"{total():.2f}s | cover={'YES' if _COVER['used'] else 'NO'} | {len(AROLL)} voice cuts | "
          f"{n_f} face + {n_b} B-roll/outro shots | {sum(1 for s in SHOTS if s.get('transition'))} light-leaks | "
          f"{len(TEXTS)} text items | {len(SFXS)} SFX -> {os.path.abspath(out_plan)}")
    for w in dict.fromkeys(WARN):
        print("  [WARN]", w)
    return plan
