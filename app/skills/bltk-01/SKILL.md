---
name: bltk-01
description: Edit video ngắn showroom / gạch khổ lớn / vật liệu xây dựng & nội thất (9:16 dọc 1080x1920) theo phong cách Editorial Đỏ–Trắng–Đen tối giản BLTK-01, chạy ở capcutMode "plan". Mở đầu bằng bìa tĩnh 3 frame (0.10s) có logo BANLETAIKHO.vn + tiêu đề 2 tầng; giọng đọc voice-off gọn nhanh (~19–24s); nhịp cắt B-roll sắc 0.85–1.25s/shot (Hook có thể montage nhanh 0.43s/shot); duy nhất font UTM-Bebas đứng thẳng VIẾT HOA + bảng màu Đen/Trắng/Đỏ #FF3000 + hộp đỏ góc vuông sắc (radius=0); tự đổi chữ đen trần trên nền gạch trắng ↔ chữ trắng bóng mềm trên nền tối; tiêu đề cô đọng 2–6 từ giữ bền qua 2–4 shot (không phụ đề chạy suốt bài); chỉ cắt thẳng + 3–4 lần Light Leak cam–vàng ở mốc chuyển hồi (Hook→Body, đổi mục lớn, CTA→Outro); SFX tối giản sạch (tap/ting/ding/click/kirarin/swipe); nhạc nền Upbeat Corporate Funk; kết bằng Outro mặt tiền showroom thật không chữ. Dùng khi order chọn BLTK-01 / bltk-01 hoặc yêu cầu edit kiểu showroom editorial sạch, chữ UTM-Bebas đứng, hộp đỏ vuông, không phụ đề chạy.
---

# BLTK-01

Skill dựng video ngắn showroom theo phong cách **Editorial Đỏ–Trắng–Đen tối giản**, chạy ở chế độ **`capcutMode: "plan"`** (`capcut.mjs build` + renderer).

Đọc [references/style.md](references/style.md) và xem `references/reference_sheet.jpg` trước khi viết `work/plan.py`. File `style.md` phân rõ phần **Cố định** (font UTM-Bebas, bảng 3 màu, hộp đỏ góc vuông, bìa tĩnh 3 frame, nhịp cắt, Light Leak, SFX sạch) và phần **Linh hoạt** (6 mẫu bố cục chữ theo nội dung).

---

## Tài nguyên

Mọi đường dẫn dưới đây tính từ **thư mục chứa file SKILL.md này** (`<SKILL_DIR>`):

- `scripts/bltk01lib.py`: thư viện dựng `capcut/plan.json` chuẩn BLTK-01 — có sẵn `cover()` 3 frame, tự khử ký tự lỗi bảng mã của UTM-Bebas (`²`→`2`, `₫`→`Đ`, `°`→` DO`), tự đổi màu chữ đen/trắng theo độ sáng nền (`tone="auto"`), tự chia track và tự kiểm tra phong cách (`WARN`).
- `scripts/plan_template.py`: khung `plan.py` mẫu. Bước tiền xử lý tự chép thành `work/plan.py`.
- `scripts/onset.py`: đo âm lượng `work/audio.wav` bước `0.05s` để cắt sát hơi thở và chốt mốc đổi ý.
- `scripts/scan_zones.py`: quét độ sáng và khuôn mặt trên khung hình thật để chọn vùng đặt chữ.
- `scripts/preview.py`: xuất `work/preview_*.jpg` kèm Safe-Zone (`y=210..1620`, cột UI phải `x>945`), luôn chụp `t=0.05s` đầu tiên để kiểm tra bìa tĩnh 3 frame và hộp đỏ góc vuông.
- `assets/tpl.json`: animation chữ, transition (`Blissful Flare`, `Glare II`), color grade và beauty cho CapCut.
- `assets/el/logo_cover.png`: logo ngang trong suốt (xe đẩy đỏ `#FF3000` + chữ trắng `BANLETAIKHO.vn`) cho bìa tĩnh 3 frame đầu.
- Font chính tại `SHARED_ASSETS_DIR/fonts/UTM-Bebas.ttf` (đứng thẳng, ALL-CAPS).
- Nhạc nền tại `SHARED_ASSETS_DIR/music/bltk/`: mặc định `"corporate"` (`upbeat_corporate_funk.mp3`), kèm `"fashion"`, `"happy"`, `"sunshine"`.
- Bộ SFX sạch tại `SHARED_ASSETS_DIR/sfx/bltk/`: chỉ dùng 8 khóa trong `bltk01lib.S` (`TAP`, `CLICK`, `TING`, `DING`, `CASH`, `KIRARIN`, `TWINKLE`, `SWIPE`).

Chạy Python theo môi trường của order (`app/.venv`), bật UTF-8:
- **PowerShell (Windows):** `$env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/onset.py" 0.0 5.0`
- **bash/zsh (macOS):** `PYTHONUTF8=1 python3 "<SKILL_DIR>/scripts/onset.py" 0.0 5.0`

---

## Quy trình

### Bước 0: Đọc dữ liệu tiền xử lý
1. Đọc `work/prep_summary.md`, `references/style.md`, `references/reference_sheet.jpg` và `work/plan.py`.
2. Xem toàn bộ `sheet_*.jpg`, `broll/sheet_*.jpg`, `broll/strip_*.jpg` và nghe `work/audio.wav`. Chọn ra:
   - **1 khung hình đẹp, sáng, rõ chủ thể/showroom nhất** làm ảnh nền cho `cover()`.
   - **2–3 shot mặt tiền / biển hiệu / toàn cảnh showroom** (nếu có trong B-roll) dành cho `outro_shots()`.
   - Các góc rộng/trung/cận sạch nét để cắt nhịp nhanh thân bài.
3. Chạy `onset.py` quanh các ranh giới câu để cắt sạch khoảng lặng chết (chừa nghỉ tự nhiên `0.10–0.25s`).
4. Xem dòng **"Dạng video"** ở đầu `prep_summary.md`:
   - **Chỉ B-roll + giọng đọc (dạng chuẩn của BLTK-01):** `set_aroll()` chứa các đoạn giọng đọc sạch; toàn bộ hình dùng `cover()` + `broll()`/`montage()` + `outro_shots()`.
   - **A-roll + B-roll + giọng đọc:** `set_aroll()` chọn giọng sạch (ưu tiên giọng đọc hoặc tiếng A-roll sạch vấp). Cảnh người dẫn chỉ hiện ở những đoạn minh họa hành động đẹp (`face()` hoặc `broll()` tắt tiếng), thân bài vẫn phủ B-roll là chủ đạo.

### Bước 1: Viết `work/plan.py`

**API cốt lõi của `bltk01lib`:**
- `C(name, sec)`, `T(raw)`, `total()`, `set_aroll([(raw_a, raw_b), ...])`: đồng hồ thời gian và cắt giọng gọn.
- **Lớp hình (phủ kín từ `0.0` tới `total()`, không hở, không chồng):**
  - `cover(file, src, top_line, red_line, show_logo=True, dark_top=False)`: **Bắt buộc** ở đầu video (`0.00–0.10s`, đúng 3 frame). `finish()` tự động đẩy shot đầu tiên và chữ Hook bắt đầu từ `0.10s` để không va chạm bìa.
  - `broll(file, src, a, b, push=None, amount=1.06, transition=None, speed=None)`: mỗi shot thân bài **`0.85–1.25s`** (chỉ nới `1.5–2.2s` ở shot chốt/MC). Mặc định `push=None` để giữ chuyển động máy quay tự nhiên; chỉ bật `push="out"`/`"in"` cho cảnh máy tĩnh. `transition="light-leak"` chạy ở ranh giới **vào** shot này và tự thêm SFX gió nhẹ.
  - `montage([(file, src), ...], a, b)`: cắt dồn nhịp siêu nhanh (`~0.43s/shot` × 4–5 shot) cho Hook dồn nhịp.
  - `face(a, b, push=None, transition=None, beauty=True)`: hiện người dẫn khi có A-roll hình phù hợp.
  - `outro_shots([(file, src), ...], a, b=None, transition="light-leak")`: 2–3 shot mặt tiền / biển hiệu showroom kết bài (mặc định `~3.5–4.1s` cuối, tự vào bằng `light-leak`, **tuyệt đối không đặt chữ đè lên**).
- **Chữ (100% UTM-Bebas đứng thẳng, VIẾT HOA, hộp đỏ `#FF3000` góc vuông `radius=0`):**
  - `stack(top, red_text, a, b, y=370, tone="auto", anim="fade", stagger=0.0, sfx="TAP")`: 2 tầng chồng dọc (dòng trắng/đen trên + hộp đỏ dưới). Dùng `stagger=0.6–0.9` khi muốn hộp đỏ bật trễ theo nhịp chốt câu hỏi.
  - `inline(left_text, red_text, a, b, y=360, tone="auto", anim="fade", sfx="TAP")`: ghép đôi 1 hàng (`ĐA DẠNG` `[KHỔ GẠCH]`, `LÁT NỀN` `[PHÒNG KHÁCH]`).
  - `bar(text, a, b, y=380, anim="fade", sfx="TAP")`: hộp đỏ đơn gọn 2–6 từ (`[KHỔ 60X120CM]`, `[1 VIÊN = 2,16M2]`).
  - `clean(text, a, b, x=540, y=540, tone="auto", anim="fade", sfx=None)`: chữ trần 1 dòng — tự thành **đen tuyền không bóng** trên gạch trắng hoặc **trắng bóng mềm** trên nền tối.
  - `hook_number(num, top_line, red_line, end, y=470)`: Hook con số lớn bên trái + 2 dòng xếp phải (`3` | `LƯU Ý KHI` / `[MUA GẠCH KHỔ LỚN]`).
  - `poster_words(lines, a, b, x=240, y=680, tone="dark", anim="typewriter")`: cột chữ lớn trên mảng gạch trắng lệch trái (`["GẠCH", "KHỔ", "LỚN"]`).
  - `poster_stat(lead, big_num, unit, a, b, x=260, y=960, impact_at=...)`: cụm số liệu lớn xếp dọc trên nền sáng (`"1 VIÊN KHOẢNG"`, `"46"`, `"KG"`).
  - `poster_spec(main_spec, sub_unit, a, b, y=620, tone="dark")`: thông số lớn căn giữa nền gạch trắng (`"120X180"`, `"CM"`).
  - `note_sub(a, b, text, y=1260)`: chỉ dùng hãn hữu (tối đa 1–2 câu dẫn giải dài không có từ khóa), **không** dùng làm phụ đề chạy suốt bài.
- **Âm thanh:**
  - `add_sfx(t, KEY)`: chỉ dùng các khóa sạch `TAP`, `CLICK`, `TING`, `DING`, `CASH`, `KIRARIN`, `TWINKLE`, `SWIPE`.
  - `music("corporate", vol=0.28)` và `finish("../capcut/plan.json")`.

**Nguyên tắc biên tập cốt lõi:**
1. **Bìa tĩnh 3 frame + Hook đánh thẳng giây 0.1:** Mọi video đều mở bằng `cover()` 0.10s rồi vào thẳng câu hỏi / con số / giá sốc ngay `0.10s`.
2. **Nhịp cắt sắc, chữ đi theo Ý:** Cắt B-roll nhanh `0.85–1.25s/shot` (xen kẽ rộng → cận → trung, bỏ cảnh mờ/bẩn/lặp góc liền kề). Mỗi cụm chữ chỉ **2–6 từ** và **giữ bền xuyên qua 2–4 shot (2–4s)** cho đến khi dứt ý; không nhồi phụ đề chạy từng câu.
3. **Kỷ luật 1 font, 3 màu, 1 kiểu hộp vuông:** Chỉ UTM-Bebas đứng thẳng (không nghiêng), màu `#FFFFFF`, `#000000`, `#FF3000`, hộp đỏ góc vuông `radius=0`. Ưu tiên `tone="auto"` (hoặc `tone="dark"` trên gạch trắng sạch) để chữ luôn nổi sắc nét.
4. **Transition & SFX tối giản, hiện đại:** ~90% cắt thẳng; chỉ đặt `transition="light-leak"` ở **3–4 mốc chuyển hồi** (`Hook → Body`, 1–2 lần chuyển mục lớn trong Body, và **bắt buộc ở `CTA → Outro`**). SFX khoảng 1 tiếng mỗi `2.5–3.5s`, chỉ đặt lúc đổi cụm chữ và chuyển hồi — không dùng âm thanh hoạt hình/boxing/glitch.
5. **Outro mặt tiền sạch chữ:** Phần đọc tên thương hiệu + địa chỉ cuối bài dùng `outro_shots()` với 2–3 cảnh mặt tiền/biển hiệu/showroom, **không chèn chữ đè lên**.
6. **Chạy `plan.py` và xử lý sạch `[WARN]`:**
   ```powershell
   Set-Location "<order_dir>/work"
   $env:PYTHONUTF8=1; python plan.py
   ```
   Sửa hết mọi cảnh báo (`NO COVER`, `PICTURE GAP`, `LONG SHOT`, `TEXT ON OUTRO`, `NO TRANSITION`, `TOO MANY TRANSITIONS`, `FEW SFX`, `TOO MANY SFX`, `SFX STACK`, `SAFE_ZONE`, `COLLISION`, `LOW_CONTRAST`, `PERSON_OVERLAP`, `OFF-STYLE ...`).

### Bước 2: Preview, dựng CapCut và render demo
1. Xuất ảnh kiểm tra bìa tĩnh + bố cục + Safe-Zone:
   ```powershell
   $env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/preview.py" ../capcut/plan.json
   ```
2. Dựng project CapCut:
   ```powershell
   node "<đường_dẫn_capcut.mjs>" build "<order_dir>/capcut/plan.json"
   ```
3. Render video demo (in ra `work/demo_qa_*.jpg` và dòng `Cảnh báo QA tự động`):
   ```powershell
   node "<đường_dẫn_render.mjs>" "<order_dir>/capcut/plan.json" "<order_dir>/output/demo.mp4" --draft
   ```
4. **Tự kiểm duyệt thành phẩm:** Đọc `work/preview_*.jpg` (kiểm tra frame bìa `0.05s`, hộp đỏ góc vuông, tương phản đen/trắng trên gạch, không đè mặt người dẫn, không tràn Safe-Zone), đọc `work/demo_qa_*.jpg`, kiểm tra dòng `[AUDIO]` và xem/nghe `output/demo.mp4`. Nếu có lỗi thì sửa `work/plan.py` và chạy lại đủ 3 bước trên.
   - **Cảnh báo `[too-short] 0.00s` cho 2 dòng chữ của bìa là bình thường, bỏ qua:** bìa tĩnh cố ý chỉ dài 3 frame (`0.10s`) để làm ảnh thumbnail. Không kéo dài `cover()`, không thêm chữ bìa vào thân video; chỉ xử lý `too-short` khi nó rơi vào chữ sau `0.10s`.
- **Chuẩn hoá âm thanh tự động trong `finish()`:** `audio_master.py` chuẩn hoá giọng đọc, nhạc nền và SFX theo chuẩn hệ thống; không tự nâng `vol` quá mức để bù giọng.
