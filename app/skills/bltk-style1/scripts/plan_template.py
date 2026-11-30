"""bltk-style1 plan skeleton (V11.15 layout + bltk-style2 text, motion, transitions and SFX).
Seeded into work/plan.py by the preprocess step.

Replace every time, text and file below with the new video's real rows (from transcript.json, onset.py,
scan_zones.py and the contact sheets), then run it inside work/ and fix every [WARN] it prints:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py
Structure: Hook (compare_hook + push_zoom) -> body (pair / pill list over B-roll) -> CTA (label_2tier).
"""
import sys

sys.path.insert(0, "__SCRIPTS__")
from v11lib import *  # noqa: E402,F401,F403

A = CLIPS[0]["name"]  # main A-roll clip; add more names if the order has several takes

# --- A-roll: (raw start, raw end, zoom keyframes or None, options). Cut stumbles; visible speaker parts get push_zoom().
hook_a, hook_b = C(A, 0.40), C(A, 3.60)
cta_a, cta_b = C(A, 10.05), C(A, 13.20)
set_aroll([
    (hook_a, hook_b, push_zoom(hook_b - hook_a, "out")),
    (C(A, 3.90), C(A, 9.80), None),
    (cta_a, cta_b, push_zoom(cta_b - cta_a, "in"), dict(transition="Glare II")),  # transition adds its lead SFX
])

# --- Hook: 3-tier comparison stacked on x=540 above the speaker's head (opens with boxing bell + whoosh).
compare_hook("Sân vườn nên chọn", "MEN MỜ", "hay", "MEN BÓNG",
             t_lead=0.10, t_left=0.95, t_mid=1.55, t_right=1.95, end_t=3.10)

# --- Body: B-roll covers the speech, 1.0-2.5 s per shot; push="auto" mixes zoom-out / zoom-in / handheld.
# broll("<broll file>", src=1.0, a=3.20, b=4.50, transition="Corner Tear")
# broll("<broll file>", src=0.5, a=4.50, b=5.80)
# cut_click(4.50)                      # plain cut: camera click 0.13 s before it
# broll("<broll file>", src=0.0, a=5.80, b=6.50, zoom_lens=True)   # quick montage shot

pair("Bề mặt nhám", "CHỐNG TRƠN", 3.40, 5.60, bot_sfx="CORRECT")

# List of 2-4 separate items: one pill per item, left/right staggered, all closing together (KIRATSU each).
pill("60x60", 6.00, 8.60, x=330, y=560)
pill("TÔNG XÁM", 6.70, 8.60, x=750, y=660)

sub(3.20, 5.60, "gạch men mờ chống trơn cho sân vườn", hi=["chống trơn"])
sub(5.70, 8.60, "có khổ 60x60 và tông xám dễ phối", hi=["tông xám"])

# --- CTA: one 2-tier label at the bottom (no sub underneath while it shows).
label_2tier("GHÉ SHOWROOM", "525A VÕ VĂN KIỆT", 9.20, total())

music(vol=0.18)
finish("../capcut/plan.json")
