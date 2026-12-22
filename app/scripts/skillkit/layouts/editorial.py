"""Layout library "editorial": sharp red bars, stacked / inline headlines, poster words and stats, 3-frame cover,
real-footage outro, black or white text picked from the picture behind it. First made for BLTK showroom videos.

Any style can use it: `from layouts.editorial import *` and close the plan with finish(), or
`from layouts import editorial` and call its text layouts (stack, inline, bar, clean, poster_*...) next to another
library or plancore.Plan, whose finish() then draws them too.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from plancore import *  # noqa: E402,F401,F403
from scan_zones import analyze_crop, best_y_for  # noqa: E402

TPL_PATH = SHARED_TPL
ROOTS = SHARED_DIRS or [SHARED_ASSETS]
HOOK_SHADE = f"{SHARED_ASSETS}/overlays/hook_shade.png"


def _resolve_asset(*rels):
    return find_asset(ROOTS, *rels)


def _resolve_dir(*rels):
    return find_asset(ROOTS, *rels, isdir=True)


LOGO_COVER = _resolve_asset("logos/bltk_cover.png")
LOGO_BADGE = _resolve_asset("logos/bltk_badge.png")

BGM = {
    "corporate": _resolve_asset("music/bltk/upbeat_corporate_funk.mp3"),
    "fashion": _resolve_asset("music/bltk/fashion_fun_funk.mp3"),
    "happy": _resolve_asset("music/bltk/happy_upbeat.mp3"),
    "sunshine": _resolve_asset("music/bltk/sunshine_in_your_eyes.mp3"),
}
# The editor's own BLTK track ("Product reveal" from the CapCut library): shared copy first, else CapCut's music cache.
_REVEAL_ID = "64d1409f8404a4d9b83f29ea32927ad5.mp3"
_REVEAL = next((p for p in [
    _resolve_asset("music/bltk/product_reveal.mp3"),
    os.path.expanduser(f"~/Movies/CapCut/User Data/Cache/music/{_REVEAL_ID}"),
    os.path.expanduser(f"~/Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data/Cache/music/{_REVEAL_ID}"),
    os.path.join(os.environ["LOCALAPPDATA"], "CapCut", "User Data", "Cache", "music", _REVEAL_ID) if os.environ.get("LOCALAPPDATA") else "",
] if p and os.path.exists(p)), None)
if _REVEAL:
    BGM["reveal"] = _REVEAL.replace("\\", "/")

COVER_DUR = 0.10  # exact 3 frames at 30fps
# Picked per order on the order form; these are the defaults.
RED = order_color("accent", "#FF3000")
WHITE = order_color("text", "#FFFFFF")
BLACK = order_color("dark", "#000000")

FONTS = {
    "B": find_font([*filter(None, [SKILL_STYLE.get("font")]), "UTM-Bebas.ttf", "SVN-Bebas Neue.otf", "Montserrat-Bold.otf"], ROOTS),
    "S": find_font(["SVN-Product Sans Bold.otf", "Montserrat-Bold.otf", "arial.ttf"], ROOTS),
}

# UTM-Bebas maps U+00B2 (²), U+00B3 (³), U+00B0 (°), U+20AB (₫) to a giant Vietnamese encoding-warning glyph.
_UTM_BAD_MAP = str.maketrans({
    "²": "2", "³": "3", "°": " DO", "₫": "Đ",
    "–": "-", "—": "-", "“": '"', "”": '"', "‘": "'", "’": "'",
})


def _sanitize_utm(text, upper=True):
    s = str(text).translate(_UTM_BAD_MAP)
    return s.upper() if upper else s


_SFX_DIR = _resolve_dir("sfx/bltk")
_SFX = {
    "TAP": ("tap.mp3", 1.10),
    "CLICK": ("click.mp3", 0.42),
    "TING": ("ting.mp3", 0.50),
    "DING": ("ding.mp3", 0.60),
    "CASH": ("cash.mp3", 0.72),
    "KIRARIN": ("kirarin2.mp3", 0.42),
    "TWINKLE": ("twinkle.mp3", 0.34),
    "SWIPE": ("swipe.mp3", 0.58),
    "FIRE_WHOOSH": ("fire_whoosh.mp3", 0.80),
    "KASHA": ("kasha.mp3", 0.62),
    "CORRECT": ("correct.mp3", 0.62),
    "GLITTER": ("glitter.mp3", 0.42),
    "BOXING_BELL": ("boxing_bell.mp3", 0.62),
}
_BANNED_SFX = tuple(w.strip().lower() for w in (SKILL_STYLE.get("banned_sfx") or "boxing, bonk, cartoon, glitch, wow").split(",") if w.strip())
S = {k: f"{_SFX_DIR}/{f}" for k, (f, _) in _SFX.items()
     if os.path.exists(f"{_SFX_DIR}/{f}") and not any(bad in f for bad in _BANNED_SFX)}
SFX_VOL = {k: v for k, (_, v) in _SFX.items()}

TRANSITION_DUR = {"light-leak": 0.45, "Blissful Flare": 0.55, "Glare II": 0.45}
_LEAK_SFX = str(SKILL_STYLE.get("transition_sfx") or "SWIPE").upper()
TRANSITION_SFX = {"light-leak": (_LEAK_SFX, 0.22), "Blissful Flare": (_LEAK_SFX, 0.22), "Glare II": ("KIRARIN", 0.20)}
# anim="fade" means "this style's usual entrance"; the skill's header may name another one and its length.
TEXT_ANIM = SKILL_STYLE.get("text_anim") or "fade"
TEXT_ANIM_DUR = style_number("text_anim_dur", None)
MAX_SHOT = style_number("max_shot", 2.6)
ALLOWED_ANIMS = {TEXT_ANIM, "fade", "Fade In", "typewriter", "pop", "letter-drop", "rise", "Showing Up", "Showing Right", None}

SHOTS, IMAGES, TEXTS, SFXS = [], [], [], []
MUSIC = {}
_COVER = {"used": False}


# --- picture layer ---------------------------------------------------------------------------------------------
def _set_transition(item, name):
    if name not in TRANSITION_DUR:
        WARN.append(f"UNKNOWN TRANSITION '{name}'. the editorial style uses warm light-leak only: {sorted(TRANSITION_DUR)}.")
        return
    item["_tin"] = {"name": name, "dur": TRANSITION_DUR[name]}
    snd, lead = TRANSITION_SFX.get(name, (None, 0))
    if snd:
        add_sfx(item["at"] - lead, snd, _auto=True)


def cover(file, src, top_line, red_line, show_logo=True, logo_path=None, dark_top=False, y_top=345):
    """3-frame (0.00-0.10 s) static TikTok/Reels cover card."""
    if _COVER["used"]:
        WARN.append("DUPLICATE COVER: call cover() only once at the start of the video.")
        return None
    _COVER["used"] = True
    item = make_broll_item(file, src, 0.0, COVER_DUR)
    item["_kind"] = "cover"
    SHOTS.append(item)
    if dark_top:
        shade(0.0, COVER_DUR)
    if show_logo:
        lp = (logo_path or LOGO_COVER).replace("\\", "/")
        logo(lp, 0.0, COVER_DUR, x=540, y=130, width=320, fade=False, kind="cover_logo")
    tl, rl = _sanitize_utm(top_line), _sanitize_utm(red_line)
    ts, rs = fit(tl, "B", 86, 920), fit(rl, "B", 86, 880)
    y_red = y_top + gap("B", ts, "B", rs, 24)
    title(tl, 0.0, COVER_DUR, x=540, y=y_top, font="B", size=ts, color=WHITE,
          stroke={"color": BLACK, "width": 0.025}, shadow=0.55, anim=None, kind="cover_text")
    red_bar(rl, 0.0, COVER_DUR, x=540, y=y_red, size=rs, anim=None, kind="cover_text")
    return COVER_DUR


def _scaled_push(push, zoom, amount):
    """Combine static zoom with optional push ('in'/'out'/tuple) cleanly."""
    if not push:
        return None
    if abs(float(zoom) - 1.0) > 1e-4:
        if push == "in":
            return (1.0, float(amount))
        if push == "out":
            return (float(amount), 1.0)
    return push


def broll(file, src, a, b, push=None, amount=1.06, zoom=1.0, ox=0.0, oy=0.0, transition=None, speed=None, volume=0.0, kind="broll", push_dur=None):
    """One B-roll shot over timeline [a, b]. Target 0.85-1.25 s/shot in body.
    Use zoom/ox/oy sparingly to crop cleanly into tile texture or away from edge labels/plates.
    Use push='in'/'out' (amount=1.05-1.06) only for static-camera shots; push=(1.8, 1.0), push_dur=0.33 is a hook punch."""
    x = (W / 2 + float(ox) * W / 2) if abs(float(ox)) > 1e-4 else None
    y = (H / 2 - float(oy) * H / 2) if abs(float(oy)) > 1e-4 else None
    item = make_broll_item(
        file, src, a, b, scale=zoom, x=x, y=y,
        push=_scaled_push(push, zoom, amount), amount=amount, speed=speed, volume=volume, push_dur=push_dur,
    )
    item["_kind"] = kind
    if transition:
        _set_transition(item, transition)
    SHOTS.append(item)
    return item


def montage(clips, a, b, transition=None):
    """Rapid-fire beat-synced montage (~0.43 s/shot x 4-5 shots) evenly filling [a, b]."""
    if not clips:
        return []
    step = (b - a) / len(clips)
    made = []
    for i, (fp, src) in enumerate(clips):
        t0 = round(a + i * step, 4)
        t1 = round(b if i == len(clips) - 1 else a + (i + 1) * step, 4)
        made.append(broll(fp, src, t0, t1, push=None, transition=(transition if i == 0 else None), kind="montage"))
    return made


def face(a, b, push=None, amount=1.06, zoom=1.0, ox=0.0, oy=0.0, transition=None, push_dur=None):
    """Show the speaker on the picture layer (muted; voice track carries audio).
    Subtle punch-in zoom (e.g. zoom=1.08-1.12) works cleanly on emphasis beats."""
    made = []
    x = (W / 2 + float(ox) * W / 2) if abs(float(ox)) > 1e-4 else None
    y = (H / 2 - float(oy) * H / 2) if abs(float(oy)) > 1e-4 else None
    eff_push = _scaled_push(push, zoom, amount)
    for p in AROLL:
        s0, s1 = max(a, p["t"]), min(b, p["t"] + p["d"])
        if s1 - s0 < 0.04:
            continue
        if is_voice(p["a"]):
            WARN.append(f"FACE ON VOICE-OVER {s0:.2f}-{s1:.2f}s: voice-over has no picture — cover with broll().")
            continue
        path, src = source_of(p["a"] + (s0 - p["t"]))
        it = make_broll_item(path, src, s0, s1, scale=zoom, x=x, y=y, push=eff_push, amount=amount, volume=0.0, push_dur=push_dur)
        it["_kind"] = "face"
        made.append(it)
    if not made:
        WARN.append(f"FACE OUTSIDE VOICE: {a:.2f}-{b:.2f}")
        return []
    if transition:
        _set_transition(made[0], transition)
    SHOTS.extend(made)
    return made


def outro_shots(clips, a, b=None, transition="light-leak", push=None, amount=1.05):
    """Branded real-footage Outro (3.5-4.1 s storefront/signboard shots, NO text overlay)."""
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
        made.append(broll(fp, src, cur, nxt, push=push, amount=amount, transition=(transition if i == 0 else None), kind="outro"))
        cur = nxt
    return made


# --- text engine -----------------------------------------------------------------------------------------------
def _fp(f):
    return FONTS.get(f, f).replace("\\", "/")


def lh(font):
    return CAPCUT_LINE


def text_w(text, font="B", size=88):
    return text_width(text, _fp(font), size)


def gap(font1, size1, font2, size2, pad=18):
    return 0.5 * lh(font1) * size1 + 0.5 * lh(font2) * size2 + pad


def maxw(y):
    return 780 if y > 860 else 940


def fit(text, font, size, max_w):
    return fit_text_size(text, _fp(font), size, max_w)


def title(text, a, b, x=540, y=380, font="B", size=88, color=WHITE, anim="fade", out=None,
          stroke=None, shadow=None, bg=None, align="center", sfx=None, kind="title", _group=None, _auto_tone=False):
    """Native upright text layer (UTM-Bebas by default, italic is always False here)."""
    if font == "B":
        text = _sanitize_utm(text, upper=True)
    if b <= a:
        WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {text}")
    usual = anim == "fade"
    if usual:
        anim = TEXT_ANIM
    if anim not in ALLOWED_ANIMS:
        WARN.append(f"OFF-STYLE ANIM '{anim}' at {a:.2f}s — the editorial style uses fade / typewriter / pop / letter-drop / None.")
    if shadow is None:
        shadow = 0.55 if (color.upper() == WHITE and not bg) else False
    item = {
        "at": round(a, 4), "dur": round(b - a, 4), "x": round(x, 1), "y": round(y, 1), "size": round(size, 1),
        "color": color, "font": _fp(font), "align": align, "tracking": 0.0, "italic": False,
        "text": str(text), "shadow": shadow if shadow else False,
        "_kind": kind, "_auto_tone": bool(_auto_tone), "_label": str(text).replace("\n", " | "),
    }
    if bg:
        item["bg"] = bg
    if stroke:
        item["stroke"] = stroke
    if anim:
        item["in"] = anim
        if usual and TEXT_ANIM_DUR:
            item["inDur"] = TEXT_ANIM_DUR
    if out:
        item["out"] = out
    TEXTS.append(item)
    if sfx:
        add_sfx(a, sfx)
    return item


def red_bar(text, a, b, x=540, y=380, size=88, anim="fade", sfx=None, kind="title", _group=None):
    """Sharp-cornered #FF3000 bar (radius=0.0) with upright white UTM-Bebas text."""
    return title(
        text, a, b, x=x, y=y, font="B", size=size, color=WHITE, anim=anim,
        bg={"color": RED.lower(), "alpha": 1.0, "radius": 0.0, "height": 0.04},
        shadow=False, stroke=None, sfx=sfx, kind=kind,
    )


def bar(text, a, b, x=540, y=380, size=88, anim="fade", sfx="TAP"):
    """Solo sharp red bar for a short spec / point / price (2-6 words, persists across 2-4 shots)."""
    txt = _sanitize_utm(text)
    return red_bar(txt, a, b, x=x, y=y, size=fit(txt, "B", size, maxw(y) - 60), anim=anim, sfx=sfx)


def clean(text, a, b, x=540, y=540, size=92, tone="auto", anim="fade", sfx=None, align="center", _group=None):
    """Single clean headline adapting to background luminance (dark / light / auto)."""
    txt = _sanitize_utm(text)
    sz = fit(txt, "B", size, maxw(y))
    if tone == "dark":
        return title(txt, a, b, x=x, y=y, font="B", size=sz, color=BLACK, stroke=None, shadow=False,
                     anim=anim, sfx=sfx, align=align, _auto_tone=False)
    return title(txt, a, b, x=x, y=y, font="B", size=sz, color=WHITE,
                 stroke={"color": BLACK, "width": 0.025}, shadow=0.55,
                 anim=anim, sfx=sfx, align=align, _auto_tone=(tone == "auto"))


def stack(top, red_text, a, b, x=540, y=370, top_size=90, red_size=88, tone="auto",
          anim="fade", red_anim=None, stagger=0.0, sfx="TAP"):
    """2-tier stacked headline: adaptive white/black top line + sharp #FF3000 bar underneath."""
    tl, rl = _sanitize_utm(top), _sanitize_utm(red_text)
    ts = fit(tl, "B", top_size, maxw(y))
    rs = fit(rl, "B", red_size, maxw(y + 100) - 60)
    y_red = y + gap("B", ts, "B", rs, 24)
    t1 = clean(tl, a, b, x=x, y=y, size=ts, tone=tone, anim=anim, sfx=None)
    a_red = min(b - 0.15, a + max(0.0, float(stagger)))
    t2 = red_bar(rl, a_red, b, x=x, y=y_red, size=rs, anim=(anim if red_anim is None else red_anim), sfx=None)
    if sfx:
        add_sfx(a, sfx)
        if stagger >= 0.4:
            add_sfx(a_red, "TING")
    return t1, t2


def inline(left_text, red_text, a, b, x=540, y=360, size=88, tone="auto", anim="fade", sfx="TAP"):
    """Single-row inline split: adaptive white/black lead on left + sharp red bar on right."""
    lt, rt = _sanitize_utm(left_text), _sanitize_utm(red_text)
    sz, box_pad, sep = float(size), 54.0, 22.0
    while sz > 36 and (text_w(lt, "B", sz) + text_w(rt, "B", sz) + box_pad + sep) > maxw(y):
        sz -= 2
    sz = round(sz, 1)
    lw, rw = text_w(lt, "B", sz), text_w(rt, "B", sz) + box_pad
    tot = lw + sep + rw
    t1 = clean(lt, a, b, x=x - tot / 2 + lw / 2, y=y, size=sz, tone=tone, anim=anim, sfx=None)
    t2 = red_bar(rt, a, b, x=x + tot / 2 - rw / 2, y=y, size=sz, anim=anim, sfx=None)
    if sfx:
        add_sfx(a, sfx)
    return t1, t2


def hook_number(num, top_line, red_line, end, a=0.0, y=470, anim="fade", sfx="DING"):
    """Numbered hook: giant number on the left + 2-tier white line and sharp red bar stacked on the right."""
    ns_txt, tl, rl = _sanitize_utm(num), _sanitize_utm(top_line), _sanitize_utm(red_line)
    num_size = 250
    num_w = text_w(ns_txt, "B", num_size)
    ts = fit(tl, "B", 118, 600)
    rs = fit(rl, "B", 78, 550)
    right_w = max(text_w(tl, "B", ts), text_w(rl, "B", rs) + 46)
    sep = 28
    left_edge = 540 - (num_w + sep + right_w) / 2
    x_num = left_edge + num_w / 2
    x_right = left_edge + num_w + sep + right_w / 2
    y_top = y - gap("B", ts, "B", rs, 22) * 0.45
    y_red = y_top + gap("B", ts, "B", rs, 22)
    t_num = title(ns_txt, a, end, x=x_num, y=y + 8, font="B", size=num_size, color=WHITE,
                  stroke={"color": BLACK, "width": 0.035}, shadow=0.55, anim=anim)
    t_top = title(tl, a, end, x=x_right, y=y_top, font="B", size=ts, color=WHITE,
                  stroke={"color": BLACK, "width": 0.025}, shadow=0.55, anim=anim)
    t_red = red_bar(rl, a, end, x=x_right, y=y_red, size=rs, anim=anim)
    if sfx:
        add_sfx(a, sfx)
    return t_num, t_top, t_red


def poster_words(lines, a, b, x=240, y=680, size=148, tone="dark", anim="typewriter", sfx="CLICK"):
    """Editorial stacked words on bright negative space (e.g. 'GẠCH\\nKHỔ\\nLỚN')."""
    txt = "\n".join(_sanitize_utm(ln) for ln in lines) if isinstance(lines, (list, tuple)) else _sanitize_utm(lines)
    sz = fit(txt, "B", size, 480 if x < 420 else maxw(y))
    return clean(txt, a, b, x=x, y=y, size=sz, tone=tone, anim=anim, sfx=sfx)


def poster_stat(lead, big_num, unit, a, b, x=260, y=960, tone="dark", anim="typewriter", impact_at=None, sfx="CLICK"):
    """Editorial vertical stat stack (e.g. '1 VIÊN KHOẢNG / 46 / KG')."""
    l_txt, n_txt, u_txt = _sanitize_utm(lead), _sanitize_utm(big_num), _sanitize_utm(unit)
    ls, ns, us = fit(l_txt, "B", 68, 420), fit(n_txt, "B", 230, 420), fit(u_txt, "B", 185, 420)
    y_lead = y - gap("B", ls, "B", ns, 12)
    y_unit = y + gap("B", ns, "B", us, 6)
    a_num = a if impact_at is None else max(a, float(impact_at))
    t1 = clean(l_txt, a, b, x=x, y=y_lead, size=ls, tone=tone, anim=anim, sfx=sfx)
    t2 = clean(n_txt, a_num, b, x=x, y=y, size=ns, tone=tone, anim="pop", sfx="DING")
    t3 = clean(u_txt, a_num, b, x=x, y=y_unit, size=us, tone=tone, anim="pop", sfx=None)
    return t1, t2, t3


def poster_spec(main_spec, sub_unit, a, b, x=540, y=620, size=200, tone="dark", anim=None, sfx=None):
    """Hero centered spec on clean bright tile (e.g. '120x180' + small right-aligned 'CM')."""
    m_txt, u_txt = _sanitize_utm(main_spec), _sanitize_utm(sub_unit)
    ms = fit(m_txt, "B", size, 860)
    us = round(ms * 0.42, 1)
    mw, uw = text_w(m_txt, "B", ms), text_w(u_txt, "B", us)
    t1 = clean(m_txt, a, b, x=x, y=y, size=ms, tone=tone, anim=anim, sfx=sfx)
    t2 = clean(u_txt, a, b, x=x + mw / 2 - uw / 2, y=y + gap("B", ms, "B", us, 4), size=us, tone=tone, anim=anim)
    return t1, t2


def note_sub(a, b, text, y=1260, size=42):
    """Rare optional short explanatory note on a 55% black box (max 2 lines)."""
    words = str(text).split()
    line = str(text)
    if text_w(line, "S", size) > 740 and len(words) > 1:
        best = min(
            (max(text_w(" ".join(words[:i]), "S", size), text_w(" ".join(words[i:]), "S", size)),
             f"{' '.join(words[:i])}\n{' '.join(words[i:])}")
            for i in range(1, len(words))
        )
        line = best[1]
    return title(
        line, a, b, x=540, y=y, font="S", size=size, color=WHITE, anim=None,
        shadow=False, bg={"color": BLACK, "alpha": 0.55, "radius": 0.15}, kind="note_sub",
    )


def logo(path, a, b, x, y, width, fade=False, kind="logo", _group=None):
    it = make_image_item(path, a, b, x, y, width=width, fade=fade, backdrop=(kind == "shade"))
    it["_kind"] = kind
    IMAGES.append(it)
    return it


def shade(a, b):
    return logo(HOOK_SHADE, a, b, x=540, y=960, width=1080, fade=False, kind="shade")


# --- sound -----------------------------------------------------------------------------------------------------
def add_sfx(t, name, vol=None, dur=None, _auto=False):
    key_low = str(name).strip().lower()
    base_low = os.path.basename(key_low)
    if any(bad in key_low or bad in base_low for bad in _BANNED_SFX):
        raise SystemExit(
            f"Banned off-style SFX '{name}' (this skill bans: {', '.join(_BANNED_SFX)}). "
            f"Use clean SFX keys only: {sorted(S)}"
        )
    path = S.get(name, name).replace("\\", "/")
    if not os.path.exists(path):
        raise SystemExit(f"Unknown SFX '{name}'. Clean SFX keys: {sorted(S)}")
    it, added = make_sfx_item(t, path, volume=vol if vol is not None else SFX_VOL.get(name, 0.55), dur=dur, existing=SFXS)
    if added:
        it["_name"] = name
        it["_auto"] = _auto
        SFXS.append(it)
    return it


def music(name=None, src=None, vol=None, fade_in=None, fade_out=None, path=None):
    """BGM. Default = the editor's "Product reveal" (vol 0.40 from 21.6 s, fade 0.3/0.3 s) when found, else "corporate" 0.28."""
    if name is None and path is None:
        name = "reveal" if "reveal" in BGM else "corporate"
        if name == "corporate":
            WARN.append("BGM: 'Product reveal' not on this machine (CapCut music cache / shared music) -> using 'corporate'.")
    reveal = name == "reveal" and path is None
    src = (21.6 if reveal else 0.0) if src is None else src
    vol = (0.40 if reveal else 0.28) if vol is None else vol
    fade_in = (0.3 if reveal else 0.0) if fade_in is None else fade_in
    fade_out = (0.3 if reveal else 0.7) if fade_out is None else fade_out
    p = (path or BGM.get(name, name)).replace("\\", "/")
    MUSIC.clear()
    MUSIC.update(make_music_item(p, src=src, volume=vol, fade_in=fade_in, fade_out=fade_out, choices=BGM))


# --- adaptive contrast & style rules -------------------------------------------------------------
def _visible(t):
    s = next((s for s in SHOTS if s["at"] <= t < s["at"] + s["dur"]), None)
    if s:
        return s["file"], s["from"] + (t - s["at"]) * s.get("speed", 1.0), s.get("_kind") == "face"
    return None, 0.0, False


def best_y(t, region="above_head"):
    p, s, is_face = _visible(t)
    if not p:
        return 380
    cy, _ = best_y_for(p, s, region=region, with_motion=is_face)
    return cy


def _apply_cover_offset():
    """If cover() occupies 0.00-0.10 s, neatly shift any t=0 shot/text/image to 0.10 s."""
    if not _COVER["used"]:
        return
    for s in SHOTS:
        if s.get("_kind") != "cover" and s["at"] < COVER_DUR - 1e-4:
            shift = COVER_DUR - s["at"]
            if s["dur"] > shift + 0.05:
                s["at"] = COVER_DUR
                s["from"] = round(s["from"] + shift * s.get("speed", 1.0), 4)
                s["dur"] = round(s["dur"] - shift, 4)
                if s.get("keyframes", {}).get("scale"):
                    s["keyframes"]["scale"][-1][0] = min(s["keyframes"]["scale"][-1][0], s["dur"])
    for t in TEXTS:
        if t.get("_kind") != "cover_text" and t["at"] < COVER_DUR - 1e-4:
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


def _visible_samples(a, b):
    """Sample the midpoint of every shot overlapping [a, b] so multi-shot headlines stay legible on every cut."""
    samples = []
    for s in sorted(SHOTS, key=lambda item: item["at"]):
        s0, s1 = max(a, s["at"]), min(b, s["at"] + s["dur"])
        if s1 - s0 < 0.08:
            continue
        mid = (s0 + s1) * 0.5
        samples.append((s["file"], s["from"] + (mid - s["at"]) * s.get("speed", 1.0)))
    if not samples:
        vp, vs, _ = _visible(min(a + 0.35, (a + b) * 0.5))
        if vp:
            samples.append((vp, vs))
    return samples


def _resolve_auto_tone():
    """Switch tone='auto' headlines to pure black (#000000, no stroke/shadow) ONLY when every overlapping
    shot behind the text box is uniformly bright and clean (rejecting busy mosaics or dark bars)."""
    for t in TEXTS:
        if not t.get("_auto_tone") or t.get("bg"):
            continue
        box = text_box(t, FONTS["B"])
        stats = []
        for vp, vs in _visible_samples(t["at"], t["at"] + t["dur"]):
            if vp and os.path.exists(vp):
                st = analyze_crop(vp, vs, *box)
                if st:
                    stats.append(st)
        if not stats:
            continue
        if all(
            st["luma"] >= 180
            and st["bright_pct"] >= 0.65
            and st.get("busy", 0.0) <= 14.0
            and st.get("dark_pct", 0.0) <= 0.03
            for st in stats
        ):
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


def _style_audit():
    """Style-discipline checks of this library (generic Safe-Zone, collisions, contrast, face, gaps run in write_plan)."""
    shots = sorted(SHOTS, key=lambda s: s["at"])
    for s in shots:
        if s.get("_kind") == "broll" and s["dur"] > MAX_SHOT:
            WARN.append(f"LONG SHOT {s['dur']:.2f}s at {s['at']:.2f}s — this skill allows up to {MAX_SHOT:g} s/shot; split it.")
    if not _COVER["used"] and str(SKILL_STYLE.get("cover")).lower() != "false":
        WARN.append("NO COVER: the editorial style opens with a 3-frame static cover() card at 0.00-0.10 s.")
    outro_list = [s for s in shots if s.get("_kind") == "outro"]
    if outro_list:
        outro_start = min(s["at"] for s in outro_list)
        for t in TEXTS:
            if t["at"] + t["dur"] > outro_start + 0.05 and t["_kind"] != "cover_text":
                WARN.append(f"TEXT ON OUTRO at {t['at']:.2f}s ('{t['_label']}') — keep storefront Outro clean with no text, unless the script asks for it.")

    covers = [(s["at"], s["at"] + s["dur"]) for s in shots if s.get("_kind") != "face"]
    marks = [(s["at"], "shot cut") for s in shots[1:]] + [
        (t["at"], f"text '{t['_label']}'") for t in TEXTS if t["_kind"] != "cover_text"
    ]
    pause_audit(covers, marks)

    trans = [s for s in shots if s.get("transition")]
    cuts = max(1, len(shots) - 1)
    if not trans:
        WARN.append("NO TRANSITION: add warm 'light-leak' at Hook->Body, major section breaks, and CTA->Outro (3-4 per video).")
    elif len(trans) > max(5, int(cuts * 0.40)):
        WARN.append(f"TOO MANY TRANSITIONS ({len(trans)}/{cuts} cuts) — the editorial style keeps ~90% hard cuts, only 3-4 Light Leaks.")

    if total() > 6:
        rate = len(SFXS) / total()
        if rate < 0.18:
            WARN.append(f"FEW SFX ({len(SFXS)} in {total():.0f}s) — place 1 clean SFX per headline change / Light Leak (~2.5-3.5 s).")
        if rate > 0.65:
            WARN.append(f"TOO MANY SFX ({len(SFXS)} in {total():.0f}s) — keep the editorial style minimal and clean.")

    fonts = {os.path.basename(t["font"]) for t in TEXTS}
    extra = fonts - {os.path.basename(FONTS[k]) for k in FONTS}
    if extra:
        WARN.append(f"OFF-STYLE FONT {sorted(extra)} — use UTM-Bebas ('B') only.")
    cols = {t["color"].upper() for t in TEXTS}
    if cols - {WHITE, BLACK, RED}:
        WARN.append(f"OFF-PALETTE COLOR {sorted(cols - {WHITE, BLACK, RED})} — {WHITE}, {BLACK} and {RED} only.")
    n_notes = sum(1 for t in TEXTS if t["_kind"] == "note_sub")
    if n_notes > 3:
        WARN.append(f"TOO MANY SUBTITLES ({n_notes}) — the editorial style uses concise 2-6 word headlines, not running subtitles.")


def _overlay_tracks():
    return (lanes([clean_item(i) for i in IMAGES if i["_kind"] == "shade"], "Shade", "image")
            + lanes([clean_item(i) for i in IMAGES if i["_kind"] != "shade"], "Logo", "image")
            + lanes([clean_item(t) for t in TEXTS], "Chữ", "text"))


def _layers(shots):
    """This library's text, images and SFX for a plan another library closes; `shots` is that plan's B-roll."""
    if SHOTS or MUSIC:
        raise SystemExit("editorial: cover/broll/face/montage/outro_shots/music need editorial's own finish(). "
                         "Under another finish() use its text layouts, logo() and add_sfx() only.")
    SHOTS.extend(shots)
    _resolve_auto_tone()
    SHOTS.clear()
    return _overlay_tracks(), [clean_item(s) for s in SFXS]


LAYOUTS["editorial"] = _layers


def _aroll_with_faces(aroll_pieces, face_shots):
    """Apply face() zoom/push/transition directly onto the A-roll main track so T00 stays live (no duplicates on T01)."""
    out = []
    for p in aroll_pieces:
        p0, p1 = p["at"], round(p["at"] + p["dur"], 4)
        src0 = p["from"]
        overlapping = [f for f in face_shots if min(f["at"] + f["dur"], p1) - max(f["at"], p0) > 0.02]
        if not overlapping:
            out.append(p)
            continue
        # If cover() shifted the opening face() from 0.00s to 0.10s, align its left edge to 0.00s on A-roll to avoid a 3-frame stub.
        spans = []
        for f in overlapping:
            fa = max(p0, f["at"])
            fb = min(p1, round(f["at"] + f["dur"], 4))
            if _COVER["used"] and p0 < 1e-4 and abs(fa - COVER_DUR) < 0.02 and not f.get("keyframes"):
                fa = 0.0
            spans.append((fa, fb, f))
        pts = sorted({p0, p1, *[a for a, _, _ in spans], *[b for _, b, _ in spans]})
        merged_pts = [pts[0]]
        for x in pts[1:]:
            if x - merged_pts[-1] > 0.02:
                merged_pts.append(x)
            else:
                merged_pts[-1] = x
        for a, b in zip(merged_pts, merged_pts[1:]):
            dur = round(b - a, 4)
            if dur < 0.02:
                continue
            sub = {"file": p["file"], "at": round(a, 4), "dur": dur, "from": round(src0 + (a - p0), 4), "volume": p["volume"]}
            mid = (a + b) / 2.0
            match = next((f for fa, fb, f in spans if fa - 1e-3 <= mid <= fb + 1e-3), None)
            if match:
                for key in ("scale", "x", "y", "speed"):
                    if key in match:
                        sub[key] = match[key]
                if "keyframes" in match:
                    sub["keyframes"] = match["keyframes"]
                if "transition" in match and abs(b - (match["at"] + match["dur"])) < 0.03:
                    sub["transition"] = match["transition"]
            out.append(sub)
    return out


def finish(out_plan="../capcut/plan.json", grade=True):
    """Apply cover offset, auto-contrast, audit style & shared plan rules, master audio, and write capcut/plan.json."""
    if not AROLL:
        raise SystemExit("set_aroll() first.")
    _apply_cover_offset()
    _resolve_auto_tone()
    _place_transitions()
    _style_audit()

    voice, voice_over = [], []
    for p in AROLL:
        path, src = source_of(p["a"])
        it = {"file": path, "at": p["t"], "dur": p["d"], "from": round(src, 4), "volume": 1.0}
        if is_voice(p["a"]):
            voice_over.append(it)
        else:
            voice.append(it)

    sorted_shots = sorted(SHOTS, key=lambda s: s["at"])
    face_shots = [s for s in sorted_shots if s.get("_kind") == "face"]
    broll_shots = [clean_item(s) for s in sorted_shots if s.get("_kind") != "face"]

    tracks = []
    drop_hidden_aroll = False
    if voice and face_shots:
        # Type A: A-roll lives on T00 with face() punch-ins/transitions directly on it; B-roll overlay only covers non-face beats.
        tracks.append({"type": "video", "name": "A-roll", "items": _aroll_with_faces(voice, face_shots)})
        if broll_shots:
            tracks.append({"type": "video", "name": "B-roll", "items": broll_shots})
    elif voice:
        # Pure voice-off recorded on camera (no face() beats): keep A-roll only long enough for audio_master to extract Voice, then drop it.
        tracks.append({"type": "video", "name": "A-roll", "items": voice})
        tracks.append({"type": "video", "name": "Video chính", "items": broll_shots})
        drop_hidden_aroll = True
    else:
        tracks.append({"type": "video", "name": "Video chính", "items": broll_shots})

    if voice_over:
        tracks.append({"type": "audio", "name": "Giọng đọc", "items": voice_over})
    more, more_sfx = other_layouts("editorial", broll_shots)
    tracks += _overlay_tracks() + more
    tracks += sfx_lanes([clean_item(s) for s in SFXS] + more_sfx, "SFX")
    if MUSIC:
        tracks.append({"type": "audio", "name": "BGM", "music": True, "items": [MUSIC]})

    plan = {"canvas": [W, H], "template": TPL_PATH, "grade": grade, "font": FONTS["B"], "tracks": tracks}
    write_plan(plan, out_plan, audit=True, audit_opts={"skip_cover": True})
    if drop_hidden_aroll and any(t.get("name") == "Giọng A-roll" for t in plan["tracks"]):
        plan["tracks"] = [t for t in plan["tracks"] if not (t.get("type") == "video" and t.get("name") == "A-roll")]
        with open(out_plan, "w", encoding="utf-8") as f:
            json.dump(plan, f, ensure_ascii=False, indent=1)

    n_b = sum(1 for s in SHOTS if s.get("_kind") in ("broll", "montage", "outro"))
    n_f = sum(1 for s in SHOTS if s.get("_kind") == "face")
    report(f"{total():.2f}s | cover={'YES' if _COVER['used'] else 'NO'} | {len(AROLL)} voice cuts | "
           f"{n_f} face + {n_b} B-roll/outro shots | {sum(1 for s in SHOTS if s.get('transition'))} light-leaks | "
           f"{len(TEXTS)} text items | {len(SFXS)} SFX -> {os.path.abspath(out_plan)}")
    return plan
