---
name: v11-15
description: Edit video ngắn bán hàng / showroom / vật liệu xây dựng & nội thất (9:16 dọc 1080x1920) theo phong cách V11.15 ở chế độ capcutMode "plan": nhịp cắt nhanh ~1.1–1.8s/đoạn, snap zoom A-roll ở Hook & CTA, B-roll cận cảnh đổi chiều push luân phiên phủ thân bài, color grade dịu mát & tăng nét + beauty A-roll, bộ 2 font kỷ luật theo vai trò (SVN-Product Sans Bold + UTM Bebas), phụ đề sạch + typography stagger theo lời nói, đồng nhất 1 kiểu pill đỏ #FF3000 & nhãn 2 tầng UTM Bebas, transition đa dạng (Chói lòa 2, Sóng cuộn, Sóng bên trái), nhạc nền và SFX giữ trọn đuôi âm + pre-lap dẫn chuyển cảnh.
---

# v11-15

Skill biên tập video phong cách showroom `V11.15`, chạy ở chế độ **`capcutMode: "plan"`** (`capcut.mjs build` + `render_plan_demo.py`). Skill tích hợp bộ thư viện Python (`scripts/v11lib.py`, `scan_zones.py`, `onset.py`, `preview.py`) để xuất `capcut/plan.json` 100% lớp native CapCut, tự đo thời lượng SFX thật, tự chia track không chồng lấn và tự kiểm tra chất lượng hình/chữ qua `variety()`.

> Đọc [references/style.md](file:///C:/Users/Admin/Desktop/Project/web-order-video-main/app/skills/v11-15/references/style.md) trước khi viết `work/plan.py` để nắm rõ phần **Fixed** (nhận diện, bảng màu, 2 font, grade, beauty) và phần **Free** (biến hóa bố cục chữ, keyframe, animation, SFX theo nội dung thực tế).

---

## Tài nguyên & Công cụ của Skill

- **Thư mục skill:** `C:/Users/Admin/Desktop/Project/web-order-video-main/app/skills/v11-15`
- **Thư viện dựng plan:** `scripts/v11lib.py`
- **Công cụ kiểm tra trước & sau khi dựng plan:**
  - `scripts/onset.py` — đo độ lớn `work/audio.wav` từng `0.05s` để chốt mốc cắt A-roll và đặt chữ sát âm đầu từ (`-35 dB`).
  - `scripts/scan_zones.py` — quét độ sáng (`luma`), độ chói (`bright%`), độ rối và vị trí người dẫn (`[PERSON]`) trên 5 dải dọc của từng clip để chọn vùng đặt chữ sạch.
  - `scripts/preview.py` — xuất `work/preview_0.jpg` kèm khung Safe-Zone TikTok/Reels (`y=210..1650`, cột UI phải `x>945`) từ `capcut/plan.json` để soát đè mặt/nền sáng trước khi render video.
- **Template CapCut (`assets/tpl.json`):** `26` animation chữ gọn (`0.4–0.55s`), `5` transition (`Chói lòa 2`, `Sóng bên trái`, `Sóng cuộn`, `Hút vào`, `Kéo vào`), `grade` dịu mát/tăng nét và `15` bộ lọc `beauty`.
- **Nhạc nền mặc định:** `assets/music/bgm.m4a` (`Upbeat Groovy Funk`, ~`85.38s`).
- **Logo mặc định (`assets/el/`):** `18e1335628e7e75dcaf1f3b52b62c093.png` — chỉ gọi `logo()` khi order yêu cầu hoặc đúng thương hiệu tương ứng; bỏ qua (hoặc dùng file logo riêng của khách nếu có) trong các trường hợp khác.
- **SFX dùng chung (`app/assets/shared/sfx/`):** `v11lib.S` (`WOOSH`, `WHOOSH_LONG`, `ZOOM`, `POP1–POP4`, `BELL`, `SCAN`, `CASH`, `RIGHT`/`TADA`, `WRONG`, `PENCIL`, `TYPE`, `REMEMBER`, `BALL`).

---

## Quy trình thực hiện

### Bước 0: Đường chạy nhanh (`work/prep_summary.md`)
1. Nếu `work/prep_summary.md` đã tồn tại, **bỏ qua** seed/transcribe/catalog/quality.
2. Đọc `work/prep_summary.md`, `references/style.md`, xem toàn bộ `sheet_*.jpg` / `broll/strip_*.jpg` và **nghe trực tiếp `work/audio.wav`** (không mở video gốc nặng trong `input/`) để kiểm duyệt take.
3. Chạy `onset.py` quanh các mốc nghi chuyển take (ví dụ mốc giây bên dưới) và `scan_zones.py` để lấy bản đồ vùng tối/sạch:
   ```powershell
   PYTHONUTF8=1 python "C:/Users/Admin/Desktop/Project/web-order-video-main/app/skills/v11-15/scripts/onset.py" <t1_start> <t1_end> [<t2_start> <t2_end> ...]
   PYTHONUTF8=1 python "C:/Users/Admin/Desktop/Project/web-order-video-main/app/skills/v11-15/scripts/scan_zones.py"
   ```

### Bước 1: Soạn `work/plan.py` (dùng `v11lib.py`)

**API nhanh của `v11lib`:**
- `C(name, sec)` / `T(raw)` / `total()`: quy đổi giờ clip gốc → raw timeline → timeline đã cắt.
- `set_aroll([(raw_a, raw_b, zoom_pts, opts), ...])` & `snap_zoom(dur, peak=1.16, ...)`: cắt A-roll sạch vấp; dùng `snap_zoom` cho Hook/CTA A-roll (`>= 2.0s`).
- `broll(file, src, a, b, push=None, transition=None)`: phủ B-roll nhịp `1.1–2.2s/shot`, tự động đảo chiều zoom-in `(1.0->1.07)` / zoom-out `(1.07->1.0)`.
- `best_y(t_or_file, sec=None, region="above_head")`: tự dò tọa độ `y` sạch/tối trên frame thật (`"above_head"`, `"mid"`, `"lower"`).
- `compare_hook(lead, left, mid, right, t_lead, t_left, t_mid, t_right, end_t, mode="vertical")`: Hook so sánh 3 tầng trục giữa `x=540` phía trên đầu người dẫn.
- `pair(top_text, bot_text, a, b, y_top=490, y_bot=585, stagger=0.38, ...)`: cặp chữ Kinetic 2 dòng (`P` trắng `#FFFFFF` dẫn + `BB` đỏ `#FF3000` chốt) có stagger sẵn.
- `pill(text, a, b, x, y, ...)` & `label_2tier(top_text, red_text, a, b, ...)`: hộp Pill đỏ `#FF3000` (`BB` trắng) cho danh sách liệt kê 2–4 món và nhãn 2 tầng CTA cuối (`y=1470/1575`).
- `sub(a, b, text, y=1560, size=44)`: phụ đề sạch (`<= 10` từ/câu); bỏ `sub` ở đoạn CTA cuối nếu đang hiện `label_2tier` ở cùng vùng dưới.
- `add_sfx(t, name, vol=0.52)` & `prelap_sfx(cut_t, name="ZOOM", lead=0.26)`: đặt SFX giữ nguyên độ dài tự nhiên (không cắt cụt về `0.3s`).
- `music(src=0.0, vol=0.18)` & `finish(out_plan="../capcut/plan.json", grade=True)`: kiểm tra `variety()` và xuất `plan.json`.

**Nguyên tắc biên tập cốt lõi:**
1. **A-roll sạch & có lực:** Bỏ toàn bộ đoạn vấp/ngập ngừng, ưu tiên take trọn câu (tránh cắt vụn `< 0.9s` nếu đã có take nói đủ ý). Hook & CTA A-roll dùng `snap_zoom`. Nếu kho B-roll có cảnh mặt bằng/bảng hiệu/không gian showroom phù hợp, ưu tiên phủ B-roll lên đoạn đọc địa chỉ/CTA sau transition (`Chói lòa 2` hoặc `Sóng cuộn`).
2. **B-roll 100% có chuyển động & đúng ngữ cảnh:** Quan sát trực tiếp `broll/sheet_*.jpg` để chọn cảnh nét, hợp lời thoại, không để shot tĩnh.
3. **Kỷ luật 2 font & 1 kiểu hộp:** Chỉ dùng `P` (`SVN-Product Sans Bold`) và `BB` (`UTM Bebas`). Kiểu hộp duy nhất là Pill đỏ `#FF3000` (không tự tạo hộp đen, không dùng sticker/emoji, không phủ lớp tối Scrim).
4. **Đặt chữ đúng vùng (A-roll né chủ thể, B-roll giữ `Upper`):**
   - **Trên A-roll:** Đặt chữ theo vùng trống không dính chủ thể dựa vào `scan_zones.py` / `best_y(t)` (ưu tiên `Upper 460–680` nếu thoáng; tự né sang vùng trống khác khi đầu/thân người dẫn chiếm vùng đó).
   - **Trên B-roll:** Giữ chữ Kinetic ở vùng **`Upper (460–680)`** (`y_top=490, y_bot=585`), không dời xuống `Center`, tách thoáng khỏi phụ đề dưới (`y=1560`) và nhường phần giữa khung hình khoe sản phẩm.
   - **Tách bạch vai trò:** Câu trả lời & thân bài dùng `pair()` chữ trần (`P` trắng + `BB` đỏ `#FF3000`); `pill()` chỉ dùng cho danh sách liệt kê 2–4 món liên tiếp (không trộn `pill()` đè lên chữ hero `#FF3000`); CTA cuối dùng 1 cụm `label_2tier()`.
   - **Stagger & đa dạng animation:** Không bật 2 dòng cùng lúc máy móc (`stagger=0.35–0.50`); dùng tối thiểu `4` loại animation vào khác nhau (`<= 35%` cho 1 loại).
5. **Chạy `plan.py` và xử lý sạch mọi `[WARN]`:**
   ```powershell
   Set-Location "<order_dir>/work"
   PYTHONUTF8=1 python plan.py
   ```
   Sửa hết các cảnh báo (`COLLISION`, `SAFE_ZONE`, `LOW_CONTRAST`, `PERSON_OVERLAP`, `IMBALANCED_PAIR`, `TOO MANY FONTS`, `SIMULTANEOUS PAIR`, `MOULD`, `ONE ANIMATION`, `STATIC BROLL`, `NO SNAP ZOOM`, `TOO WIDE`, `TRUNCATED SFX`) trước khi sang Bước 2.

### Bước 2: Preview, dựng CapCut & render `demo.mp4`
1. Xuất ảnh kiểm tra bố cục & Safe-Zone:
   ```powershell
   PYTHONUTF8=1 python "C:/Users/Admin/Desktop/Project/web-order-video-main/app/skills/v11-15/scripts/preview.py" ../capcut/plan.json
   ```
2. Dựng project CapCut (`<order_dir>/capcut/project/`):
   ```powershell
   node "<đường_dẫn_capcut.mjs>" build "<order_dir>/capcut/plan.json"
   ```
3. Render video demo (`<= 1280px`, H.264):
   ```powershell
   PYTHONUTF8=1 python "<đường_dẫn_render_plan_demo.py>" "<order_dir>/capcut/plan.json" "<order_dir>/output/demo.mp4"
   ```
4. **Tự kiểm duyệt thành phẩm:** Xem và nghe trực tiếp `output/demo.mp4` để xác nhận mở đầu sạch không vấp, chữ vào đúng nhịp nói, tương phản rõ, zoom mượt, SFX vang tự nhiên và không át thoại. Nếu chưa đạt, chỉnh `work/plan.py` rồi chạy lại chuỗi `plan.py` → `capcut.mjs build` → `render_plan_demo.py`.
