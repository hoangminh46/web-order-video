---
name: bltk-style2
description: Edit video ngắn bán hàng / showroom / vật liệu xây dựng & nội thất (9:16 dọc 1080x1920) theo bản "sạch" đỏ–trắng phát triển từ project V11.15, chạy ở capcutMode "plan". Nhịp cắt nhanh ~1.1–1.8s/đoạn, snap zoom A-roll ở Hook & CTA, B-roll cận cảnh đổi chiều push luân phiên phủ thân bài, color grade dịu mát & tăng nét + beauty A-roll, 2 nhóm màu chữ (trắng #FFFFFF + đỏ thương hiệu #FF3000, đỏ gạch #B83A1B cho nền sáng), đúng 2 font theo vai trò (SVN-Product Sans Bold + UTM Bebas), phụ đề sạch + chữ stagger theo lời nói, 1 kiểu pill đỏ #FF3000 & nhãn CTA 2 tầng, transition đa dạng, SFX ngắn giữ trọn đuôi âm, SFX dài tự fade, pre-lap dẫn chuyển cảnh. Không dùng sticker/emoji, chữ gold/script hay scrim.
---

# bltk-style2

Skill biên tập video showroom theo **bản sạch đỏ–trắng** phát triển từ project `V11.15`, chạy ở chế độ **`capcutMode: "plan"`** (`capcut.mjs build` + `render_plan_demo.py`).

> **Đây không phải bản sao 1:1 của V11.15.** Bản gốc dùng chữ script vàng gold có glow, nhiều font và không có phụ đề. Skill này cố ý thay bằng hệ chữ đỏ–trắng tối giản. `references/draft_analysis.json` và `reference_sheet.jpg` chỉ dùng để tham khảo nhịp cắt, grade, beauty và bố cục showroom; **không lấy font, màu gold hay hiệu ứng chữ từ đó**.

Đọc [references/style.md](references/style.md) trước khi viết `work/plan.py`. File này chia 2 phần: **Fixed** (bảng màu, 2 font, grade, beauty) và **Free** (bố cục chữ, keyframe, animation, SFX theo nội dung).

---

## Tài nguyên

Mọi đường dẫn dưới đây tính từ **thư mục chứa file SKILL.md này** (gọi là `<SKILL_DIR>`).

- `scripts/v11lib.py`: thư viện dựng `capcut/plan.json`, gồm tự đo SFX, tự chia track không chồng lấn và tự kiểm tra qua `variety()`.
- `scripts/plan_template.py`: khung `plan.py` mẫu. Bước tiền xử lý tự chép nó thành `work/plan.py`, đã điền sẵn đường dẫn import.
- `scripts/onset.py`: đo độ lớn `work/audio.wav` theo bước `0.05s` để chốt mốc cắt và đặt chữ sát âm đầu từ (`-35 dB`).
- `scripts/scan_zones.py`: quét độ sáng, độ chói, độ rối và vị trí người dẫn trên 5 dải dọc (`Top 220–460`, `Upper 460–680`, `Center 680–1080`, `Lower 1080–1360`, `Bottom 1360–1580`).
  - Người dẫn được nhận diện bằng **khuôn mặt** (model YuNet `assets/models/`), không bằng màu da. Vì vậy gỗ, gạch cotto hay đá vân be không bị báo nhầm là người.
- `scripts/preview.py`: xuất `work/preview_*.jpg` kèm khung Safe-Zone TikTok/Reels (`y=210..1650`, cột UI phải `x>945`).
- `assets/tpl.json`: animation chữ, 5 transition (`Chói lòa 2`, `Sóng bên trái`, `Sóng cuộn`, `Hút vào`, `Kéo vào`), grade và 15 bộ lọc beauty.
- `assets/music/bgm.m4a`: nhạc nền mặc định (~`85s`). Video dài hơn sẽ có cảnh báo `BGM TOO SHORT`.
- `assets/el/18e1335628e7e75dcaf1f3b52b62c093.png`: logo mặc định. Chỉ gọi `logo()` khi order yêu cầu hoặc đúng thương hiệu đó.
- SFX dùng chung (`app/assets/shared/sfx/`), truy cập qua `v11lib.S`: `WOOSH`, `WHOOSH_LONG`, `ZOOM`, `POP1–POP4`, `BELL`, `SCAN`, `CASH`, `RIGHT`/`TADA`, `WRONG`, `PENCIL`, `TYPE`, `REMEMBER`, `BALL`.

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

### Bước 1: Viết `work/plan.py`

Nếu `work/plan.py` chưa có (tức chưa tiền xử lý), chép `scripts/plan_template.py` sang rồi thay `__SCRIPTS__` bằng đường dẫn thật tới `<SKILL_DIR>/scripts`. Sau đó thay toàn bộ mốc thời gian, chữ và file trong khung bằng dữ liệu của video mới.

**API của `v11lib`:**
- `C(name, sec)`, `T(raw)`, `total()`: quy đổi giây trong clip gốc → raw timeline → timeline đã cắt.
- `set_aroll([(raw_a, raw_b, zoom_pts, opts), ...])` và `snap_zoom(dur, peak=1.16, ...)`: cắt A-roll sạch vấp. Dùng `snap_zoom` cho đoạn A-roll Hook/CTA dài `>= 2.0s`.
- `broll(file, src, a, b, push=None, transition=None)`: phủ B-roll `1.1–1.8s/shot`, tự đảo chiều zoom-in `(1.0→1.07)` / zoom-out `(1.07→1.0)`.
- `best_y(t_or_file, sec=None, region="above_head")`: tìm `y` sạch và tối trên frame thật (`"above_head"`, `"mid"`, `"lower"`).
- `compare_hook(lead, left, mid, right, t_lead, t_left, t_mid, t_right, end_t)`: Hook so sánh 3 tầng trên trục `x=540`, phía trên đầu người dẫn. Khoảng cách các tầng tự tính theo cỡ chữ.
- `pair(top, bot, a, b, y_top=490, stagger=0.38, ...)`: cặp chữ 2 dòng (`P` trắng dẫn + `BB` đỏ `#FF3000` chốt). Dòng dưới tự đặt cách `stack_gap(top_size, bot_size)`, khoảng `~104px` với cỡ mặc định.
- `stack_gap(size_a, size_b)`: khoảng cách tâm–tâm tối thiểu giữa 2 dòng chữ chồng nhau, đủ chỗ cho dấu tiếng Việt (Ố, Ễ). Dùng hàm này khi tự đặt `y`.
- `pill(text, a, b, x, y, ...)`: Pill đỏ `#FF3000` (`BB` trắng), chỉ dùng cho danh sách 2–4 món.
- `label_2tier(top, red, a, b, ...)`: nhãn CTA 2 tầng (`y=1470/1575`), pill đỏ có loop `Rung` mặc định.
- `sub(a, b, text, y=1560, size=44)`: phụ đề sạch (`<= 10` từ). Câu dài hơn khoảng `770px` **tự xuống 2 dòng cân nhau** để không bị cột icon TikTok che. Bỏ `sub` trong lúc `label_2tier` đang hiện.
- `add_sfx(t, name, vol=0.52, full=False)`: SFX `<= 1.6s` giữ trọn đuôi. SFX dài hơn (`TADA`/`RIGHT` 3.0s, `BELL` 2.2s, `PENCIL`, `REMEMBER`, `BALL`) tự cắt về `1.6s` kèm fade-out `0.45s` để không đè thoại. Truyền `full=True` khi muốn giữ trọn SFX dài trên đoạn không có thoại.
- `prelap_sfx(cut_t, name="ZOOM", lead=0.26)`: đặt SFX ngay trước điểm cắt để dẫn tai người xem vào chuyển cảnh.
- `music(src=0.0, vol=0.18)` và `finish(out_plan="../capcut/plan.json")`: chạy `variety()` rồi xuất `plan.json`.

**Nguyên tắc biên tập cốt lõi:**
1. **A-roll sạch và có lực:** Bỏ hết đoạn vấp hoặc ngập ngừng, ưu tiên take trọn câu (tránh mảnh `< 0.9s`). Hook và CTA dùng `snap_zoom`. Nếu có B-roll mặt tiền, bảng hiệu hoặc toàn cảnh showroom, ưu tiên phủ lên đoạn đọc địa chỉ/CTA qua transition `Chói lòa 2` hoặc `Sóng cuộn`.
2. **B-roll luôn có chuyển động và đúng ngữ cảnh:** Xem `broll/sheet_*.jpg` để chọn cảnh nét, hợp lời thoại.
3. **Kỷ luật 2 font, 1 kiểu hộp:** Chỉ dùng `P` (`SVN-Product Sans Bold`) và `BB` (`UTM Bebas`). Hộp duy nhất là Pill đỏ `#FF3000`. Không hộp đen, không sticker/emoji, không chữ gold/script, không scrim.
4. **Đặt chữ đúng vùng:**
   - **Trên A-roll:** theo `scan_zones.py` / `best_y(t)`. Ưu tiên `Upper 460–680` nếu thoáng, tự né khi đầu hoặc thân người dẫn chiếm vùng đó.
   - **Trên B-roll:** giữ chữ ở `Upper 460–680` (`pair` mặc định `y_top=490`), không dời xuống `Center`, để phần giữa khung khoe sản phẩm.
   - **Tách vai trò:** Thân bài dùng `pair()` chữ trần. `pill()` chỉ cho danh sách 2–4 món, không trộn với chữ hero đỏ. CTA dùng 1 cụm `label_2tier()`.
   - **Stagger và đa dạng:** Không bật 2 dòng cùng lúc (`stagger=0.35–0.50`). Dùng tối thiểu 4 loại animation vào, mỗi loại `<= 35%`.
5. **Chạy `plan.py` và xử lý hết `[WARN]`:**
   ```powershell
   Set-Location "<order_dir>/work"
   $env:PYTHONUTF8=1; python plan.py
   ```
   Sửa hết các cảnh báo trước khi sang Bước 2:
   - Vị trí và bố cục: `COLLISION`, `TIGHT STACK`, `SAFE_ZONE`, `IMBALANCED_PAIR`, `TOO WIDE`, `LONG SUB`.
   - Tương phản và người dẫn: `LOW_CONTRAST`, `LOW_CONTRAST RED`, `PERSON_OVERLAP`.
   - Kỷ luật phong cách: `TOO MANY FONTS`, `SIMULTANEOUS PAIR`, `MOULD`, `ONE ANIMATION`, `FEW ANIMATIONS`, `LONE PILL`, `STYLE MIX`.
   - Chuyển động và âm thanh: `STATIC BROLL`, `NO SNAP ZOOM`, `TRUNCATED SFX`, `BGM TOO SHORT`.
   - Tài nguyên: `MISSING FONT`, `FONT FALLBACK`.

### Bước 2: Preview, dựng CapCut và render `demo.mp4`
1. Xuất ảnh kiểm tra bố cục và Safe-Zone (chạy trong `work/`):
   ```powershell
   $env:PYTHONUTF8=1; python "<SKILL_DIR>/scripts/preview.py" ../capcut/plan.json
   ```
2. Dựng project CapCut (`<order_dir>/capcut/project/`):
   ```powershell
   node "<đường_dẫn_capcut.mjs>" build "<order_dir>/capcut/plan.json"
   ```
3. Render video demo (`<= 1280px`, H.264):
   ```powershell
   $env:PYTHONUTF8=1; python "<đường_dẫn_render_plan_demo.py>" "<order_dir>/capcut/plan.json" "<order_dir>/output/demo.mp4"
   ```
4. **Tự kiểm duyệt thành phẩm:** Xem và nghe `output/demo.mp4`. Kiểm tra: mở đầu sạch không vấp, chữ vào đúng nhịp nói, tương phản rõ, zoom mượt, SFX tự nhiên và không át thoại. Nếu chưa đạt, sửa `work/plan.py` rồi chạy lại chuỗi `plan.py` → `capcut.mjs build` → `render_plan_demo.py`.
