"""Style-specific plan builder for NAMKHANH-01 (shop điện thoại look, capcutMode: "plan").

Shared clock, font metrics (capcut_font_scale, PX_PER_SIZE), image sizing, SFX/BGM helpers,
Safe-Zone/collision/contrast/face audit, pause audit, and audio mastering live in app/scripts/skillkit/.
This module contains ONLY Nam Khanh's visual primitives (sub, title, accent, pill, card, strike, product) and variety().
"""
import json
import math
import os
import sys

from PIL import ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or os.path.join(HERE, "..", "..", "..", "scripts", "skillkit"))
from plancore import *  # noqa: E402,F401,F403
from glass import glass_png  # noqa: E402

_ASSETS = os.path.abspath(os.path.join(HERE, "..", "assets")).replace("\\", "/")
ASSET_ROOTS = asset_roots(_ASSETS)
EL = _ASSETS + "/el/"


def resolve_asset(rel):
    """Find an asset inside the skill's assets/ first, then shared assets/."""
    return find_asset(ASSET_ROOTS, rel)


FONTS = {
    "F": find_font(["SFUFuturaBold.TTF", "SVN-Product Sans Bold.otf", "svn-product-sans-bold.otf", "arialbd.ttf"], ASSET_ROOTS),
    "P": find_font(["SVN-Product Sans Bold.otf", "svn-product-sans-bold.otf", "ProductSans-Bold.ttf", "arialbd.ttf"], ASSET_ROOTS),
    "S": find_font(["VL_Aston-Script.otf", "VL-Aston-Script-Regular.otf"], ASSET_ROOTS),
}
UNIT, SPACING = 5.05, -0.05
SUB_Y, SUB_MAX_WORDS = 1402, 10
# Picked per order on the order form; these are the defaults.
TEXT_COLOR = order_color("text", "#FFFFFF")
SUB_BG = {"color": order_color("sub_bg", "#000000"), "alpha": 0.4, "radius": 0.2, "width": 0.0, "height": 0.0}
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
_SFX_FALLBACK = {v: _SFX_LOCAL[k] for k, v in _SFX_TPL.items()}
S = {}
for _k, _fname in _SFX_LOCAL.items():
    _p = resolve_asset(f"sfx/{_fname}")
    if os.path.exists(_p):
        S[_k] = _p
    elif _k in _SFX_TPL:
        S[_k] = _SFX_TPL[_k]

BROLL, TEXT, PHOTO, SFX, CUTOUTS = [], [], [], [], []
MUSIC = {}
_pop = [0]
BOB = dict(x=6.0, y=9.0, px=2.6, py=2.0, start=0.5, ease=0.6, step=0.2)
COVER_DUR = 0.10  # 3 frames at 30 fps: the frame the feed shows as the video's cover
COVER = {}


def _font_path(f):
    return FONTS.get(f, f)


def _runs(text, size=10):
    """A run is (text, size) or (text, size, font key), so one layer can mix fonts."""
    return text if isinstance(text, list) else [(text, size)]


def measure(runs, font, scale):
    """Width and largest letter size of a run list, in canvas pixels (Nam Khanh's CapCut scale API)."""
    w, biggest = 0.0, 0.0
    for r in runs:
        text, size = r[0], r[1]
        px = size * UNIT * scale
        f = ImageFont.truetype(_font_path(r[2] if len(r) > 2 else font), max(6, int(px)))
        w += f.getlength(text) + SPACING * px * len(text)
        biggest = max(biggest, px)
    return w, biggest


def accent(text, size=10, base="P", whole=False):
    """Runs with script font (VL-Aston-Script) on each word's capital initial, rest in base."""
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
    merged = []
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
    if b <= a:
        WARN.append(f"NO TIME ({a:.2f}-{b:.2f}): {lines[0]}")
    t = dict(runs=runs, a=a, b=b, x=x, y=y, font=FONTS[font], scale=scale, anim=anim, kind=kind, align=align,
             shadow=shadow, bob=bob, w=wid, px=px, line_spacing=line_spacing)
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


def title(text, a, b, x, y, font="F", px=None, scale=None, width=None, anim="Mờ hiện ra", sfx=None, shadow=None, align=1, line_spacing=None):
    """A keyword in the top half. Give px (letter size), scale (CapCut's own number) or width (fit the longest line)."""
    if width:
        scale = width / measure(_runs(text), font, 1.0)[0]
    elif px:
        scale = px / (10 * UNIT)
    return _text(text, a, b, x, y, font, scale or 2.0, anim, sfx, align=align, shadow=shadow, line_spacing=line_spacing)


def sticker(path, a, b, x, y, w, anim="Thu nhỏ", sfx=None, backdrop=False):
    """A PNG or WebP element. w is its width on the canvas."""
    if not os.path.exists(path):
        WARN.append(f"MISSING {path}")
    PHOTO.append(dict(path=path, a=a, b=b, x=x, y=y, w=w, anim=anim, backdrop=backdrop))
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


def pill(text, a, b, x, y, px=82, font="F"):
    """A word in its own glass pill that pops on the spoken word, then floats."""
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
    """One glass card behind a stacked block. All float together."""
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


def strike(text, a, b, x, y, px=105, font="F", sfx="PENCIL", over=1.25):
    """A rejected word with a red marker line wiping across it."""
    t = title(text, a, b, x, y, font=font, px=px, anim=None, sfx=sfx)
    PHOTO.append(dict(path=RED_LINE, a=a, b=b, x=x, y=y, w=t["w"] * over, strike=True))


def product(image, name, a, b, y_image=510, y_name=547, img_w=620, name_scale=3.12, behind=True):
    """The product shot: photo and name in the top half, with optional hidden A-roll copy above for cutout."""
    sticker(image, a, b, W / 2, y_image, img_w, anim="Thu nhỏ", backdrop=True)
    _text(name, a, b, W / 2, y_name, "F", name_scale, "Tiếng nhảy lên xuống")
    if behind:
        CUTOUTS.append(dict(a=a, b=b))


def cover(raw, image, small, big, img_w=700, img_y=None):
    """3-frame static cover at 0.00-0.10 s: the speaker frame at raw time (audio.wav clock), the product photo,
    the hook question (small, Product Sans) and the product name (big, SFU Futura), under the logo. finish() starts
    everything else that begins before 0.10 s at 0.10 s; the A-roll voice keeps playing under the cover."""
    if COVER:
        WARN.append("DUPLICATE COVER: call cover() once.")
        return
    COVER.update(raw=raw)
    if img_y is None:  # just under the logo (to_plan: centre y 132.8, width 441)
        lw, lh = image_size(EL + "logo.png")
        iw, ih = image_size(image)
        img_y = 132.8 + 441 * lh / lw / 2 + 24 + img_w * ih / iw / 2
    sticker(image, 0.0, COVER_DUR, W / 2, img_y, img_w, anim=None, backdrop=True)
    PHOTO[-1]["cover"] = True
    y = 1250
    made = []
    for text, font, widest in ((small, "P", 640), (big, "F", 980)):
        scale = min(widest / measure(_runs(text), font, 1.0)[0], 200 / (10 * UNIT))  # thumbnail.py: fit, at most 200 px
        px = 10 * UNIT * scale
        if font == "F":
            y += px * 0.66  # below the small line's box (audit's text box is about 1.2 x letter size tall)
        t = _text(text, 0.0, COVER_DUR, W / 2, round(y, 1), font, scale, kind="cover", shadow=0.8)
        made.append(t)
        y += t["px"] * 0.66
    # Keep cover text inside the vertical Safe-Zone (y = 285..1620) even when short lines scale up to 200 px.
    bot = max(text_box(_text_item(t), FONTS["P"])[3] for t in made)
    if bot > SAFE_BOT - 8:
        shift = bot - (SAFE_BOT - 8)
        for t in made:
            t["y"] = round(t["y"] - shift, 1)


def _apply_cover_offset():
    """Start every non-cover layer that begins under the cover at COVER_DUR (B-roll skips the same source time)."""
    for lst in (BROLL, TEXT, PHOTO, CUTOUTS):
        for it in lst:
            if it.get("kind") == "cover" or it.get("cover") or it["a"] >= COVER_DUR - 1e-4:
                continue
            if it["b"] <= COVER_DUR + 0.05:
                WARN.append(f"HIDDEN BY COVER ({it['a']:.2f}-{it['b']:.2f}s): start it after {COVER_DUR}s")
                continue
            if "src" in it:
                it["src"] = round(it["src"] + COVER_DUR - it["a"], 4)
            it["a"] = COVER_DUR


def music(src, end, vol=0.24, path=None):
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
    """Style-specific check: warn when a video falls into one repetitive mould."""
    tt = sorted((t for t in TEXT if t["kind"] not in ("subtitle", "cover")), key=lambda t: t["a"])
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


def sfx_path(name):
    """Resolve an SFX entry: absolute path, or tpl.json key with bundled fallback."""
    if os.path.isabs(name):
        return name
    tpl = json.load(open(os.path.join(_ASSETS, "tpl.json"), encoding="utf-8"))
    key = next((k for k in tpl.get("sfx", {}) if k.startswith(name)), None)
    cand = tpl["sfx"][key]["path"] if key else ""
    if cand.startswith("ASSET:"):
        cand = resolve_asset(cand[6:])
    if not cand or not os.path.exists(cand):
        fb = next((v for k, v in _SFX_FALLBACK.items() if (key or name).startswith(k)), None)
        cand = resolve_asset(f"sfx/{fb}") if fb else ""
    return cand


def _bob_kf(b, a, d, x, y):
    """Bubble drift on absolute time so layers in one group stay in step."""
    xs, ys, sec = [[0.0, x]], [[0.0, y]], b["step"]
    while sec < d - 1e-3:
        age = a + sec - b["t0"] - b["start"]
        if age > 0:
            e = min(1.0, age / b["ease"])
            e = e * e * (3 - 2 * e)
            xs.append([round(sec, 3), round(x + e * b["x"] * math.sin(2 * math.pi * (a + sec) / b["px"] + b["phase"]), 2)])
            ys.append([round(sec, 3), round(y - e * b["y"] * math.sin(2 * math.pi * (a + sec) / b["py"] + b["phase"] * 1.3), 2)])
        sec += b["step"]
    return {"x": xs, "y": ys}


def _text_item(t):
    sc = t["scale"]
    runs = [
        {"text": r[0], "size": round(r[1] * sc * PX_PER_SIZE / capcut_font_scale(r[2] if len(r) > 2 else t["font"]), 1),
         "font": r[2] if len(r) > 2 else t["font"]}
        for r in t["runs"]
    ]
    it = {
        "at": t["a"], "dur": round(t["b"] - t["a"], 4), "x": t["x"], "y": t["y"],
        "font": t["font"], "size": runs[0]["size"], "runs": runs,
        "align": {0: "left", 2: "right"}.get(t.get("align", 1), "center"),
        "tracking": SPACING, "shadow": t["shadow"] if t.get("shadow") else 0.45, "color": TEXT_COLOR,
    }
    if t.get("anim"):
        it["in"] = t["anim"]
    if t["kind"] == "subtitle":
        it["bg"] = dict(SUB_BG)
    if t.get("bob"):
        it["keyframes"] = _bob_kf(t["bob"], t["a"], t["b"] - t["a"], t["x"], t["y"])
    return it


def _photo_item(p):
    d = p["b"] - p["a"]
    width = image_size(p["path"])[0] if p.get("native") else p["w"]
    it = {
        "file": os.path.abspath(p["path"]).replace("\\", "/"),
        "at": p["a"], "dur": round(d, 4), "x": p["x"], "y": p["y"], "width": round(width, 1),
    }
    if p.get("glass") or p.get("strike") or p.get("backdrop"):
        it["backdrop"] = True
    kf = {}
    if p.get("pop"):
        kf = {"scale": [[0, 0.86], [0.2, 1.03], [0.32, 1.0]], "opacity": [[0, 0.0], [0.16, 1.0]]}
    elif p.get("anim"):
        kf = {"scale": [[0, 1.2], [min(0.3, d / 2), 1.0]], "opacity": [[0, 0.0], [min(0.15, d / 2), 1.0]]}
    if p.get("bob"):
        kf.update(_bob_kf(p["bob"], p["a"], d, p["x"], p["y"]))
    if kf:
        it["keyframes"] = kf
    return it


def to_plan(logo=True):
    """Build capcut/plan.json stacking Nam Khanh's layers."""
    aroll, cut = [], []
    for p in AROLL:
        f, src = source_of(p["a"])
        it = {"file": f, "at": round(p["t"], 4), "dur": round(p["d"], 4), "from": src,
              "volume": 0.0 if p.get("mute") else 1.0}
        zoom = [list(z) for z in p.get("zoom") or [] if 0 <= z[0] <= p["d"] + 1e-3]
        if zoom:
            it["scale"] = zoom[0][1]
            it["keyframes"] = {"scale": zoom}
        if p.get("transition"):
            it["transition"] = p["transition"]
        aroll.append(it)

    for q in CUTOUTS:
        p = next(p for p in AROLL if p["t"] - 1e-3 <= q["a"] < p["t"] + p["d"])
        f, src = source_of(p["a"] + q["a"] - p["t"])
        d = min(q["b"], p["t"] + p["d"]) - q["a"]
        zoom = [[z[0] - (q["a"] - p["t"]), z[1]] for z in (p["zoom"] or []) if 0 <= z[0] - (q["a"] - p["t"]) <= d + 1e-3]
        it = {"file": f, "at": q["a"], "dur": round(d, 4), "from": src, "volume": 0.0}
        if zoom:
            it.update(scale=zoom[0][1], keyframes={"scale": zoom})
        cut.append(it)

    broll = []
    for s in BROLL:
        f = s["f"].replace("\\", "/")
        if not os.path.isabs(f):
            raise SystemExit(f"B-roll {f}: use the full path from broll/catalog.json.")
        zoom = s.get("zoom", 1.0)
        it = make_broll_item(
            f, s["src"], s["a"], s["b"], scale=zoom,
            x=W / 2 + s.get("ox", 0.0) * W / 2, y=H / 2 - s.get("oy", 0.0) * H / 2,
            push=s.get("push"),
        )
        it["scale"] = round(zoom, 4)
        broll.append(it)

    tracks = [{"type": "video", "name": "A-roll", "items": aroll}, {"type": "video", "name": "B-roll", "items": broll}]
    if COVER:
        f, src = source_of(COVER["raw"])
        tracks.append({"type": "video", "name": "Bìa", "items": [
            {"file": f, "at": 0.0, "dur": COVER_DUR, "from": round(src, 4), "volume": 0.0}]})
    if logo:
        tracks.append({"type": "image", "name": "Logo", "items": [
            {"file": EL + "logo.png", "at": 0.0, "dur": round(total(), 4), "x": W / 2,
             "y": round(960 - 0.8617 * 960, 1), "width": 441}]})
    tracks += lanes([_photo_item(p) for p in PHOTO if not p.get("strike")], "Đồ hoạ", "image")
    tracks += lanes([_text_item(t) for t in TEXT if t["kind"] == "subtitle"], "Phụ đề", "text")
    tracks += lanes([_text_item(t) for t in TEXT if t["kind"] != "subtitle"], "Chữ", "text")
    tracks += lanes([_photo_item(p) for p in PHOTO if p.get("strike")], "Vạch gạch", "image")
    if cut:
        tracks += lanes(cut, "Tách nền", "video", hidden=True)

    sfx = []
    for s in SFX:
        f = sfx_path(s["name"])
        if not f or not os.path.exists(f):
            WARN.append(f"MISSING SFX {s['name']}")
            continue
        it, added = make_sfx_item(s["t"], f, volume=s["vol"], existing=sfx)
        if added:
            sfx.append(it)
    tracks += sfx_lanes(sfx, "SFX")

    if MUSIC.get("path"):
        tracks.append({"type": "audio", "name": "BGM", "music": True, "items": [
            make_music_item(MUSIC["path"], src=MUSIC["src"], dur=MUSIC["end"], volume=MUSIC["vol"], fade_out=0.0)
        ]})
    return {"canvas": [W, H], "template": os.path.join(_ASSETS, "tpl.json").replace("\\", "/"),
            "grade": {"contrast": 0.12, "saturation": 0.04}, "font": FONTS["P"],
            "tracks": [t for t in tracks if t["items"]]}


def finish(logo=True, out_plan="../capcut/plan.json"):
    """Check style & shared plan rules, write model.json (for thumbnail.py) and capcut/plan.json with audio mastered."""
    if COVER:
        _apply_cover_offset()
    else:
        WARN.append("NO COVER: open with cover(raw, image, small, big), the 3-frame cover at 0.00-0.10 s.")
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
    covers = [(s["a"], s["b"]) for s in BROLL]
    marks = [(s["a"], "B-roll cut") for s in BROLL] + [(t["a"], f"text '{t['runs'][0][0]}'") for t in TEXT if t["kind"] != "cover"]
    pause_audit(covers, marks)
    write_plan(to_plan(logo), out_plan, audit=True)
    report(f"{total():.1f}s, cover={'YES' if COVER else 'NO'}, {len(AROLL)} A-roll pieces, {len(BROLL)} B-roll shots, {len(subs)} subtitles, "
           f"{len(TEXT) - len(subs)} titles, {len(PHOTO)} elements, {len(SFX)} sounds -> {os.path.abspath(out_plan)}")
