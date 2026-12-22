---
name: bltk-01
description: Edit video ngắn showroom / gạch khổ lớn / vật liệu xây dựng & nội thất (9:16 dọc 1080x1920) theo phong cách Editorial Đỏ–Trắng–Đen tối giản BLTK-01, chạy ở capcutMode "plan". Mở đầu bằng bìa tĩnh 3 frame (0.10s) có logo BANLETAIKHO.vn + tiêu đề 2 tầng; giọng đọc voice-off gọn nhanh (~19–24s); nhịp cắt B-roll sắc 0.85–1.25s/shot (Hook có thể montage nhanh 0.43s/shot); duy nhất font UTM-Bebas đứng thẳng VIẾT HOA + bảng màu Đen/Trắng/Đỏ #FF3000 + hộp đỏ góc vuông sắc (radius=0); tự đổi chữ đen trần trên nền gạch trắng ↔ chữ trắng bóng mềm trên nền tối; tiêu đề cô đọng 2–6 từ giữ bền qua 2–4 shot (không phụ đề chạy suốt bài); chỉ cắt thẳng + 3–4 lần Light Leak cam–vàng ở mốc chuyển hồi (Hook→Body, đổi mục lớn, CTA→Outro); SFX tối giản sạch (tap/ting/ding/click/kirarin/swipe + fire whoosh); nhạc nền "Product reveal" như editor; kết bằng Outro mặt tiền showroom thật không chữ. Dùng khi order chọn BLTK-01 / bltk-01 hoặc yêu cầu edit kiểu showroom editorial sạch, chữ UTM-Bebas đứng, hộp đỏ vuông, không phụ đề chạy.
---

# BLTK-01

Skill dựng video ngắn showroom theo phong cách **Editorial Đỏ–Trắng–Đen tối giản**, chạy ở chế độ **`capcutMode: "plan"`** (`capcut.mjs build` + renderer).

Làm theo **quy trình chung của hệ thống** tại `<SKILLKIT>/PIPELINE.md` (đường dẫn in trong `work/prep_summary.md`): đọc dữ liệu tiền xử lý, chạy `plan.py`, `preview.py`, `capcut.mjs build`, `render.mjs --draft`, tự duyệt, bàn giao. File này chỉ ghi phần riêng của BLTK-01.

Đọc [references/style.md](references/style.md) và xem `<SKILLKIT>/layouts/editorial_sheet.jpg` trước khi viết `work/plan.py`. File `style.md` phân rõ phần **Cố định** (font UTM-Bebas, bảng 3 màu, hộp đỏ góc vuông, bìa tĩnh 3 frame, nhịp cắt, Light Leak, SFX sạch) và phần **Linh hoạt** (6 mẫu bố cục chữ theo nội dung).

---

## Tài nguyên

`<SKILLKIT>` và `SHARED_ASSETS_DIR` in trong `work/prep_summary.md`.

- `<SKILLKIT>/layouts/editorial.py`: thư viện bố cục dựng `capcut/plan.json` — có sẵn `cover()` 3 frame, tự khử ký tự lỗi bảng mã của UTM-Bebas (`²`→`2`, `₫`→`Đ`, `°`→` DO`), tự đổi màu chữ đen/trắng theo độ sáng nền (`tone="auto"`), tự chia track và tự kiểm tra phong cách (`WARN`).
- `scripts/plan_template.py`: khung `plan.py` mẫu. Bước tiền xử lý tự chép thành `work/plan.py`.
- Dùng chung của hệ thống (`<SKILLKIT>`): `plancore.py`, `audit.py` (kiểm tra Safe-Zone, va chạm, tương phản, đè người, khoảng đen, SFX chồng), `onset.py`, `preview.py` (luôn chụp `t=0.05s` để kiểm tra bìa), `scan_zones.py` (`tone="auto"`, `best_y()`) — xem `PIPELINE.md`.
- `SHARED_ASSETS_DIR/capcut/tpl.json` (thư viện tự khai báo): animation chữ, transition (`Blissful Flare`, `Glare II`), color grade cho CapCut.
- `SHARED_ASSETS_DIR/logos/bltk_cover.png`: logo ngang trong suốt (xe đẩy đỏ `#FF3000` + chữ trắng `BANLETAIKHO.vn`) cho bìa tĩnh 3 frame đầu.
- Font chính tại `SHARED_ASSETS_DIR/fonts/UTM-Bebas.ttf` (đứng thẳng, ALL-CAPS).
- Nhạc nền: mặc định `"reveal"` = "Product reveal" của editor (tìm ở `SHARED_ASSETS_DIR/music/bltk/product_reveal.mp3` hoặc cache nhạc CapCut trên máy); dự phòng tại `SHARED_ASSETS_DIR/music/bltk/`: `"corporate"`, `"fashion"`, `"happy"`, `"sunshine"`.
- Bộ SFX sạch tại `SHARED_ASSETS_DIR/sfx/bltk/`: chỉ dùng 8 khóa trong `editorial.S` (`TAP`, `CLICK`, `TING`, `DING`, `CASH`, `KIRARIN`, `TWINKLE`, `SWIPE`).

---

## Quy trình

### Bước 0: Chọn chất liệu & lọc take thoại
1. Sau bước 0 của `PIPELINE.md`, đọc thêm `<SKILLKIT>/layouts/editorial_sheet.jpg` và nghe kỹ `work/audio.wav` (đối chiếu `work/words.txt`). Chọn ra:
   - **1 khung hình đẹp, sáng, rõ chủ thể/showroom nhất** làm ảnh nền cho `cover()`.
   - **2–3 shot mặt tiền / biển hiệu / toàn cảnh showroom** (nếu có trong B-roll) dành cho `outro_shots()` — **bắt buộc chọn đoạn đường thoáng, né xe máy chạy ngang và né biển số xe** (dịch điểm `src` sang đoạn sạch hoặc crop nhẹ).
   - Các góc rộng/trung/cận sạch nét để cắt nhịp nhanh thân bài.
2. **Lọc take vấp kỹ:** tách rõ các lượt quay hai bên khoảng lặng `> 0.4s`; câu quay lại nhiều lần thì ưu tiên take trôi chảy, chắc giọng nhất (thường là take cuối cùng sạch vấp), bỏ hẳn câu ngập ngừng, nói lặp hoặc tiếng hậu trường. Cắt sát hơi thở theo `onset.py` (chừa nghỉ tự nhiên `0.10–0.25s` ở ranh giới câu).
3. Xem dòng **"Dạng video"** ở đầu `prep_summary.md`:
   - **Chỉ B-roll + giọng đọc (dạng voice-off):** `set_aroll()` chứa các đoạn giọng đọc sạch; toàn bộ hình dùng `cover()` + `broll()`/`montage()` + `outro_shots()`.
   - **A-roll + B-roll (có người dẫn):** `set_aroll()` chọn giọng sạch. **Đan xen `face()` 2–3 nhịp tự nhiên** (mở đầu Hook + lúc trả lời ý chính + lúc chốt giới thiệu showroom) để tạo cảm giác có MC dẫn chuyện thay vì chỉ hiện 2 giây đầu; phần còn lại vẫn phủ B-roll là chủ đạo. Có thể dùng punch-in nhẹ `zoom=1.08–1.12` trên `face()` ở nhịp nhấn (không snap zoom giật mạnh, không tạo lớp tách nền).

### Bước 1: Viết `work/plan.py`

**API cốt lõi của `editorial`:**
- `C(name, sec)`, `T(raw)`, `total()`, `set_aroll([(raw_a, raw_b), ...])`: đồng hồ thời gian và cắt giọng gọn.
- **Lớp hình (phủ kín từ `0.0` tới `total()`, không hở, không chồng):**
  - `cover(file, src, top_line, red_line, show_logo=True, dark_top=False)`: **Bắt buộc** ở đầu video (`0.00–0.10s`, đúng 3 frame). `finish()` tự động đẩy shot đầu tiên và chữ Hook bắt đầu từ `0.10s` để không va chạm bìa.
  - `broll(file, src, a, b, push=None, amount=1.06, zoom=1.0, ox=0.0, oy=0.0, transition=None, speed=None)`: mỗi shot thân bài **`0.85–1.25s`** (chỉ nới `1.5–2.2s` ở shot chốt/MC). Giữ `push=None` cho cảnh đang lia máy để tránh chóng mặt; **chủ động bật `push="in"`/`"out"` (`amount=1.05–1.06`) cho cảnh đặt máy tĩnh** (tường gạch đứng yên). Dùng `zoom`, `ox`, `oy` (`oy > 0` đẩy khung lên) khi cần crop vào chi tiết đẹp hoặc bỏ tem nhãn/rìa thừa. `transition="light-leak"` chạy ở ranh giới **vào** shot này và tự thêm SFX gió nhẹ.
  - `montage([(file, src), ...], a, b)`: cắt dồn nhịp siêu nhanh (`~0.43s/shot` × 4–5 shot) cho Hook dồn nhịp.
  - `face(a, b, push=None, zoom=1.0, ox=0.0, oy=0.0, transition=None)`: hiện người dẫn khi có A-roll hình phù hợp (nên đan xen 2–3 nhịp trong bài; có thể dùng punch-in nhẹ `zoom=1.08–1.12` ở câu nhấn).
  - `outro_shots([(file, src), ...], a, b=None, transition="light-leak", push=None, amount=1.05)`: 2–3 shot mặt tiền / biển hiệu showroom kết bài (mặc định `~3.5–4.1s` cuối, tự vào bằng `light-leak`, chọn `src` né xe máy chạy ngang & biển số xe, có thể bật `push="in"` nhẹ cho mặt tiền máy tĩnh, **tuyệt đối không đặt chữ đè lên**).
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
  - `add_sfx(t, KEY)`: dùng các khóa `TAP`, `CLICK`, `TING`, `DING`, `CASH`, `KIRARIN`, `TWINKLE`, `SWIPE`, `FIRE_WHOOSH` (mở video / vào thân bài sau hook, 1 lần). Cấm `BOXING_BELL` và mọi âm thanh hoạt hình/glitch.
  - `music()` (mặc định "Product reveal" vol 0.40 từ giây 21.6, fade vào/ra 0.3s như editor) và `finish("../capcut/plan.json")`.

**Nguyên tắc biên tập cốt lõi:**
1. **Bìa tĩnh 3 frame + Hook đánh thẳng giây 0.1:** Mọi video đều mở bằng `cover()` 0.10s rồi vào thẳng câu hỏi / con số / giá sốc ngay `0.10s`.
2. **Nhịp cắt sắc, chữ đi theo Ý:** Cắt B-roll nhanh `0.85–1.25s/shot` (xen kẽ rộng → cận → trung, bỏ cảnh mờ/bẩn/lặp góc liền kề). Mỗi cụm chữ chỉ **2–6 từ** và **giữ bền xuyên qua 2–4 shot (2–4s)** cho đến khi dứt ý; không nhồi phụ đề chạy từng câu.
3. **Kỷ luật 1 font, 3 màu, 1 kiểu hộp vuông:** Chỉ UTM-Bebas đứng thẳng (không nghiêng), chỉ 3 màu của order (`WHITE`, `BLACK`, `RED` trong `editorial`, mặc định `#FFFFFF`, `#000000`, `#FF3000`; người order có thể đổi trên form), hộp đỏ góc vuông `radius=0`. KHÔNG ghi mã hex trực tiếp trong `plan.py`: luôn dùng 3 hằng số này. Ưu tiên `tone="auto"` (hoặc `tone="dark"` trên gạch trắng sạch) để chữ luôn nổi sắc nét.
4. **Transition & SFX tối giản, hiện đại:** ~90% cắt thẳng; chỉ đặt `transition="light-leak"` ở **3–4 mốc chuyển hồi** (`Hook → Body`, 1–2 lần chuyển mục lớn trong Body, và **bắt buộc ở `CTA → Outro`**). SFX khoảng 1 tiếng mỗi `2.5–3.5s`, chỉ đặt lúc đổi cụm chữ và chuyển hồi — không dùng âm thanh hoạt hình/boxing/glitch; `FIRE_WHOOSH` tối đa 1 lần.
5. **Outro mặt tiền sạch chữ, sạch xe & riêng tư:** Phần đọc tên thương hiệu + địa chỉ cuối bài dùng `outro_shots()` với 2–3 cảnh mặt tiền/biển hiệu/showroom, **không chèn chữ đè lên**, và chủ động chọn `src` né xe máy chạy ngang lẫn biển số xe.
6. **Cảnh báo riêng của BLTK-01** khi chạy `plan.py` (sửa hết): `NO COVER`, `LONG SHOT`, `TEXT ON OUTRO`, `NO TRANSITION`, `TOO MANY TRANSITIONS`, `FEW SFX`, `TOO MANY SFX`, `OFF-STYLE ...`, cùng bộ kiểm tra chung của hệ thống (`audit.py` + `PAUSE`/`OFF-BEAT`).

### Bước 2: Kiểm tra riêng khi preview và render (theo bước 2 của `PIPELINE.md`)
- Trong `work/preview_*.jpg`: frame bìa `0.05s`, hộp đỏ góc vuông, tương phản đen/trắng trên gạch, không đè mặt người dẫn.
- **Cảnh báo `[too-short] 0.00s` cho 2 dòng chữ của bìa là bình thường, bỏ qua:** bìa tĩnh cố ý chỉ dài 3 frame (`0.10s`) để làm ảnh thumbnail. Không kéo dài `cover()`, không thêm chữ bìa vào thân video; chỉ xử lý `too-short` khi nó rơi vào chữ sau `0.10s`.
