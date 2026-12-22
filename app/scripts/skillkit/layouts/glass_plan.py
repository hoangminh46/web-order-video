"""A complete real edit: the reference V10.07copy, rebuilt row by row (iPhone 15 Pro Max, "tại sao giá mỗi nơi một khác").
Replace every clip name, file, time and word with the new video's rows (prep_summary.md, transcript.json, onset.py, sheets),
then run inside work/ and fix what it prints:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py
Learn the calls from it; do not copy its layout, order or rhythm. The video opens on a 3-frame cover() and ends on the CTA.
Fonts: title/pill/strike/product name default to SFU Futura Bold ("F"); font="P" is SVN-Product Sans Bold.
"""
import os
import sys
sys.path.insert(0, os.environ.get("SKILLKIT_DIR") or os.path.join("__SCRIPTS__", ".."))
from layouts.glass import *

A, B, D = "IMG_0109.MOV", "IMG_0113.MOV", "IMG_0118.MOV"   # names from clips.json, in shooting order
BR = "<B-roll folder>/"                                    # or full paths from broll/catalog.json
PRODUCT_IMG = "<product photo: the user's, a sharp frame of the footage, or fetch_asset.py if the user asked for web photos>"
NAME = "iPhone 15\nPro Max"

# --- A-roll: (raw start, raw end, zoom [(seconds into the piece, scale)], options)
set_aroll([
    (C(A, 12.15), C(A, 19.433), [(0, 1.0), (0.38, 1.2), (3.5, 1.2), (3.8, 1.0), (5.13, 1.0), (7.28, 1.2)], dict(transition="Sóng bên trái")),
    (C(B, 1.917), C(B, 5.133), None),
    (C(B, 5.35), C(B, 6.0), None),
    (C(B, 6.2), C(B, 6.85), None),
    (C(B, 7.033), C(B, 8.483), None),
    (C(B, 8.717), C(B, 10.083), None),
    (C(B, 10.433), C(B, 12.633), None),
    (C(B, 12.833), C(B, 14.033), None),
    (C(B, 14.217), C(B, 15.05), None),
    (C(B, 19.383), C(B, 22.4), None),
    (C(B, 22.767), C(B, 25.3), None),
    (C(B, 25.55), C(B, 28.833), None),
    (C(B, 29.083), C(B, 29.517), None),
    (C(B, 29.817), C(B, 33.517), None),
    (C(B, 33.7), C(B, 34.9), None, dict(transition="Sóng cuộn")),
    (C(D, 4.283), C(D, 7.7), [(0, 1.0), (0.22, 1.2), (3.417, 1.2)]),
    (C(D, 7.7), C(D, 7.883), [(0, 1.2), (0.183, 1.19)]),
    (C(D, 7.967), C(D, 11.167), [(0, 1.19), (3.2, 1.01)]),
    (C(D, 11.167), C(D, 11.333), [(0, 1.01), (0.167, 1.0)]),
    (C(D, 11.383), C(D, 15.0), [(0, 1.0), (3.617, 1.1)]),
])

# --- 3-frame cover (0.00-0.10 s): a frame of the speaker holding the product (raw time), product photo, hook question, name
cover(C(D, 12.0), PRODUCT_IMG, "Tại sao giá mỗi nơi một khác?", "15 PRO MAX")

# --- B-roll covers the whole body: (file, source second, timeline start, timeline end)
SHOT = BR + "product_commercial.mp4"
for f, src, a, b in [(SHOT, 0, 7.283, 11.15), (BR + "IMG_1696.MOV", 6.533, 11.15, 13.2), (BR + "IMG_8347.MOV", 2.183, 13.2, 14.617),
                     (BR + "test máy.MOV", 18.333, 14.617, 16.817), (BR + "IMG_1694.MOV", 0, 16.817, 18.85), (SHOT, 3.867, 18.9, 21.867),
                     (BR + "IMG_7139.MOV", 2.45, 21.867, 24.333), (BR + "DJI_20250328182017_0194_D.MP4", 4.45, 24.333, 28.117), (SHOT, 12.933, 28.117, 33.017)]:
    BROLL.append(dict(f=f, src=src, a=a, b=b))

# --- subtitles: every spoken line that no title already carries
for a, d, text in [(1.783, .8, "thế nhưng mà tại sao"), (2.583, .917, "có những nơi ở hải phòng"), (5.417, 1.717, "đừng vội nhìn giá mà chốt đơn nhá"),
                   (7.283, 1.05, "vì thực tế là giá"), (8.4, 1.733, "máy còn phụ thuộc vào rất là nhiều yếu tố"), (10.25, .25, "như là ngoại hình này"),
                   (14.617, 1.0, "và tại Nam Khánh thì"), (15.617, 1.2, "máy được kiểm tra kỹ"), (16.817, .9, "qua từng quy trình"),
                   (17.717, 1.183, "kỹ thuật trước khi lên kệ"), (18.9, 1.033, "những máy không đặt tiêu chuẩn"), (19.933, .5, "về chất lượng"),
                   (20.583, 1.2, "thì sẽ không được đưa ra bán"), (21.867, 1.033, "và thực tế thì máy"), (36.65, 1.2, "và nếu như bạn nào đang quan tâm"),
                   (40.033, 1.717, "bên mình sẽ gửi cho bạn cụ thể hình máy"), (41.833, 1.117, "và bảng giá ưu đãi nhất"), (43.0, .6, "ngày hôm nay nhá")]:
    sub(a, a + d, text)

# --- product shot, opening and reprises
product(PRODUCT_IMG, NAME, 0, 1.783)
product(PRODUCT_IMG, NAME, 33.383, 36.433, behind=False)
add_sfx(0, "BALL")

# --- keywords and their stickers
title("Chênh nhau", 3.65, 5.417, 470, 461, font="P", scale=2.29, anim="Mờ hiện ra", sfx="WOOSH")
title("CẢ TRIỆU", 4.167, 5.417, 616, 566, scale=2.96, anim="Chân trời hy vọng", sfx="CASH")
sticker(MONEY, 4.167, 5.417, 826, 422, 250)
add_sfx(5.133, "ZOOM")
add_sfx(7.133, "WOOSH")

# --- the list, one glass pill per spoken word
for word, a, x, y in [("NGOẠI HÌNH", 10.5, 419, 575), ("PIN", 11.15, 805, 691), ("LINH KIỆN", 11.8, 761, 398),
                      ("PHIÊN BẢN", 12.933, 410, 760), ("CHÍNH SÁCH", 13.25, 638, 943)]:
    pill(word, a, 14.617, x, y)

title("kiểm tra kỹ", 15.617, 18.9, 421, 461, font="P", scale=2.29, sfx="SCAN")
sticker(LENS, 15.617, 18.9, 761, 432, 250, anim="Rõ dần")
title("TRƯỚC KHI LÊN KỆ", 16.133, 18.9, 540, 557, scale=2.27, anim="Chân trời hy vọng")
strike("TIÊU CHUẨN", 18.9, 21.783, 540, 941, px=105)
strike("ĐEM RA BÁN", 20.583, 21.783, 540, 1096, px=146, sfx="WRONG")
title("khách hàng kiểm tra", 23.05, 28.117, 567, 509, font="P", scale=1.76, anim="Gõ con trỏ", sfx="TYPE")
title([("-Thông tin sản phẩm", 11)], 24.533, 28.117, 435, 591, font="P", scale=1.0, anim=None)
title([("-Điều kiện bảo hành\nrõ ràng, mình bạch", 11)], 25.333, 28.117, 428, 689, font="P", scale=1.0, anim=None, align=0)

# --- the promise, one glass card
card([dict(text="BẢO HÀNH", a=28.117, x=415, y=460, scale=1.436, anim="Tiếp xúc bên phải"),
      dict(text="1 ĐỔI 1", a=30.017, x=540, y=597, font="P", scale=4.343, anim="Trượt lên", sfx="REMEMBER"),
      dict(text=[("lên đến ", 10), ("12 THÁNG", 18)], a=30.95, x=585, y=750, font="P", scale=1.0, anim="Rơi hiện ra", sfx="RIGHT")], 28.117, 33.017)
add_sfx(32.767, "WOOSH")

# --- price and call to action
title([("chỉ từ ", 6), ("18", 10), ("TR", 13)], 35.05, 36.433, 761, 662, font="P", scale=2.1, anim="Hiện sang phải", sfx="CASH")
title("INBOX NGAY!!!", 38.05, 39.983, 540, 499, scale=2.07, anim="Rung", sfx="BELL")

music(18.78, total())
finish()
