# bltk-style2 — Quy chuẩn đo từ 5 project CapCut của tác giả

Nguồn học: `eco-x-copy(2)` (11.9s), `LƯU Ý LẮP BỒN CẦU(5)` (32.5s), `3 bồn cầu as` (31.0s), `3 điều` (48.0s), `VF-1862` (33.5s). Toàn bộ số liệu dưới đây đọc thẳng từ `draft_content.json` (kể cả compound clip lồng bên trong). Tọa độ quy ra px trên khung `1080x1920`, gốc trên-trái. Mọi hàm nhắc tới nằm trong `scripts/bltk2lib.py`.

Phần **Cố định** là "chữ ký" của tác giả, không đổi. Phần **Linh hoạt** chọn theo nội dung video.

---

## 1. Cố định

### 1.1 Khung, nhịp, grade
| Hạng mục | Giá trị đo được | Cách làm trong lib |
|---|---|---|
| Khung | 1080x1920, 30 fps | `finish()` |
| Độ dài shot | 0.6–3.9s, trung vị ~1.6s. Đoạn dồn cuối bài 0.6–0.9s/shot | `broll()` mỗi shot 1.0–2.5s; `LONG SHOT` nếu > 3.6s |
| Lớp hình | 1 lớp hình chính chạy liền: B-roll chiếm gần hết thân bài; người dẫn chỉ hiện ở hook và/hoặc câu chốt | `face()` + `broll()` trên track "Hình chính"; giọng nằm ở track A-roll bên dưới |
| Grade (adjustment layer) | brightness +0.194, saturation +0.163, sharpen +0.154, shadow +0.076, black −0.04, clear +0.245, temperature −0.092 | `grade: true` (lấy từ `assets/tpl.json`) |
| Beauty người dẫn | Even 0.62, Clear blemishes 0.29, Smooth 0.20, Whitening 0.11, Size 0.03, Bright Eye 0.03 | `face(beauty=True)` |

### 1.2 Hệ chữ (3 font, 3 màu)
| Vai trò | Font | Màu & hiệu ứng | Hàm |
|---|---|---|---|
| Tiêu đề trắng | Montserrat Bold **nghiêng** (italic 10°) | `#FFFFFF`, bóng đổ đen cứng (alpha 0.9) | `white()` |
| Tiêu đề đỏ | Montserrat Bold nghiêng | `#FF3000`, viền trắng mảnh 0.04, không bóng | `red()` |
| **Pill đỏ** (chữ ký) | Montserrat Bold nghiêng | chữ trắng trên hộp `#FF3000` đặc, bo góc 0.2 | `pill()` |
| Chữ khổng lồ hook | SVN-Justice League | đỏ `#FF3000` viền trắng 0.03, hoặc trắng có bóng (con số "3") | `giant()` |
| Phụ đề | SVN-Nexa Rush Sans Black, 44px, **không** nghiêng | trắng, cụm từ khoá `#FFF089` (vàng nhạt); hộp đen alpha 0.5 bo 0.2 | `sub()` |

- Chỉ dùng 3 màu chữ: `#FFFFFF`, `#FF3000`, `#FFF089` (`OFF-PALETTE` nếu lệch). Không sticker, không emoji.
- Chữ tiêu đề luôn VIẾT HOA. Phụ đề viết thường như lời nói (font Nexa Rush tự hiện dạng in hoa nhỏ).
- Cỡ chữ đo được: tiêu đề trắng 90–122px, pill 80–100px (hook có pill 130–190px), chữ khổng lồ 340–400px, header 50–68px.

### 1.3 Nhận diện thương hiệu BANLETAIKHO
- **Header thân bài** (`brand_header`): logo vuông đỏ (`el/logo_square.png`, rộng 108px, tâm `135,355`) + dòng trắng = ngành hàng/thương hiệu ("THIẾT BỊ VỆ SINH INAX", "BỒN CẦU VF - 1862") + dòng đỏ viền trắng = "BÁN LẺ TẠI KHO HẢI PHÒNG". Vào bằng `Showing Right` (~2s), giữ từ hết hook tới lúc vào outro. Dùng ở các video dạng giải thích/tư vấn có phụ đề (LƯU Ý, 3 điều, 3 bồn cầu, eco). Video showroom dạng từ khoá (VF-1862) không có header.
- **Badge logo** (`badge`, `el/logo_badge.png`): nằm ở đáy khung (y≈1740) trong lúc hook.
- **Outro** (`outro`, `el/outro_logo.mp4`): logo động 2.93s, phủ lên mấy chữ cuối của lời nói, có tiếng `CLICK` (chụp ảnh) trước 0.13s. 4/5 project kết thúc như vậy.

### 1.4 Animation chữ (đúng bộ tác giả dùng, `assets/tpl.json`)
| Animation | Tỉ lệ | Dùng cho |
|---|---|---|
| `Mini Zoom` (0.5–0.8s) | 58% | gần như mọi tiêu đề, pill, từ khoá |
| `Showing Right` (~2s) | 16% | header thương hiệu |
| `Fade In` | 16% | phụ đề đầu đoạn, logo |
| `Glitch` | 5% | hook dạng con số ("3 điều") |
| `Showing Up` | 1 lần | pill vào muộn trong hook |
| `Enlarge Letters` (loop) | 1 lần | dòng câu hỏi ở hook ("BẠN ĐANG TÌM KIẾM") |

Phụ đề phần lớn **không** có animation, chỉ đổi chữ đúng lúc đổi shot. Tiêu đề trong một cặp (dòng trắng + pill) vào **cùng lúc**, không stagger.

### 1.5 Transition (đúng bộ tác giả dùng)
| Transition | Số lần | Thời lượng | SFX dẫn (tự thêm) |
|---|---|---|---|
| `Glare II` | 13 | 0.47s | `KASHA` trước 0.23s |
| `Comparison II` | 3 | 0.6–0.8s | `KIRATSU` đúng lúc cắt |
| `Corner Tear` | 2 | 0.73–1.2s | `PAPER` trước 0.3s |
| `Color Glitch` | 2 | 0.47s | `GLITCH` |
| `Right Flip` | 2 | 0.67–0.73s | `SWIPE` |
| `Snapshot`, `Blissful Flare`, `Blown Smoke`, `Delay Zoom` | 1 mỗi loại | 0.4–0.87s | `KASHA` / `KIRARIN` / `SWIPE` |

Khoảng 25–35% số điểm cắt có transition; còn lại là cắt thẳng, thường có `CLICK` trước 0.13s (`cut_click`).

---

## 2. Linh hoạt

### 2.1 Cấu trúc 3 phần
1. **Hook (2.7–3.9s)**: chọn 1 trong 4 mẫu, chữ bật ngay từ giây 0, mở bằng `BOXING_BELL` + một tiếng whoosh/glitch:
   - `hook_alert("LƯU Ý", "KHI LẮP ĐẶT", "BỒN CẦU 1 KHỐI", end)`: cảnh báo/mẹo. Chữ khổng lồ đỏ + "!" + dòng trắng + pill. Có lớp tối phía trên và badge. Thoát hook bằng `Corner Tear`.
   - `hook_question("BẠN ĐANG TÌM KIẾM", "THIẾT BỊ VỆ SINH?", end)`: câu hỏi/nhu cầu. Dòng trắng "thở" bằng `Enlarge Letters` + pill.
   - `hook_number("3", "KHÔNG AI NÓI?", "ĐIỀU MẤT TIỀN", "CHO BẠN KHI MUA", "THIẾT BỊ VỆ SINH", end)`: danh sách/top N. Vào bằng `Glitch`, pill vào sau (`Showing Up`). Thoát bằng `Blown Smoke`.
   - `hook_lower("LỰA CHỌN ĐÚNG", "BỒN CẦU", end)`: khi người dẫn chiếm nửa trên khung, chữ nằm ở 1/3 dưới với pill rất to.
2. **Thân bài**: hình phủ B-roll đúng lời nói, mỗi shot 1–2.5s. Chọn 1 trong 2 cách đi chữ (có thể kết hợp):
   - **Dạng tư vấn** (LƯU Ý / 3 điều / 3 bồn cầu): `brand_header()` + mỗi shot một `sub()` (1–2 dòng, 1–2 cụm vàng). Khi sang ý mới dùng `section("LƯU Ý 1", "NƠI BÁN UY TÍN", ...)` kèm `SLIDE`.
   - **Dạng showroom/khuyến mãi** (VF-1862, eco): không header, không phụ đề. Mỗi shot một `key("CAM KẾT TẤT CẢ", "SẢN PHẨM CHÍNH HÃNG", a, b)` ở 1/3 trên (y 413/520), dòng trắng và pill vào cùng lúc bằng `Mini Zoom`.
3. **Kết**: câu chốt/địa chỉ, có thể quay về người dẫn (`face(push="out")`) hoặc dùng `key()` cho địa chỉ/khuyến mãi, rồi `outro()`.

### 2.2 Keyframe hình
- B-roll: khoảng một nửa số shot có chuyển động, chủ yếu **zoom-out chậm 1.06–1.16 → 1.0** trên cả shot. Thỉnh thoảng zoom-in 1.0 → 1.05–1.11. Số còn lại để nguyên rung tay tự nhiên. `push="auto"` đã theo đúng tỉ lệ này.
- Đoạn dồn nhịp gần cuối (5–7 shot 0.6–0.9s, ví dụ liệt kê sản phẩm): `broll(..., zoom_lens=True)` tạo cú giật zoom thay cho hiệu ứng "Zoom Lens" của tác giả.
- Người dẫn: zoom nhẹ 1.11 → 1.0 (`face(push="out")`). Có thể tăng/giảm tốc 0.64x–1.72x cho cảnh lướt (`speed=`).

### 2.3 Đặt chữ
- Trên B-roll: tiêu đề và `key` ở 1/3 trên (y 400–620); phụ đề ở **y≈1200** (tác giả đặt 1160–1250, không đặt sát đáy). Khi người dẫn hiện, `sub()` tự hạ xuống y≈1490.
- Trên người dẫn: chữ không đè mặt. Dùng `best_y(t)` hoặc mẫu `hook_lower`. Nếu phía trên đầu là trần đèn sáng, thêm `shade()` (các hook đã tự có).
- Giữ trong `y 210–1650`, tránh cột icon phải (`x>945, y>880`). Header, logo và badge là ngoại lệ có chủ đích.

### 2.4 SFX & nhạc (file gốc của tác giả trong `assets/sfx`)
| Mục đích | Khoá `S` |
|---|---|
| Mở hook | `BOXING_BELL` (để vang hết ~4.8s), `FIRE_WHOOSH`, `RISER`, `GLITCH`, `DING` |
| Cắt cảnh / transition | `CLICK` (dùng nhiều nhất, trước điểm cắt 0.13s), `KASHA`, `SWIPE`, `PAPER`, `SLIDE` |
| Hiện từ khoá / sản phẩm đẹp | `TING`, `KIRATSU` (liệt kê 3 món liên tiếp), `KIRARIN`/`KIRARIN5`, `GLITTER`, `TWINKLE`, `TAP` |
| Mẹo / ý tưởng | `BULB` |
| Khẳng định đúng | `CORRECT`, `JINGLE`, `CORRECT2` |
| Sai lầm / mất tiền | `BONK`, `CARTOON`, `CARTOON2`, `CARTOON3`, `QUESTION` |
| Giá / khuyến mãi | `CASH`, `WOW` |

- Mật độ khoảng 1 SFX mỗi 2–3s. SFX đặt sớm hơn điểm cắt 0.13–0.33s. Để đuôi SFX vang tự nhiên. Âm lượng mặc định đã theo mức tác giả (`SFX_VOL`).
- Nhạc nền funk vui: `music("fashion")` mặc định (Fashion Fun Funk), hoặc `"corporate"`, `"happy"`, `"sunshine"`. Âm lượng 0.30 (tác giả dùng 0.31–0.45), giọng 1.0.

### 2.5 Những gì không dựng lại 1:1 (ghi trong báo cáo nếu dùng)
- Hiệu ứng video `Zoom Lens`, `Blur` + mask Split, `Glow 2`: thay bằng keyframe scale (`zoom_lens=True`) và lớp tối `shade()`.
- Vệt sáng quét qua pill (bản sao pill trắng + mask Filmstrip): bỏ.
- Khung 3 ảnh sản phẩm xoay 90° ở hook "3 bồn cầu": bỏ, dùng `hook_lower` hoặc `hook_number`.
