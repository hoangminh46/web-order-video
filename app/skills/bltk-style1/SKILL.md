---
name: bltk-style1
description: Edit video ngắn bán hàng / showroom / vật liệu xây dựng & nội thất (9:16 dọc 1080x1920) theo bản "sạch" đỏ–trắng phát triển từ project V11.15, chạy ở capcutMode "plan". Nhịp cắt nhanh ~1.1–1.8s/đoạn, A-roll zoom chậm 1.11→1.0, B-roll phủ thân bài với chuyển động kiểu bltk-style2 (nửa số shot zoom-out chậm, có zoom-in, còn lại rung tay), color grade dịu mát & tăng nét + beauty A-roll, hệ chữ dùng chung với bltk-style2 (Montserrat Bold nghiêng: trắng bóng đổ cứng, đỏ #FF3000 viền trắng, pill đỏ #FF3000 bo 0.2; SVN-Justice League cho vế so sánh ở Hook; phụ đề SVN-Nexa Rush Black trắng + cụm vàng #FFF089 trên hộp đen 50%), 1 kiểu pill đỏ #FF3000 & nhãn CTA 2 tầng; animation, transition và SFX lấy từ bltk-style2 (Mini Zoom chủ đạo, Glare II, SFX gốc của tác giả BANLETAIKHO đặt trên từng nhịp cắt và từ khoá). Không dùng sticker/emoji, chữ gold/script hay scrim.
---

# bltk-style1

Skill biên tập video showroom theo **bản sạch đỏ–trắng** phát triển từ project `V11.15`, chạy ở chế độ **`capcutMode: "plan"`** (`capcut.mjs build` + `render.mjs --draft`).

> **Đây không phải bản sao 1:1 của V11.15.** Bản gốc dùng chữ script vàng gold có glow, nhiều font và không có phụ đề. Skill này cố ý thay bằng hệ chữ đỏ–trắng tối giản, dùng chung font/màu/kiểu chữ với `bltk-style2`. `references/draft_analysis.json` và `reference_sheet.jpg` chỉ dùng để tham khảo nhịp cắt, grade, beauty và bố cục showroom; **không lấy font, màu gold hay hiệu ứng chữ từ đó**.

Đọc [references/style.md](references/style.md) trước khi viết `work/plan.py`. File này chia 2 phần: **Fixed** (bảng màu, 3 font, grade, beauty) và **Free** (bố cục chữ, keyframe, animation, SFX theo nội dung).

---

## Tài nguyên

Mọi đường dẫn dưới đây tính từ **thư mục chứa file SKILL.md này** (gọi là `<SKILL_DIR>`).

- `scripts/v11lib.py`: thư viện dựng `capcut/plan.json`, gồm tự đo SFX, tự chia track không chồng lấn và tự kiểm tra qua `variety()`.
- `scripts/plan_template.py`: khung `plan.py` mẫu. Bước tiền xử lý tự chép nó thành `work/plan.py`, đã điền sẵn đường dẫn import.
- `scripts/onset.py`: đo độ lớn `work/audio.wav` theo bước `0.05s` để chốt mốc cắt và đặt chữ sát âm đầu từ (`-35 dB`).
- `scripts/scan_zones.py`: quét độ sáng, độ chói, độ rối và vị trí người dẫn trên 5 dải dọc (`Top 220–460`, `Upper 460–680`, `Center 680–1080`, `Lower 1080–1360`, `Bottom 1360–1580`).
  - Người dẫn được nhận diện bằng **khuôn mặt** (model YuNet dùng chung tại `SHARED_ASSETS_DIR/models/`), không bằng màu da. Vì vậy gỗ, gạch cotto hay đá vân be không bị báo nhầm là người.
- `scripts/preview.py`: xuất `work/preview_*.jpg` kèm khung Safe-Zone TikTok/Reels (`y=210..1650`, cột UI phải `x>945`).
- `assets/tpl.json`: 6 animation chữ và 9 transition của bltk-style2 (`Glare II`, `Comparison II`, `Corner Tear`, `Color Glitch`, `Right Flip`, `Snapshot`, `Blissful Flare`, `Blown Smoke`, `Delay Zoom`), grade và 15 bộ lọc beauty của V11.15.
- Nhạc nền: 4 bài funk của tác giả dùng chung với bltk-style2 tại `SHARED_ASSETS_DIR/music/bltk/`, chọn bằng `music(name=...)`: `"corporate"` (mặc định, Upbeat Corporate Funk ~89s), `"fashion"` (~69s), `"happy"` (~110s), `"sunshine"` (~60s). Video dài hơn bài nhạc sẽ có cảnh báo `BGM TOO SHORT` → đổi sang bài dài hơn.
- `assets/el/18e1335628e7e75dcaf1f3b52b62c093.png`: logo mặc định. Chỉ gọi `logo()` khi order yêu cầu hoặc đúng thương hiệu đó.
- 28 SFX gốc của tác giả dùng chung tại `SHARED_ASSETS_DIR/sfx/bltk/` (cùng kho với bltk-style2), truy cập qua `v11lib.S` theo mục đích — bảng ở `references/style.md` mục 2.4.

### Cách chạy lệnh Python

Dùng đúng Python mà order chỉ định (thường là `app/.venv`). Đặt UTF-8 theo shell:

- **PowerShell (Windows):** `$env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/onset.py" 4.4 8.3`
- **bash/zsh (macOS):** `PYTHONUTF8=1 python3 "<SKILL_DIR>/scripts/onset.py" 4.4 8.3`

Các ví dụ bên dưới viết theo PowerShell. Mọi script đều chạy **bên trong `<order_dir>/work`**.

---

## Quy trình

### Bước 0: Đọc dữ liệu đã tiền xử lý
1. Nếu đã có `work/prep_summary.md`, **bỏ qua** các bước seed, transcribe, catalog và quality.
2. Đọc `work/prep_summary.md`, `references/style.md` và `work/plan.py` (khung mẫu). Xem toàn bộ `sheet_*.jpg` và `broll/strip_*.jpg`. Nghe `work/audio.wav` để chọn take, không mở video gốc nặng trong `input/`.
3. Chạy `onset.py` quanh các mốc nghi chuyển take, và `scan_zones.py` để lấy bản đồ vùng đặt chữ:
   ```powershell
   $env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/onset.py" <t1_start> <t1_end> [<t2_start> <t2_end> ...]
   $env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/scan_zones.py"
   ```
4. Xem dòng **"Dạng video"** ở đầu `prep_summary.md` (xem mục *Nguồn có giọng đọc riêng* bên dưới).

### Nguồn có giọng đọc riêng
File giọng đọc đã được chuẩn hoá âm lượng và nối **sau** A-roll trên cùng đồng hồ raw (`clips.json` gắn `"voice": true`, mục 1 của `prep_summary.md` ghi `[GIỌNG ĐỌC]`). Vì vậy `audio.wav`, `transcript.json`, `onset.py`, `C(tên_file_giọng_đọc, giây)` và `sub()` dùng như A-roll, và `set_aroll()` trộn được đoạn A-roll lẫn đoạn giọng đọc theo thứ tự kể chuyện. `finish()` tự đưa đoạn giọng đọc lên track audio **"Giọng đọc"** (không có hình).
- **A-roll + B-roll + giọng đọc:** đoạn A-roll dùng như thường. Đoạn giọng đọc không có hình nên phải được `broll()` phủ kín; nếu hở, `variety()` báo `NO PICTURE` (sẽ thành màn đen). `push_zoom` và `transition` trên dòng giọng đọc bị bỏ và báo `VOICE ROW`; đặt chúng trên các `broll()` phủ đoạn đó. Prompt ghi giọng đọc thuộc đoạn nào thì đặt đúng chỗ đó; không ghi thì xếp theo mạch nội dung (thường: Hook người dẫn → thân bài giọng đọc trên B-roll → CTA người dẫn). Khi xếp: (1) câu nào nhắc lại, kết luận hay tóm tắt nội dung khác ("đó là lý do…", "vì vậy…", liệt kê lại lợi ích…) phải đứng **sau** nội dung nó nhắc tới, thường ngay trước CTA; (2) không chắc thì giữ thứ tự quay của A-roll (tên file tăng dần) và chèn giọng đọc vào chỗ hợp mạch, chỉ đảo khi có lý do và ghi lý do vào `intent` của nhịp; (3) bỏ tiếng đếm/vỗ tay trước take — `prep_summary.md` đánh dấu `[TIẾNG KHÔNG RÕ LỜI]`.
- **Chỉ B-roll + giọng đọc:** `set_aroll()` chỉ gồm đoạn giọng đọc, `broll()` phủ kín từ 0 tới `total()`. Không có người dẫn: `compare_hook()` đặt chữ theo frame B-roll, `best_y(t)` đọc frame B-roll, bỏ qua các quy tắc chỉ dành cho A-roll (beauty, `push_zoom`, `PERSON_OVERLAP`). Project CapCut không có track A-roll; B-roll là track chính.

### Bước 1: Viết `work/plan.py`

Nếu `work/plan.py` chưa có (tức chưa tiền xử lý), chép `scripts/plan_template.py` sang rồi thay `__SCRIPTS__` bằng đường dẫn thật tới `<SKILL_DIR>/scripts`. Sau đó thay toàn bộ mốc thời gian, chữ và file trong khung bằng dữ liệu của video mới.

**API của `v11lib`:**
- `C(name, sec)`, `T(raw)`, `total()`: quy đổi giây trong clip gốc → raw timeline → timeline đã cắt.
- `set_aroll([(raw_a, raw_b, zoom_pts, opts), ...])` và `push_zoom(dur, "out"|"in", amount=1.11)`: cắt A-roll sạch vấp; đoạn A-roll lộ ra `>= 2.0s` dùng `push_zoom`. `opts=dict(transition="Glare II")` đặt transition ở **cuối** đoạn đó.
- `broll(file, src, a, b, push="auto", amount=1.10, transition=None, zoom_lens=False, speed=None)`: phủ B-roll `1.0–2.5s/shot` với chuyển động kiểu bltk-style2. `transition` chạy ở **cuối** shot này sang shot B-roll kế tiếp và tự thêm SFX dẫn.
- `best_y(t_or_file, sec=None, region="above_head")`: tìm `y` sạch và tối trên frame thật (`"above_head"`, `"mid"`, `"lower"`).
- `compare_hook(lead, left, mid, right, t_lead, t_left, t_mid, t_right, end_t)`: Hook so sánh 3 tầng trên trục `x=540`, phía trên đầu người dẫn. Khoảng cách các tầng tự tính theo cỡ chữ.
- `pair(top, bot, a, b, y_top=490, stagger=0.0, ...)`: cặp chữ 2 dòng (Montserrat nghiêng: trắng dẫn + đỏ `#FF3000` viền trắng chốt, tự thu cỡ cho vừa khung). Dòng dưới tự đặt cách `stack_gap(top_size, bot_size)`, khoảng `~104px` với cỡ mặc định.
- `stack_gap(size_a, size_b)`: khoảng cách tâm–tâm tối thiểu giữa 2 dòng chữ chồng nhau, đủ chỗ cho dấu tiếng Việt (Ố, Ễ). Dùng hàm này khi tự đặt `y`.
- `pill(text, a, b, x, y, ...)`: Pill đỏ `#FF3000` bo 0.2 (chữ trắng Montserrat nghiêng), chỉ dùng cho danh sách 2–4 món (mỗi pill tự có `KIRATSU`).
- `label_2tier(top, red, a, b, ...)`: nhãn CTA 2 tầng (`y=1470/1575`), 2 dòng vào cùng lúc bằng `Mini Zoom` + `TING`.
- `sub(a, b, text, y=1560, size=44, hi=[...])`: phụ đề SVN-Nexa Rush Black trắng trên hộp đen 50% (`<= 10` từ); các cụm trong `hi` (1–2 cụm từ khoá) tô vàng `#FFF089`. Câu dài hơn khoảng `770px` **tự xuống 2 dòng cân nhau** để không bị cột icon TikTok che. Bỏ `sub` trong lúc `label_2tier` đang hiện.
- `add_sfx(t, KEY, vol=None, dur=None)`: đặt SFX giữ trọn đuôi, âm lượng theo mức tác giả; truyền `dur` để cắt ngắn (tự fade).
- `prelap_sfx(cut_t, name="SWIPE", lead=0.25)` và `cut_click(cut_t)`: âm dẫn ngay trước điểm cắt (whoosh, hoặc tiếng chụp ảnh −0.13s cho cắt thẳng).
- `music(src=0.0, vol=0.18, name="corporate")` và `finish(out_plan="../capcut/plan.json")`: chạy `variety()` rồi xuất `plan.json`.

**Nguyên tắc biên tập cốt lõi:**
1. **A-roll sạch và có lực:** Bỏ hết đoạn vấp hoặc ngập ngừng, ưu tiên take trọn câu (tránh mảnh `< 0.9s`). Đoạn A-roll lộ ra dùng `push_zoom`. Nếu có B-roll mặt tiền, bảng hiệu hoặc toàn cảnh showroom, ưu tiên phủ lên đoạn đọc địa chỉ/CTA qua transition `Glare II` hoặc `Right Flip`.
2. **B-roll luôn có chuyển động, sạch sẽ và đúng ngữ cảnh:** Xem kỹ `broll/grids/clip_*.jpg` và `broll/sheet_*.jpg` để chọn cảnh nét, hợp lời thoại; loại (`ok: false`) những đoạn sản phẩm có vết bẩn, bụi, xước rõ trên bề mặt và hạn chế lặp lại cùng một góc/cảnh liên tiếp khi còn shot sạch khác.
3. **Kỷ luật 3 font, 3 màu (giống bltk-style2):** Montserrat Bold nghiêng (`P`/`BB`/`M` đều trỏ về font này), SVN-Justice League (`JL`, vế so sánh Hook), SVN-Nexa Rush Black (`NX`, phụ đề). Màu chữ chỉ có trắng, đỏ `#FF3000`, vàng `#FFF089` (chỉ trong phụ đề). Viền/bóng do lib tự đặt theo màu. Hộp tiêu đề duy nhất là Pill đỏ `#FF3000`. Không hộp đen (trừ phụ đề), không sticker/emoji, không chữ gold/script, không scrim.
4. **Đặt chữ đúng vùng & đúng nhịp:**
   - **Trên A-roll:** theo `scan_zones.py` / `best_y(t)`. Ưu tiên `Upper 460–680` nếu thoáng, tự né khi đầu, tóc hoặc thân người dẫn chiếm vùng đó; khi xếp nhiều `pill()`, kiểm tra trạng thái hiện đủ cả cụm sao cho cân đối.
   - **Trên B-roll:** giữ chữ ở `Upper 460–680` (`pair` mặc định `y_top=490`), không dời xuống `Center`, để phần giữa khung khoe sản phẩm.
   - **Khớp nhịp nói & chính tả:** `pair()`/`pill()` phải tắt đúng lúc dứt ý đang nói, không kéo trễ sang câu tiếp theo; giữ nguyên cách viết mã sản phẩm/tên riêng (ví dụ `AC-902VN`) thống nhất giữa tiêu đề và phụ đề.
   - **Tách vai trò:** Thân bài dùng `pair()` chữ trần. `pill()` chỉ cho danh sách 2–4 món, không trộn với chữ hero đỏ. CTA dùng 1 cụm `label_2tier()`.
   - **Animation, transition, SFX theo bltk-style2:** `Mini Zoom` cho gần như mọi chữ, 2 dòng của một cặp vào cùng lúc; `Glare II` cho khoảng 1/4–1/3 số điểm cắt; SFX theo nghĩa, khoảng 1 tiếng mỗi 2–3s (bảng ở `style.md` mục 2.4).
5. **Chạy `plan.py` và xử lý hết `[WARN]`:**
   ```powershell
   Set-Location "<order_dir>/work"
   $env:PYTHONUTF8=1; python plan.py
   ```
   Sửa hết các cảnh báo trước khi sang Bước 2:
   - Vị trí và bố cục: `COLLISION`, `TIGHT STACK`, `SAFE_ZONE`, `IMBALANCED_PAIR`, `TOO WIDE`, `LONG SUB`.
   - Tương phản và người dẫn: `LOW_CONTRAST`, `LOW_CONTRAST RED`, `PERSON_OVERLAP`.
   - Kỷ luật phong cách: `OFF-STYLE FONT`, `OFF-PALETTE COLOR`, `HILITE NOT FOUND`, `OFF-STYLE ANIM`, `LONE PILL`, `STYLE MIX`.
   - Chuyển động và âm thanh: `NO ZOOM`, `LONG SHOT`, `NO TRANSITION`, `TOO MANY TRANSITIONS`, `TRANSITION GOES NOWHERE`, `UNKNOWN TRANSITION`, `FEW SFX`, `TOO MANY SFX`, `SFX STACK`, `TRUNCATED SFX`, `BGM TOO SHORT`.
   - Tài nguyên: `MISSING FONT`, `FONT FALLBACK`.
   - Nhịp nói: `PAUSE ... under B-roll` (khoảng lặng ≥ 0.25s trong một đoạn A-roll đang có B-roll che) thì **bắt buộc** tách dòng `set_aroll()` đúng theo mốc gợi ý và dời mốc `T()` rơi vào chỗ đã bỏ. `PAUSE ... on camera` chỉ là gợi ý, có thể giữ nguyên. `OFF-BEAT` (điểm cắt/chữ rơi vào chỗ lặng) thì dời tới âm đầu của từ tiếp theo.

### Bước 2: Preview, dựng CapCut và render `demo.mp4`
1. Xuất ảnh kiểm tra bố cục và Safe-Zone (chạy trong `work/`):
   ```powershell
   $env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/preview.py" ../capcut/plan.json
   ```
2. Dựng project CapCut (`<order_dir>/capcut/project/`):
   ```powershell
   node "<đường_dẫn_capcut.mjs>" build "<order_dir>/capcut/plan.json"
   ```
3. Render video demo bằng Remotion (1080x1920 30fps, cùng bộ vẽ và chất lượng với nút "Xuất MP4" trên web):
   ```powershell
   node "<đường_dẫn_render.mjs>" "<order_dir>/capcut/plan.json" "<order_dir>/output/demo.mp4" --draft
   ```
4. **Tự kiểm duyệt thành phẩm:** Đọc hết các ảnh `work/demo_qa_*.jpg` mà `render.mjs --draft` in ra (khung chụp từ chính `demo.mp4` lúc mỗi chữ vào = `TEXT` và mỗi nhịp cắt = `CUT`, có ghi giây): chữ không đè mặt/thân/tóc người dẫn, cụm nhiều pill cân đối khi hiện đủ, chữ trắng không chìm trên nền sản phẩm trắng, B-roll sạch không bám bụi/vết bẩn, không tràn mép hay lệch Safe-Zone, khung không đen/nhòe. Đọc dòng `Âm thanh:` và các `[WARN]`. Đọc được video thì xem và nghe thêm `output/demo.mp4`. Kiểm tra: mở đầu sạch không vấp, chữ vào và tắt đúng nhịp nói, tương phản rõ, zoom mượt, SFX tự nhiên và không át thoại. Nếu chưa đạt (kể cả ở lượt sửa theo feedback), sửa `work/plan.py` rồi chạy lại cả `preview.py` → `capcut.mjs build` → `render.mjs --draft`.
- **Âm thanh tự chuẩn hoá trong `finish()`** (`scripts/preprocess/audio_master.py`): giọng A-roll được lọc ồn, làm đều và đưa về -14.5 LUFS trên track "Giọng A-roll" (tiếng gốc của video bị tắt), nhạc nền về -26.5 LUFS, SFX tự hạ khi trùng lời hoặc làm mix vượt -1 dBFS. `vol` của `music()` bị thay bằng mức chuẩn, và `vol` của SFX chỉ giảm chứ không tăng được. Đừng chỉnh volume để bù giọng to/nhỏ. Đọc các dòng `[AUDIO]` khi `finish()` chạy và dòng `Âm thanh:` khi render demo; có `[WARN]` thì báo lại trong câu trả lời.
