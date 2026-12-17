# BLTK-01 — Quy chuẩn phong cách Editorial Showroom Đỏ–Trắng–Đen

Mọi tọa độ tính theo pixel trên khung dọc `1080x1920`, gốc `(0, 0)` ở góc trên–trái. Xem thêm bảng minh họa trực quan các bố cục chữ và màu sắc tại `reference_sheet.jpg`.

---

## 1. Cố định (Chữ ký phong cách BLTK-01)

### 1.1. Khung hình, nhịp cắt & cấu trúc 4 hồi
| Hạng mục | Quy chuẩn BLTK-01 | Áp dụng trong `bltk01lib.py` |
|---|---|---|
| Khung hình | `1080x1920`, `30 fps` | `finish()` |
| Bìa tĩnh đầu video | Đúng **3 frame (`0.00–0.10s`)**: logo ngang trong suốt ở top (`y≈130`) + tiêu đề 2 tầng trắng & hộp đỏ | `cover()` — tự đẩy shot đầu & chữ Hook sang `0.10s` |
| Thời lượng tổng | `19–24s` (ngắn gọn, cô đặc) | Cắt sát hơi thở `0.10–0.25s` giữa các câu |
| Nhịp cắt thân bài | **0.85–1.25s/shot**; Hook có thể montage nhanh `0.43s/shot` × 4–5 shot | `broll()` cảnh báo `LONG SHOT` nếu `> 2.6s`; `montage()` cho Hook dồn nhịp |
| Chuyển động hình | Giữ chuyển động máy quay/gimbal tự nhiên cho cảnh lia; **chủ động dùng `push="in"/"out"` nhẹ (`1.05–1.06`) cho cảnh máy tĩnh**; cho phép `zoom`/`ox`/`oy` để crop chi tiết đẹp hoặc bỏ rìa thừa/tem nhãn; khi có A-roll MC thì đan xen `face()` 2–3 nhịp và có thể punch-in nhẹ `zoom=1.08–1.12` (không snap zoom giật, không lớp tách nền) | `broll(push=..., zoom=..., ox=..., oy=...)`, `face(zoom=...)` |
| Chuyển cảnh | **~90% cắt thẳng (Hard Cut)**; chỉ **3–4 lần/video** dùng **Light Leak cam–vàng–trắng** (`0.40–0.55s`) ở mốc chuyển hồi (`Hook→Body`, 1–2 lần đổi mục lớn, **bắt buộc ở `CTA→Outro`**) | `transition="light-leak"` (CapCut tự ánh xạ sang `Blissful Flare`) |
| Outro | **3.5–4.1s cuối**: 2–3 shot mặt tiền / biển hiệu / toàn cảnh showroom thật (`1.25–1.8s/shot`), **KHÔNG có chữ đè lên**, chủ động chọn `src` né xe máy chạy ngang & biển số xe | `outro_shots(..., transition="light-leak", push="in")` |

### 1.2. Hệ chữ (1 font chính, 3 màu, hộp đỏ góc vuông)
| Thành phần | Quy chuẩn | Hàm |
|---|---|---|
| Font chính | **`UTM-Bebas.ttf`**, đứng thẳng (**KHÔNG nghiêng**), 100% VIẾT HOA | Mặc định `font="B"` (tự đổi `²→2`, `³→3`, `₫→Đ` tránh ký tự lỗi bảng mã UTM) |
| Bảng màu | Chỉ đúng **3 màu** của order: `WHITE` (mặc định `#FFFFFF`), `BLACK` (mặc định `#000000`), `RED` (mặc định `#FF3000`). Người order đổi được trên form; trong plan chỉ dùng hằng số, không ghi mã hex | Kiểm tra tự động `OFF-PALETTE COLOR` |
| Hộp đỏ chữ ký | Nền `#FF3000` đặc (`alpha=1.0`), **góc vuông sắc (`radius=0.0`)**, chữ trắng UTM-Bebas, cao ~80–120px | `bar()`, `red_bar()`, tầng dưới của `stack()` / vế phải của `inline()` |
| Chữ trên nền gạch trắng / sáng | **Đen tuyền `#000000`**, KHÔNG viền, KHÔNG bóng (kiểu in tạp chí thẳng lên mặt gạch) | `clean(..., tone="dark")` hoặc `tone="auto"` khi `luma >= 165` |
| Chữ trên nền tối / showroom rối | **Trắng `#FFFFFF`**, viền đen mảnh (`0.025`) + bóng mềm (`0.55`) | `clean(..., tone="light")` hoặc `tone="auto"` khi nền tối |
| Phụ đề thân bài | **Không dùng phụ đề chạy**. Chỉ hãn hữu 1–2 câu dẫn giải dài không có từ khóa mới dùng hộp đen mờ `55%` chữ thường ở `y≈1260` | `note_sub()` (cảnh báo nếu > 3 câu) |

### 1.3. Vị trí & Nhịp chữ
- **Safe-Zone chữ bắt buộc:** Toàn bộ hộp chữ — kể cả **chữ trên bìa 3 frame (`cover`)** — phải nằm gọn trong **`y = 285..1620px`** (mép trên khớp khung feed 4:5 `1080x1350`, mép dưới giữ an toàn `1620px`; riêng logo `BANLETAIKHO.vn` vẫn đặt trên cùng ở `y≈130px`).
- **Vùng đặt chữ chính:** 1/4 – 1/3 trên khung hình (**`y = 350–680px`**, tương đương `18–35%` chiều cao), chừa trọn giữa–dưới khung khoe gạch, không gian và thao tác tay.
- **Vùng lệch trái trên mảng sáng:** Khi MC đứng bên phải khung hình (ví dụ đo hoặc chỉ vào tấm gạch sáng), đặt cột chữ ở `x ≈ 220–280px` ngay trên mảng gạch trắng bên trái.
- **Giữ chữ theo Ý (Idea-based):** Mỗi cụm chữ chỉ **2–6 từ**, giữ nguyên **2–4 giây xuyên qua 2–4 shot liên tiếp** cho tới khi đổi ý.
- **Animation chữ:** Tiết chế, mượt, không phóng giật:
  - `fade` (`Fade In`, ~0.3s): mặc định cho hầu hết tiêu đề thân bài & hộp đỏ.
  - `typewriter` (`Máy chữ` → CapCut `Showing Right`): cho chữ cột dọc trên nền gạch trắng (`GẠCH / KHỔ / LỚN`, `1 VIÊN KHOẢNG`).
  - `pop` / `letter-drop` hoặc `None` (cắt thẳng): cho số liệu/thông số bật đúng nhịp cắt (`46 KG`, `120X180 CM`).
  - Ra chữ: cắt thẳng dứt khoát đúng điểm đổi ý.

### 1.4. Âm thanh (BGM & SFX sạch)
- **Độ lớn tổng:** Chuẩn thương mại `-14.1 ± 0.1 LUFS` (tự động chuẩn hoá qua `audio_master.py`).
- **Nhạc nền (BGM) — theo editor:** **"Product reveal"** (thư viện nhạc CapCut), `music()` mặc định: vol `0.40`, vào từ giây `21.6` của bài, fade vào `0.3s` / ra `0.3s`. Thư viện tự tìm file trong kho chung (`music/bltk/product_reveal.mp3`) hoặc cache nhạc CapCut trên máy; không thấy thì dùng `"corporate"` (0.28) và in cảnh báo `BGM:`. Có thể đổi sang `"corporate"`, `"fashion"`, `"happy"`, `"sunshine"` khi order yêu cầu.
- **SFX tối giản (mật độ ~1 tiếng mỗi 2.5–3.5s, tức 6–9 tiếng/video 20s):**

| Mục đích | Khóa `bltk01lib.S` | Ghi chú |
|---|---|---|
| Mở Hook / con số đinh / chốt giá | `DING`, `CASH` | Sáng, rõ, dùng tiết chế 1–2 lần/video |
| Bật cụm tiêu đề / hộp đỏ thân bài | `TAP`, `TING` | Nhẹ, gọn, đặt đúng lúc chữ xuất hiện |
| Gõ chữ từng ký tự / thông số kỹ thuật | `CLICK` | Khớp `typewriter` hoặc `poster_stat` |
| Điểm sáng showroom / tính năng nổi bật | `KIRARIN`, `TWINKLE` | Nhẹ, trong, không gắt |
| Dẫn chuyển cảnh `light-leak` | `SWIPE` (tự thêm trước `0.22s`) | Gió lướt mềm, không cháy nổ mạnh |
| Mở video / vào thân bài sau hook | `FIRE_WHOOSH` | Editor hay đặt ở `0s` hoặc ngay sau hook (~+0.5s). 1 lần/video |
| Nhấn tên model / nhát cắt cuối hook | `BOXING_BELL` | Editor dùng ở nhát cắt đầu hoặc lúc hiện tên model. 1 lần/video |

- **Không dùng:** `bonk`, `cartoon`, `glitch`, `paper`, `wow`, và không rải tiếng `click` chụp ảnh vào từng nhát cắt shot. (`FIRE_WHOOSH` và `BOXING_BELL` được dùng theo thói quen của editor, mỗi tiếng ~1 lần/video.)

---

## 2. Linh hoạt (Chọn bố cục theo nội dung)

### 2.1. Chọn mẫu Hook (`0.10–3.0s`)
1. **Hook Câu hỏi + Đáp án hộp đỏ:** `stack("WC ỐP GẠCH KHỔ NÀO?", "CHO RỘNG VÀ SẠCH", 0.10, 2.0, sfx="DING")` — có thể dùng `stagger=0.8` nếu vế đỏ bật trễ theo nhịp câu hỏi.
2. **Hook Top N / Danh sách + Montage nhanh:** `montage([4–5 shot 0.43s], 0.10, 2.3)` + `hook_number("3", "LƯU Ý KHI", "MUA GẠCH KHỔ LỚN", end=2.8)`.
3. **Hook Poster Gạch trắng → Thông số → Giá sốc:** `poster_words(["GẠCH", "KHỔ", "LỚN"], 0.10, 1.5, x=240, y=680, tone="dark", anim="typewriter")` → cắt sang `poster_spec("120X180", "CM", 1.5, 2.6, tone="dark")` → `bar("250.000Đ/M2", 2.6, 5.6, sfx="DING")`.

### 2.2. Luân phiên bố cục chữ thân bài để không đơn điệu
Trong một video 3–5 ý, nên xen kẽ linh hoạt:
- Ý có 2 vế (chủ đề + giải thích/giá): **`stack()`** (`GIÁ TẠI KHO` / `[250.000Đ/M2]`, `SHOWROOM 1.000M2` / `[GẠCH NHẬP KHẨU ẤN ĐỘ]`).
- Ý ngắn gọn cần tiết kiệm chiều cao: **`inline()`** (`ĐA DẠNG` `[KHỔ GẠCH]`, `KHU ỐP MẪU` `[THỰC TẾ]`, `LÁT NỀN` `[PHÒNG KHÁCH]`).
- Thông số / điểm kiểm tra nhanh 2–5 từ: **`bar()`** (`[KHỔ 60X120CM]`, `[MEN CÓ RỖ?]`, `[MUA CÙNG LÔ, CÙNG MÃ]`).
- Cảnh cận gạch trắng thao tác tay: **`clean(..., tone="dark")`** (`ĐẶT THƯỚC DỌC MẶT GẠCH`, `SOI ĐÈN PIN NGHIÊNG`).
- Số liệu đinh ấn tượng trên mảng gạch trắng cạnh MC: **`poster_stat()`** (`"1 VIÊN KHOẢNG"`, `"46"`, `"KG"`).

### 2.3. Mini-CTA & Outro
- **Mini-CTA (2–3s trước Outro):** 1 cụm `stack()` ngắn (`KIỂM TẬN TAY` / `[TẠI SHOWROOM]`, `COMMENT DIỆN TÍCH PHÒNG TẮM` / `[TƯ VẤN SỐ LƯỢNG, KEO DÁN]`).
- **Outro (`3.5–4.1s` cuối):** `outro_shots([...], a=..., transition="light-leak")` với 2–3 cảnh mặt tiền/biển hiệu/toàn cảnh showroom. Nếu order không có cảnh mặt tiền showroom, dùng 2–3 cảnh toàn cảnh showroom đẹp nhất và vẫn giữ sạch không chữ (hoặc chỉ 1 dòng địa chỉ tối giản nếu khách hàng yêu cầu rõ).
