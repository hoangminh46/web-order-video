"""Building blocks for plan.py. Positions are canvas pixels on 1080x1920 (x from the left, y from the top); times in these
calls are timeline seconds, so wrap raw times in T(). Everything is collected and finish() writes model.json for build.py."""
import json
import math
import os
import sys

from PIL import ImageFont

from glass import glass_png

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
_ASSETS = os.path.abspath(os.path.join(HERE, "..", "assets")).replace("\\", "/")
_REPO_SHARED = os.path.abspath(os.path.join(HERE, "..", "..", "..", "assets", "shared")).replace("\\", "/")
_ENV_SHARED = os.environ.get("SHARED_ASSETS_DIR", "").replace("\\", "/")
ASSET_ROOTS = [r for r in (_ASSETS, _ENV_SHARED, _REPO_SHARED) if r and os.path.isdir(r)]
EL = _ASSETS + "/el/"


def resolve_asset(rel):
    """Find an asset inside the skill's assets/ first, then shared assets/."""
    rel = rel.lstrip("/\\")
    for root in ASSET_ROOTS:
        cand = os.path.join(root, rel).replace("\\", "/")
        if os.path.exists(cand):
            return cand
    return os.path.join(_ASSETS, rel).replace("\\", "/")


def find_font(candidates):
    """Locate the first matching font file across skill assets and system font folders (case-insensitive)."""
    dirs = [
        *[os.path.join(r, "fonts") for r in ASSET_ROOTS],
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Windows\Fonts"),
        r"C:\Windows\Fonts",
    ]
    for cand in candidates:
        if os.path.isabs(cand) and os.path.exists(cand):
            return cand.replace("\\", "/")
        low = cand.lower()
        for d in dirs:
            if not d or not os.path.isdir(d):
                continue
            direct = os.path.join(d, cand)
            if os.path.exists(direct):
                return direct.replace("\\", "/")
            for entry in os.listdir(d):
                if entry.lower() == low:
                    return os.path.join(d, entry).replace("\\", "/")
    return candidates[0]


FONTS = {
    "F": find_font(["SFUFuturaBold.TTF", "SVN-Product Sans Bold.otf", "svn-product-sans-bold.otf", "arialbd.ttf"]),
    "P": find_font(["SVN-Product Sans Bold.otf", "svn-product-sans-bold.otf", "ProductSans-Bold.ttf", "arialbd.ttf"]),
    "S": find_font(["VL-Aston-Script-Regular.otf", "SVN-Dancing script.ttf", "SVN-Product Sans Bold.otf", "arial.ttf"]),
}
UNIT, SPACING, W, H = 5.05, -0.05, 1080, 1920
SUB_Y, SUB_MAX_WORDS = 1402, 10
MONEY, LENS, RED_LINE = EL + "money_bag.webp", EL + "magnifier.webp", EL + "red_line.png"
STICKERS = {}
for _root in reversed(ASSET_ROOTS):
    _sdir = os.path.join(_root, "stickers")
    if os.path.isdir(_sdir):
        for _f in sorted(os.listdir(_sdir)):
            if _f.lower().endswith((".png", ".webp", ".jpg")):
                STICKERS[os.path.splitext(_f)[0]] = os.path.join(_sdir, _f).replace("\\", "/")
_SFX_LOCAL = {
    "BALL": "ball.mp3", "WOOSH": "woosh.mp3", "ZOOM": "zoom.aac",
    "POP1": "pop1.mp3", "POP2": "pop2.mp3", "POP3": "pop3.mp3", "POP4": "pop4.mp3",
    "CASH": "cash.mp3", "SCAN": "scan.wav", "PENCIL": "pencil.mp3",
    "WRONG": "wrong.mp3", "RIGHT": "tada.mp3", "TYPE": "type.mp3",
    "REMEMBER": "remember.mp3", "BELL": "bell.mp3", "WHOOSH_LONG": "whoosh_long.wav",
}
_SFX_TPL = {
    "BALL": "pokemon ball sound.mp3", "WOOSH": "Woosh", "ZOOM": "zoom sfx", "POP1": "SFX_POP",
    "POP2": "pop! (tapping", "POP3": "Pop (lower)", "POP4": "Pop!(1479450)", "CASH": "Amount display",
    "SCAN": "Data analysis", "PENCIL": "【Pencil", "WRONG": "滴滴", "RIGHT": "回答正确",
    "TYPE": "Realistic sound", "REMEMBER": "Remembering woosh", "BELL": "Bell ring",
}
S = {}
for _k, _fname in _SFX_LOCAL.items():
    _p = resolve_asset(f"sfx/{_fname}")
    if os.path.exists(_p):
        S[_k] = _p
    elif _k in _SFX_TPL:
        S[_k] = _SFX_TPL[_k]
AROLL, BROLL, TEXT, PHOTO, SFX, WARN, CUTOUTS = [], [], [], [], [], [], []
MUSIC = {}
_pop = [0]
CLIPS = json.load(open("clips.json", encoding="utf-8")) if os.path.exists("clips.json") else []
BOB = dict(x=6.0, y=9.0, px=2.6, py=2.0, start=0.5, ease=0.6, step=0.2)


def C(name, sec):
    """Raw time (the clock of audio.wav and transcript.json) of a second in a named clip's source."""
    c = next((c for c in CLIPS if c["name"] == name), None)
    if c is None:
        raise SystemExit(f"No clip named {name}: {[c['name'] for c in CLIPS]}")
    return c["offset"] + sec - c["src"]


def set_aroll(rows):
    """rows: (raw start, raw end, zoom, options). zoom is [(seconds into the piece, scale), ...] or None.
    options: transition="Sóng cuộn" (into the next piece), mute=True (a closing replay that carries no voice)."""
    t = 0.0
    for row in rows:
        a, b, zoom = row[:3]
        o = row[3] if len(row) > 3 else {}
        AROLL.append(dict(a=a, b=b, t=t, d=b - a, zoom=zoom, **o))
        t += b - a


def T(raw):
    """Timeline second of a raw second. Raises for a time that was cut, so a wrong row cannot pass unnoticed."""
    for p in AROLL:
        if p["a"] - 1e-3 <= raw <= p["b"] + 1e-3 and not p.get("mute"):
            return p["t"] + raw - p["a"]
    raise SystemExit(f"Raw {raw:.2f}s is not in the kept A-roll.")


def total():
    return AROLL[-1]["t"] + AROLL[-1]["d"]


def measure(runs, font, scale):
    """Width and largest letter size of a run list, in canvas pixels."""
    w, biggest = 0.0, 0.0
    for r in runs:
        text, size = r[0], r[1]
        px = size * UNIT * scale
        f = ImageFont.truetype(_font_path(r[2] if len(r) > 2 else font), max(6, int(px)))
        w += f.getlength(text) + SPACING * px * len(text)
        biggest = max(biggest, px)
    return w, biggest


def _font_path(f):
    return FONTS.get(f, f)


def _runs(text, size=10):
    """A run is (text, size) or (text, size, font key), so one layer can mix fonts."""
    return text if isinstance(text, list) else [(text, size)]


def accent(text, size=10, base="P", whole=False):
    """Runs with the script font (VL-Aston-Script) on each word's capital initial, the rest in base: the user's V11.05
    correction ("M"ạnh, "N"am "K"hánh, "T"riệu). whole=True sets the whole text in script ("thiết kế", "Macbook")."""
    if whole:
        return [(text, size, "S")]
    out = []
    for i, word in enumerate(text.split(" ")):
        if i:
            out.append((" ", size, base))
        if word[:1].isupper():
            out += [(word[0], size, "S"), (word[1:], size, base)]
        else:
            out.append((word, size, base))
    merged = []      # join neighbouring runs of the same font and size
    for r in out:
        if r[0] and merged and merged[-1][1:] == r[1:]:
            merged[-1] = (merged[-1][0] + r[0],) + r[1:]
        elif r[0]:
            merged.append(r)
    return merged


def _text(text, a, b, x, y, font, scale, anim=None, sfx=None, kind="title", align=1, shadow=None, bob=None, line_spacing=None):
    runs = [list(r[:2]) + ([_font_path(r[2])] if len(r) > 2 else []) for r in _runs(text)]
    whole = "".join(r[0] for r in runs)
    lines = whole.split("\n")
    wid, px = measure([(max(lines, key=len), runs[0][1])], font, scale) if len(lines) > 1 else measure(runs, font, scale)
    if x - wid / 2 < 10 or x + wid / 2 > W - 10:
        WARN.append(f"TOO WIDE ({wid:.0f}px at x={x:.0f}): {lines[0]}")
    if b <= a:
        WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {lines[0]}")
    t = dict(runs=runs, a=a, b=b, x=x, y=y, font=FONTS[font], scale=scale, anim=anim, kind=kind, align=align, shadow=shadow,
             bob=bob, w=wid, px=px, line_spacing=line_spacing)
    TEXT.append(t)
    if sfx:
        add_sfx(a, sfx)
    return t


def sub(a, b, text):
    """One bottom subtitle line, spoken words only."""
    n = len(text.split())
    if n > SUB_MAX_WORDS:
        WARN.append(f"LONG ({n} words): {text}")
    return _text(text, a, b, W / 2, SUB_Y, "P", 1.0, kind="subtitle")


def title(text, a, b, x, y, font="P", px=None, scale=None, width=None, anim="Mờ hiện ra", sfx=None, shadow=None, align=1, line_spacing=None):
    """A keyword in the top half. Give px (letter size), scale (CapCut's own number) or width (fit the longest line)."""
    if width:
        scale = width / measure(_runs(text), font, 1.0)[0]
    elif px:
        scale = px / (10 * UNIT)
    return _text(text, a, b, x, y, font, scale or 2.0, anim, sfx, align=align, shadow=shadow, line_spacing=line_spacing)   # line_spacing=-0.4 stacks a script word tight over a line (the user's product name, V11.05)


def sticker(path, a, b, x, y, w, anim="Thu nhỏ", sfx=None):
    """A PNG or WebP element. w is its width on the canvas."""
    if not os.path.exists(path):
        WARN.append(f"MISSING {path}")
    PHOTO.append(dict(path=path, a=a, b=b, x=x, y=y, w=w, anim=anim))
    if sfx:
        add_sfx(a, sfx)


def _glass(name, w, h, r):
    os.makedirs("assets/glass", exist_ok=True)
    path = os.path.abspath(os.path.join("assets/glass", name)).replace("\\", "/")
    glass_png(w, h, r, path)
    return path


def _bob(i, t0):
    return dict(BOB, phase=i * 1.7 % (2 * math.pi), t0=t0)


def _glass_count():
    return len([p for p in PHOTO if p.get("glass")])


def pill(text, a, b, x, y, px=82, font="P"):
    """A word in its own glass pill that pops on the spoken word, then floats. Each pill takes the next pop sound."""
    n = _glass_count()
    scale = px / (10 * UNIT)
    w0 = measure(_runs(text), font, scale)[0]
    pw, ph = int(w0 + px * 0.5), int(px * 1.28)
    bob = _bob(n, a)
    PHOTO.append(dict(path=_glass(f"glass_{n + 1}.png", pw, ph, ph // 2), a=a, b=b, x=x, y=y, native=True, glass=True, bob=bob, pop=True))
    _text(text, a, b, x, y, font, scale, "Tiếng nhảy lên xuống", bob=bob)
    add_sfx(a, ["POP1", "POP2", "POP3", "POP4", "POP1"][_pop[0] % 5])
    _pop[0] += 1


def card(lines, a, b, pad_x=60, pad_y=54, sfx="WOOSH"):
    """One glass card behind a stacked block. lines: dicts for title() with text, a, x, y and any title option. All float together."""
    n = _glass_count()
    bob = _bob(n + 2, a)
    items = []
    for ln in lines:
        ln = dict(ln)
        t = title(ln.pop("text"), ln.pop("a"), b, ln.pop("x"), ln.pop("y"), **ln)
        t["bob"] = bob
        items.append(t)
    x0 = min(t["x"] - t["w"] / 2 for t in items) - pad_x
    x1 = max(t["x"] + t["w"] / 2 for t in items) + pad_x
    y0 = min(t["y"] - t["px"] * 0.62 for t in items) - pad_y
    y1 = max(t["y"] + t["px"] * 0.62 for t in items) + pad_y
    if x0 < 8 or x1 > W - 8:
        WARN.append(f"CARD TOO WIDE ({x0:.0f}-{x1:.0f})")
    path = _glass(f"glass_card_{n + 1}.png", int(x1 - x0), int(y1 - y0), 72)
    PHOTO.append(dict(path=path, a=a, b=b, x=(x0 + x1) / 2, y=(y0 + y1) / 2, native=True, glass=True, bob=bob, pop=True))
    if sfx:
        add_sfx(a, sfx)


def strike(text, a, b, x, y, px=105, font="P", sfx="PENCIL", over=1.25):
    """A rejected word: a red marker line wipes across it. The reference also blurs the word inside a compound clip;
    this flat version leaves the blur out, because a flat blur would blur the footage too."""
    t = title(text, a, b, x, y, font=font, px=px, anim=None, sfx=sfx)
    PHOTO.append(dict(path=RED_LINE, a=a, b=b, x=x, y=y, w=t["w"] * over, strike=True))    # the line is 72% of w and 1.7% thick: raise over for a short word


def product(image, name, a, b, y_image=510, y_name=547, img_w=620, name_scale=3.12, behind=True):
    """The product shot: photo and name in the top half, with a hidden copy of the A-roll above them for the person cut-out."""
    sticker(image, a, b, W / 2, y_image, img_w, anim="Thu nhỏ")
    _text(name, a, b, W / 2, y_name, "P", name_scale, "Tiếng nhảy lên xuống")
    if behind:
        CUTOUTS.append(dict(a=a, b=b))


def music(src, end, vol=0.24, path=None):      # the user raised it from 0.14 on V11.05
    default_bgm = os.path.join(_ASSETS, "music", "bgm.mp3").replace("\\", "/")
    resolved = path.replace("\\", "/") if path else (default_bgm if os.path.exists(default_bgm) else None)
    MUSIC.update(src=src, end=end, vol=vol, path=resolved)


def add_sfx(t, name, vol=0.56):
    """name is a key of S, or the full path of a file in the user's own SFX folder."""
    if os.path.isabs(name):
        if not os.path.exists(name):
            WARN.append(f"MISSING {name}")
        SFX.append(dict(t=t, name=name, vol=vol))
        return
    if name not in S:
        raise SystemExit(f"Unknown sound {name}. Choose from {sorted(S)}")
    SFX.append(dict(t=t, name=S[name], vol=vol))


def variety():
    """The brand is fixed by the fonts and colours; the look of the edit should not be. These warn when a video falls into one mould."""
    tt = sorted((t for t in TEXT if t["kind"] != "subtitle"), key=lambda t: t["a"])
    run = 1
    for p, q in zip(tt, tt[1:]):
        same = (round(p["x"], -1), round(p["y"], -1), p["anim"], p["font"]) == (round(q["x"], -1), round(q["y"], -1), q["anim"], q["font"])
        run = run + 1 if same else 1
        if run == 2:
            WARN.append(f"SAME LOOK AGAIN at {q['a']:.2f}: {q['runs'][0][0]}")
    spots = {}
    for t in tt:
        if t["kind"] == "title":
            key = (os.path.basename(t["font"]), round(t["y"] / 40))
            spots[key] = spots.get(key, 0) + 1
    for (font, _), n in spots.items():
        if n >= 4:
            WARN.append(f"MOULD: {n} titles in {font} at the same height. Give some sections another layout")
    names = [t["anim"] for t in tt if t["anim"]]
    for n in sorted(set(names)):
        if len(names) >= 8 and names.count(n) > len(names) * 0.3:
            WARN.append(f"ONE ANIMATION: {n} on {names.count(n)} of {len(names)} titles")
    if len(names) >= 8 and len(set(names)) < 5:
        WARN.append(f"FEW ANIMATIONS: {len(set(names))} kinds")
    shots = [s for s in BROLL if s["b"] - s["a"] >= 1.5]
    if shots and not any(s.get("push") for s in shots):
        WARN.append("NO MOVEMENT: no shot has push=(from, to)")
    trans = [s["transition"] for s in BROLL if s.get("transition")]
    if len(trans) >= 3 and len(set(trans)) < 2:
        WARN.append(f"ONE TRANSITION: {trans[0]}")


def finish(logo=True):
    variety()
    subs = sorted((t for t in TEXT if t["kind"] == "subtitle"), key=lambda t: t["a"])
    for p, q in zip(subs, subs[1:]):
        if p["b"] > q["a"] + 1e-3:
            WARN.append(f"SUBS OVERLAP at {q['a']:.2f}: {q['runs'][0][0]}")
    for s in BROLL:
        if s["b"] - s["a"] < 0.15:
            WARN.append(f"BROLL too short at {s['a']:.2f}")
    json.dump(dict(aroll=AROLL, broll=BROLL, text=TEXT, photo=PHOTO, sfx=SFX, cutouts=CUTOUTS, music=MUSIC, logo=logo,
                   total=total()), open("model.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(f"{total():.1f}s, {len(AROLL)} A-roll pieces, {len(BROLL)} B-roll shots, {len(subs)} subtitles, "
          f"{len(TEXT) - len(subs)} titles, {len(PHOTO)} elements, {len(SFX)} sounds")
    for w in WARN:
        print(" ", w)
