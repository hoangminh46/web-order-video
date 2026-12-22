"""BLTK-01 plan skeleton (Editorial Showcase Red-White-Black look, capcutMode: "plan").

Replace every time, text and file with the real rows of this order (transcript.json, onset.py, sheets), then run
inside work/ and fix every [WARN]:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py

Shape:
  0) 3-frame static Cover (0.00-0.10 s) via cover()
  1) Hook (0.10-3.0 s): rapid montage or clean B-roll + stack() / hook_number() / poster_words()
  2) Body (3.0-16.5 s): fast cuts (~0.85-1.25 s/shot), 3-5 idea blocks with 1 concise headline per 2-4 shots
     (stack / inline / bar / clean / poster_stat), warm 'light-leak' at major section breaks
  3) Real-footage Outro (last ~3.5-4.1 s): outro_shots() entering with 'light-leak', NO text overlay
"""
import os
import sys

sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or os.path.join("__SCRIPTS__", "..", "..", "..", "scripts", "skillkit"))
from layouts.editorial import *  # noqa: E402,F401,F403

A = CLIPS[0]["name"]  # voice-over or main audio clip
BR = "<B-roll folder>/"  # absolute folder of B-roll clips listed in prep_summary.md

# 1) Voice: trim stumbles & long breaths tightly (keep 0.1-0.25 s natural pauses).
set_aroll([
    (C(A, 0.20), C(A, 3.20)),    # hook
    (C(A, 3.40), C(A, 15.80)),   # body + mini-CTA
    (C(A, 16.00), C(A, 19.60)),  # closing brand + address (Outro)
])

# 2) 3-frame static Cover (0.00-0.10 s) — pick the sharpest hero frame of the order.
cover(BR + "hero.mp4", src=0.5, top_line="GẠCH KHỔ LỚN 120X180", red_line="GIÁ TẠI KHO BAO NHIÊU?")

# 3) Hook (0.10-3.0 s): fast B-roll or rapid-fire montage() + 1 concise hook layout.
broll(BR + "clip01.mp4", src=0.0, a=0.10, b=1.50)
broll(BR + "clip02.mp4", src=0.4, a=1.50, b=3.00)
stack("GẠCH 120X180CM", "NẶNG BAO NHIÊU KG", a=0.10, b=3.00, y=380, stagger=0.8, sfx="DING")
# Other hook archetypes:
# montage([(BR+"c1.mp4", 0.2), (BR+"c2.mp4", 0.4), (BR+"c3.mp4", 0.1), (BR+"c4.mp4", 0.3)], a=0.10, b=2.20)
# hook_number("3", "LƯU Ý KHI", "MUA GẠCH KHỔ LỚN", end=2.80)
# poster_words(["GẠCH", "KHỔ", "LỚN"], a=0.10, b=1.50, x=240, y=680, tone="dark", anim="typewriter")

# 4) Body: 0.85-1.25 s/shot, 1 headline per idea (persists 2-4 s across shots), warm 'light-leak' on section breaks.
broll(BR + "clip03.mp4", src=0.2, a=3.00, b=4.20, transition="light-leak")
broll(BR + "clip04.mp4", src=0.0, a=4.20, b=5.40)
broll(BR + "clip05.mp4", src=0.5, a=5.40, b=6.60)
bar("KHỔ 60X120CM", a=3.00, b=6.60, y=360, sfx="TAP")

broll(BR + "clip06.mp4", src=0.0, a=6.60, b=7.80)
broll(BR + "clip07.mp4", src=0.3, a=7.80, b=9.00)
inline("ĐA DẠNG", "KHỔ GẠCH", a=6.60, b=9.00, y=360, sfx="TING")

broll(BR + "clip08.mp4", src=0.0, a=9.00, b=10.30, transition="light-leak")
broll(BR + "clip09.mp4", src=0.2, a=10.30, b=11.60)
broll(BR + "clip10.mp4", src=0.0, a=11.60, b=12.90)
stack("GIÁ TẠI KHO", "250.000Đ/M2", a=9.00, b=12.90, y=370, sfx="DING")

# Mini-CTA (last 2-3 s before Outro)
broll(BR + "clip11.mp4", src=0.0, a=12.90, b=14.30)
broll(BR + "clip12.mp4", src=0.4, a=14.30, b=15.60)
stack("KIỂM TẬN TAY", "TẠI SHOWROOM", a=12.90, b=15.60, y=380, sfx="TING")

# 5) Branded real-footage Outro (storefront / signboard shots, warm light-leak in, ZERO text overlay).
outro_shots([
    (BR + "storefront1.mp4", 0.0),
    (BR + "signboard.mp4", 0.2),
    (BR + "storefront_wide.mp4", 0.0),
], a=15.60, transition="light-leak")

music()  # editor's "Product reveal" 0.40 from 21.6 s; falls back to "corporate"
finish("../capcut/plan.json")
