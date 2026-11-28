"""V11.15 plan skeleton (clean red/white showroom look). Seeded into work/plan.py by the preprocess step.

Replace every time, text and file below with the new video's real rows (from transcript.json, onset.py,
scan_zones.py and the contact sheets), then run it inside work/ and fix every [WARN] it prints:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py
Structure: Hook (compare_hook + snap_zoom) -> body (pair / pill list over alternating B-roll) -> CTA (label_2tier).
"""
import sys

sys.path.insert(0, "__SCRIPTS__")
from v11lib import *  # noqa: E402,F401,F403

A = CLIPS[0]["name"]  # main A-roll clip; add more names if the order has several takes

# --- A-roll: (raw start, raw end, zoom keyframes or None, options). Cut stumbles; Hook & CTA use snap_zoom().
hook_a, hook_b = C(A, 0.40), C(A, 3.60)
set_aroll([
    (hook_a, hook_b, snap_zoom(hook_b - hook_a, peak=1.16, hold_to=1.6), dict(transition="Chói lòa 2")),
    (C(A, 3.90), C(A, 9.80), None),
    (C(A, 10.05), C(A, 13.20), snap_zoom(3.15, peak=1.15, hold_to=1.4, end_scale=1.0)),
])

# --- Hook: 3-tier comparison stacked on x=540 above the speaker's head (y picked from the real frame).
compare_hook("Sân vườn nên chọn", "MEN MỜ", "hay", "MEN BÓNG",
             t_lead=0.10, t_left=0.95, t_mid=1.55, t_right=1.95, end_t=3.10)
prelap_sfx(T(hook_b), "ZOOM")

# --- Body: B-roll covers the speech, push direction alternates automatically (1.1-1.8s per shot).
# broll("<broll file>", src=1.0, a=3.20, b=4.50)
# broll("<broll file>", src=0.5, a=4.50, b=5.80, transition="Sóng cuộn")

pair("Bề mặt nhám", "CHỐNG TRƠN", 3.40, 5.60, bot_sfx="RIGHT")

# List of 2-4 separate items: one pill per item, left/right staggered, all closing together.
pill("60x60", 6.00, 8.60, x=330, y=560)
pill("TÔNG XÁM", 6.70, 8.60, x=750, y=660)

sub(3.20, 5.60, "Gạch men mờ chống trơn cho sân vườn")
sub(5.70, 8.60, "Có khổ 60x60 và tông xám dễ phối")

# --- CTA: one 2-tier label at the bottom (no sub underneath while it shows).
label_2tier("GHÉ SHOWROOM", "525A VÕ VĂN KIỆT", 9.20, total())
add_sfx(9.20, "WOOSH")

music(vol=0.18)
finish("../capcut/plan.json")
