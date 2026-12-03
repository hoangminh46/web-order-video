---
name: bltk-style2
description: Edit video ngắn 9:16 cho BANLETAIKHO (thiết bị vệ sinh, gạch, showroom) theo đúng phong cách học từ 5 project CapCut của tác giả (LƯU Ý lắp bồn cầu, 3 điều mất tiền, 3 bồn cầu, VF-1862, eco-x), chạy ở capcutMode "plan". Hook chữ bật ngay giây 0 (chữ khổng lồ SVN-Justice League, Montserrat Bold nghiêng trắng có bóng, pill đỏ #FF3000) + tiếng chuông boxing; thân bài phủ B-roll 1–2.5s/shot, phụ đề Nexa Rush trắng có cụm từ khoá vàng #FFF089 trên hộp đen, hoặc từ khoá trắng + pill đỏ cho video showroom; header logo + "BÁN LẺ TẠI KHO", transition Glare II, SFX của chính tác giả (click chụp ảnh, kasha, ting, kirarin, bulb, bonk...) trên từng nhịp cắt, kết bằng logo động. Dùng khi order chọn bltk-style2 hoặc nói "kiểu bán lẻ tại kho", "style BLTK mới", "như video LƯU Ý / 3 điều / VF-1862".
---

# bltk-style2

Skill độc lập, **không** liên quan tới bltk-style1 / V11.15. Mọi quy chuẩn được đo từ 5 project CapCut của tác giả. Đọc [references/style.md](references/style.md) trước khi viết `work/plan.py`; file đó có bảng font, màu, vị trí, animation, transition và bảng SFX theo mục đích.

Mọi đường dẫn bên dưới tính từ thư mục chứa file này (`<SKILL_DIR>`).

## Tài nguyên
- `scripts/bltk2lib.py`: thư viện dựng `capcut/plan.json` theo phong cách này, có kiểm tra tự động.
- `scripts/plan_template.py`: khung `plan.py` mẫu. Bước tiền xử lý tự chép nó thành `work/plan.py`.
- `scripts/onset.py`: đo âm lượng `work/audio.wav` theo bước 0.05s để chốt điểm cắt (`-35 dB`).
- `scripts/scan_zones.py`: quét vùng sáng/tối và mặt người dẫn trên frame thật (dùng qua `best_y()` và các bước kiểm tra).
- `scripts/preview.py`: xuất ảnh tĩnh kiểm tra bố cục từ `plan.json`.
- `assets/tpl.json`: đúng 6 animation chữ, 9 transition, grade và beauty lấy từ project gốc.
- Font dùng chung tại `SHARED_ASSETS_DIR/fonts/`: Montserrat-Bold, SVN-Justice League, SVN-Nexa Rush Sans Black.
- 28 SFX gốc của tác giả dùng chung tại `SHARED_ASSETS_DIR/sfx/bltk/`, đã cắt đúng đoạn tác giả dùng (truy cập qua khoá `S`).
- 4 bản nhạc nền funk của tác giả dùng chung tại `SHARED_ASSETS_DIR/music/bltk/` (truy cập qua `BGM`).
- `assets/el/`: `logo_square.png`, `logo_badge.png`, `outro_logo.mp4` (logo động 2.93s), `hook_shade.png`.

Chạy Python đúng bản order chỉ định, bật UTF-8: PowerShell `$env:PYTHONUTF8=1; python ...`, bash `PYTHONUTF8=1 python3 ...`. Mọi script chạy **trong `<order_dir>/work`**.

## Quy trình

### Bước 0: Đọc dữ liệu
1. Có `work/prep_summary.md` thì bỏ qua seed/transcribe/catalog. Đọc file đó, `references/style.md` và `work/plan.py`.
2. Xem `sheet_*.jpg`, `broll/sheet_*.jpg`, `broll/strip_*.jpg`. Nghe `work/audio.wav` để chọn take; không mở video gốc nặng.
3. Khi cần chốt điểm cắt: `python "<SKILL_DIR>/scripts/onset.py" <t1> <t2> ...`.
4. Xem dòng **"Dạng video"** ở đầu `prep_summary.md` (xem mục *Nguồn có giọng đọc riêng* bên dưới).

### Nguồn có giọng đọc riêng
File giọng đọc đã được chuẩn hoá âm lượng và nối **sau** A-roll trên cùng đồng hồ raw (`clips.json` gắn `"voice": true`, mục 1 của `prep_summary.md` ghi `[GIỌNG ĐỌC]`). Vì vậy `audio.wav`, `transcript.json`, `onset.py`, `C(tên_file_giọng_đọc, giây)` dùng như A-roll, và `set_aroll()` trộn được đoạn A-roll lẫn đoạn giọng đọc theo thứ tự kể chuyện. `finish()` tự đưa đoạn giọng đọc lên track audio **"Giọng đọc"**.
- **A-roll + B-roll + giọng đọc:** đoạn A-roll dùng như thường; đoạn giọng đọc không có hình nên lớp hình ở đó chỉ được là `broll()`. `face()` trên đoạn giọng đọc bị bỏ qua và báo `FACE ON VOICE-OVER`. Prompt ghi giọng đọc thuộc đoạn nào thì đặt đúng chỗ đó; không ghi thì xếp theo mạch nội dung (thường: Hook người dẫn → thân bài giọng đọc trên B-roll → CTA người dẫn). Khi xếp: (1) câu nào nhắc lại, kết luận hay tóm tắt nội dung khác ("đó là lý do…", "vì vậy…", liệt kê lại lợi ích…) phải đứng **sau** nội dung nó nhắc tới, thường ngay trước CTA; (2) không chắc thì giữ thứ tự quay của A-roll (tên file tăng dần) và chèn giọng đọc vào chỗ hợp mạch, chỉ đảo khi có lý do và ghi lý do vào `intent` của nhịp; (3) bỏ tiếng đếm/vỗ tay trước take — `prep_summary.md` đánh dấu `[TIẾNG KHÔNG RÕ LỜI]`.
- **Chỉ B-roll + giọng đọc:** `set_aroll()` chỉ gồm đoạn giọng đọc; toàn bộ lớp hình là `broll()` (và `outro()`), không `face()`, không `hook_lower`. Hook đặt trên shot B-roll đẹp nhất mở đầu, chữ theo `best_y(t)` như B-roll. Project CapCut không có track A-roll; B-roll là track chính.
- Lớp hình phải phủ kín đoạn giọng đọc: chỗ hở báo `PICTURE GAP` và sẽ thành màn đen.

### Bước 1: Lên kịch bản dựng
- Xác định dạng video:
  - **Tư vấn / mẹo / so sánh**: dùng `brand_header()` + `sub()` mỗi shot, thêm `section()` khi sang ý mới.
  - **Showroom / khuyến mãi**: dùng `key()` mỗi shot, không header, không phụ đề.
- Chọn hook phù hợp nội dung: `hook_alert` (lưu ý/cảnh báo), `hook_question` (câu hỏi/nhu cầu), `hook_number` (top N, "3 điều"), `hook_lower` (người dẫn chiếm nửa trên khung).
- Dòng trắng của header = ngành hàng hoặc thương hiệu trong video. `tagline` theo chi nhánh trong lời nói (mặc định "BÁN LẺ TẠI KHO HẢI PHÒNG"; nói Buôn Ma Thuột thì đổi thành "BÁN LẺ TẠI KHO BUÔN MA THUỘT").

### Bước 2: Viết `work/plan.py`
API chính của `bltk2lib` (thời gian tính theo timeline đã cắt, trừ khi bọc trong `C()`):
- `set_aroll([(raw_a, raw_b), ...])`: các đoạn lời giữ lại theo thứ tự. Bỏ chỗ vấp, take lặp, câu nói dở. `C(clip, sec)` đổi giây trong clip sang đồng hồ raw; `T(raw)` đổi sang timeline; `total()` là tổng thời lượng.
- Lớp hình (phải phủ kín từ 0 tới hết, không hở, không chồng):
  - `face(a, b, push=None|"out"|"in")`: hiện người dẫn (đúng khoảnh khắc đang nói), có beauty.
  - `broll(file, src, a, b, push="auto", transition=None, zoom_lens=False, speed=None)`: mỗi shot 1.0–2.5s, khớp nội dung câu nói. `transition` tự thêm SFX dẫn.
  - `outro()`: logo động 2.93s cuối video, tự cắt đuôi shot trước nó và thêm `CLICK`.
- Chữ:
  - Hook: `hook_alert`, `hook_question`, `hook_number`, `hook_lower` (tự thêm SFX mở, lớp tối, badge).
  - `sub(a, b, text, hi=[...])`: phụ đề 1 shot, tự chia 2 dòng, tô vàng các cụm trong `hi` (1–2 cụm mỗi dòng). Viết thường, sửa lỗi nhận dạng (Serum→showroom, lễ→lẻ, Mô Thuộc→Ma Thuột).
  - `key(lead, pill_text, a, b)`: dòng trắng + pill đỏ ở 1/3 trên, cho video showroom.
  - `section(label, red_text, a, b, y=...)`: thẻ "LƯU Ý 1" + dòng đỏ.
  - `brand_header(category, a, tagline=...)`: header logo từ hết hook tới outro. Gọi **sau** `outro()`.
  - Cấp thấp: `white()`, `red()`, `pill()`, `giant()`, `shade()`, `badge()`, `fit()`, `best_y(t)`.
- Âm thanh: `add_sfx(t, KEY)`, `cut_click(t_cut)`, `music("fashion"|"corporate"|"happy"|"sunshine", vol=0.30)`.
- `finish("../capcut/plan.json")`: kiểm tra rồi xuất plan.

Nguyên tắc:
1. Chữ hook xuất hiện ngay giây 0, không chờ lời nói. Hook dài 2.7–3.9s.
2. Đổi shot theo từng cụm lời; phụ đề đổi đúng lúc đổi shot. Tiêu đề trong một cặp vào cùng lúc (không stagger) và tắt đúng lúc dứt ý đang nói. Thống nhất chính tả tên riêng/mã sản phẩm giữa tiêu đề và phụ đề.
3. Chọn B-roll sạch (loại `ok: false` nếu sản phẩm bám bụi/vết bẩn/xước rõ) và tránh lặp cùng một góc liên tiếp khi còn shot sạch khác. Transition cho khoảng 1/4–1/3 số điểm cắt, chủ yếu `Glare II`, thêm 1 transition đặc biệt mỗi đoạn (`Comparison II` khi so sánh, `Color Glitch`, `Right Flip`, `Corner Tear`/`Blown Smoke` khi thoát hook). Điểm cắt thẳng thì dùng `cut_click()`.
4. Đặt SFX theo nghĩa (bảng ở `style.md` mục 2.4), mỗi 2–3s một tiếng, không đặt 2 tiếng cùng lúc (trừ lúc mở hook).
5. Chỉ dùng 3 font, 3 màu của lib. Không sticker, không emoji.

Chạy và sửa đến khi hết `[WARN]`:
```powershell
Set-Location "<order_dir>/work"; $env:PYTHONUTF8=1; python plan.py
```
Nhóm cảnh báo: hình (`PICTURE GAP`, `PICTURE OVERLAP`, `LONG SHOT`, `LONG FACE`, `NO OUTRO`, `NO TRANSITION`, `TOO MANY TRANSITIONS`), âm thanh (`FEW SFX`, `TOO MANY SFX`, `SFX STACK`, `BGM TOO SHORT`), chữ (`TOO WIDE`, `LONG SUB`, `HILITE NOT FOUND`, `SUBS OVERLAP`, `COLLISION`, `TIGHT STACK`, `SAFE_ZONE`, `LOW_CONTRAST`, `LOW_CONTRAST RED`, `PERSON_OVERLAP`, `OFF-STYLE FONT`, `OFF-PALETTE COLOR`), tài nguyên (`MISSING ...`, `FONT FALLBACK`), nhịp nói (`PAUSE ... under B-roll`: khoảng lặng ≥ 0.25s trong đoạn giọng đang có B-roll che thì **bắt buộc** tách `set_aroll()` theo mốc gợi ý và dời các mốc `T()` rơi vào chỗ đã bỏ; `PAUSE ... on camera` chỉ là gợi ý; `OFF-BEAT`: điểm cắt/chữ rơi vào chỗ lặng thì dời tới âm đầu của từ tiếp theo).

### Bước 3: Xem trước, dựng CapCut, render demo
```powershell
$env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/preview.py" ../capcut/plan.json
node "<đường_dẫn_capcut.mjs>" build "<order_dir>/capcut/plan.json"
$env:PYTHONUTF8=1; python "<đường_dẫn_render_plan_demo.py>" "<order_dir>/capcut/plan.json" "<order_dir>/output/demo.mp4"
```
Tự kiểm duyệt: đọc hết các ảnh `work/demo_qa_*.jpg` mà `render_plan_demo.py` in ra (khung chụp từ chính `demo.mp4` lúc mỗi chữ vào = `TEXT` và mỗi nhịp cắt = `CUT`, có ghi giây), đọc dòng `Âm thanh:` và các `[WARN]`; đọc được video thì xem và nghe thêm `output/demo.mp4`. Kiểm tra: hook bật chữ ngay, không vấp; chữ không đè mặt/tóc và cụm nhiều chữ/pill cân đối khi hiện đủ; chữ trắng không chìm trên nền sản phẩm sáng; B-roll sạch không vết bẩn; phụ đề khớp lời và đúng chính tả mã sản phẩm; SFX đúng nghĩa và không át giọng; outro đúng lúc. Có lỗi (kể cả ở lượt sửa theo feedback) thì sửa `plan.py` và chạy lại cả chuỗi gồm `preview.py` → `capcut.mjs build` → `render_plan_demo.py`.
- **Âm thanh tự chuẩn hoá trong `finish()`** (`scripts/preprocess/audio_master.py`): giọng A-roll được lọc ồn, làm đều và đưa về -14.5 LUFS trên track "Giọng A-roll" (tiếng gốc của video bị tắt), nhạc nền về -26.5 LUFS, SFX tự hạ khi trùng lời hoặc làm mix vượt -1 dBFS. `vol` của `music()` bị thay bằng mức chuẩn, và `vol` của SFX chỉ giảm chứ không tăng được. Đừng chỉnh volume để bù giọng to/nhỏ. Đọc các dòng `[AUDIO]` khi `finish()` chạy và dòng `Âm thanh:` khi render demo; có `[WARN]` thì báo lại trong câu trả lời.

Trong báo cáo, nêu các hiệu ứng được thay thế gần đúng (`style.md` mục 2.5) nếu đã dùng.
