"""Plan skeleton of the system's basic style: used when an order has no skill.

Replace every time, text and file with the real rows of this order (transcript.json, onset.py, storyboard.json),
then run inside work/ and fix every [WARN]:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py
"""
import os
import sys

sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or os.path.join("__SCRIPTS__", "..", ".."))
from plancore import *  # noqa: E402,F401,F403

TEXT = order_color("text", "#FFFFFF")
SUB_BG = order_color("sub_bg", "#000000")

p = Plan(
    template=os.path.abspath(os.path.join("__SCRIPTS__", "..", "assets", "tpl.json")),
    font=find_font(["Montserrat-Bold.otf"], SHARED_DIRS),
    grade=False,
    sfx_map={
        "pop": f"{SHARED_ASSETS}/sfx/namkhanh/pop1.mp3",
        "ting": f"{SHARED_ASSETS}/sfx/bltk/ting.mp3",
        "whoosh": f"{SHARED_ASSETS}/sfx/namkhanh/woosh.mp3",
    },
    bgm_map={
        "upbeat": f"{SHARED_ASSETS}/music/bltk/upbeat_corporate_funk.mp3",
        "bright": f"{SHARED_ASSETS}/music/bltk/happy_upbeat.mp3",
        "warm": f"{SHARED_ASSETS}/music/bltk/sunshine_in_your_eyes.mp3",
    },
    sfx_vol={"pop": 0.4, "ting": 0.35, "whoosh": 0.35},
)


def title(text, a, b, y=420, box=False, sfx=None):
    """One idea, up to 6 words. box=True puts it on a dark card for bright or busy footage."""
    return p.text(text, a, b, y=y, size=88, max_w=860, color=TEXT, anim="rise", out="fade", sfx=sfx,
                  bg={"color": SUB_BG, "alpha": 0.6, "radius": 0.2} if box else None)


def sub(text, a, b, y=1480):
    """One caption line; 760 px keeps it clear of the button column on the right."""
    return p.text(text, a, b, y=y, size=54, max_w=760, color=TEXT, shadow=False,
                  bg={"color": SUB_BG, "alpha": 0.6, "radius": 0.2})


A = CLIPS[0]["name"]        # A-roll or voice-over clip
BR = "<B-roll folder>/"     # absolute paths are in broll/catalog.json

# 1) Voice: good takes only, cut at onset_s / onset_e.
p.aroll([
    (C(A, 0.20), C(A, 3.20)),
    (C(A, 3.40), C(A, 12.00)),
])

# 2) B-roll following storyboard.json: p.broll(file, second in the clip, start, end).
p.broll(BR + "clip01.mp4", 0.5, 3.00, 5.20)
p.broll(BR + "clip02.mp4", 0.0, 5.20, 7.40, push="in")

# 3) Words on screen.
title("Ý chính của câu mở đầu", 0.10, 2.80, sfx="pop")
sub("lời đang nói ở đoạn này", 3.00, 4.60)

# 4) Music, then write and check the plan.
p.music("upbeat", vol=0.25)
p.finish()
