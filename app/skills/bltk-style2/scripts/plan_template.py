"""bltk-style2 plan skeleton (BANLETAIKHO look). The preprocess step seeds it into work/plan.py.

Replace every time, text and file with the real rows of this order (transcript.json, onset.py, sheets), then run
inside work/ and fix every [WARN]:
    Windows : $env:PYTHONUTF8=1; python plan.py
    macOS   : PYTHONUTF8=1 python3 plan.py
Shape: hook (0-3.5 s) -> body (one B-roll shot per phrase, sub() or key() per shot) -> closing line -> outro().
All times below are EDITED-timeline seconds unless wrapped in C() (raw clock of a clip).
"""
import sys

sys.path.insert(0, "__SCRIPTS__")
from bltk2lib import *  # noqa: E402,F401,F403

A = CLIPS[0]["name"]  # main voice clip; add more names when the order has several takes
BR = "<B-roll folder>/"  # absolute folder of the B-roll files listed in prep_summary.md

# 1) Voice: keep clean takes only, in speaking order (raw clock).
set_aroll([
    (C(A, 0.40), C(A, 3.60)),   # hook sentence
    (C(A, 3.90), C(A, 9.80)),
    (C(A, 10.05), C(A, 13.20)),  # closing line / address
])

# 2) Hook: speaker (or a strong B-roll) + one hook template, ~3 s.
face(0.0, 3.2, push="out")
hook_alert("LƯU Ý", "KHI LẮP ĐẶT", "BỒN CẦU 1 KHỐI", end=3.2)
# hook_question("BẠN ĐANG TÌM KIẾM", "THIẾT BỊ VỆ SINH?", end=3.2)
# hook_number("3", "KHÔNG AI NÓI?", "ĐIỀU MẤT TIỀN", "CHO BẠN KHI MUA", "THIẾT BỊ VỆ SINH", end=3.2)
# hook_lower("LỰA CHỌN ĐÚNG", "BỒN CẦU", end=3.2)

# 3) Body: one shot per phrase (1.0-2.5 s), one subtitle per shot with 1-2 yellow key phrases.
broll(BR + "IMG_0001.MOV", src=1.0, a=3.2, b=5.0, transition="Corner Tear")
sub(3.2, 5.0, "việc lắp đặt bồn cầu một khối không hề đơn giản", hi=["không hề đơn giản"])
broll(BR + "IMG_0002.MOV", src=0.5, a=5.0, b=6.6)
sub(5.0, 6.6, "hãy kiểm tra đường ống cấp và thoát nước", hi=["đường ống", "thoát nước"])
add_sfx(5.1, "BULB")
cut_click(5.0)  # plain cut: camera click 0.13 s before it
broll(BR + "IMG_0003.MOV", src=0.0, a=6.6, b=8.4, transition="Glare II")
section("LƯU Ý 2", "KIỂM TRA VAN NƯỚC", 6.6, 8.4, y=1420)
# Showroom / promo variant instead of subtitles:
# key("CAM KẾT TẤT CẢ", "SẢN PHẨM CHÍNH HÃNG", 6.6, 8.4)

# 4) Close: back to the speaker or a storefront shot, then the animated logo.
face(8.4, total(), push="out")
sub(8.4, 10.5, "ghé bán lẻ tại kho để được tư vấn", hi=["bán lẻ tại kho"])
outro()

# Header through the body (advisory videos with subtitles). Skip it for keyword/showroom videos.
brand_header("THIẾT BỊ VỆ SINH", a=3.2)

music("fashion", vol=0.30)
finish("../capcut/plan.json")
