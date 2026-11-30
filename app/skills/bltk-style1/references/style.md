# V11.15 (bản sạch đỏ–trắng) — Quy chuẩn Style, Choreography Chữ, SFX & Keyframe

> **Phạm vi:** Đây là phiên bản "sạch" phát triển từ project V11.15. Skill **giữ** của bản gốc: nhịp cắt, bố cục, color grade, beauty và bối cảnh showroom. Font, màu, kiểu chữ, animation, transition, keyframe và SFX được lấy từ `bltk-style2` (phong cách BANLETAIKHO). Skill **cố ý bỏ** những thứ đặc trưng của bản gốc: chữ script vàng gold có glow, hiệu ứng chữ nghệ thuật, hơn 10 font và lớp phủ overlay. `references/draft_analysis.json` chỉ để tham khảo nhịp và grade; không lấy font, màu hay hiệu ứng chữ từ đó.

> **Kiến trúc thực thi:** `work/plan.py` (dùng `scripts/v11lib.py`) → xuất `capcut/plan.json` (tọa độ `px` trên canvas `1080x1920`, gốc `(0, 0)` trên-trái) → `capcut.mjs build` + `render_plan_demo.py`.
> Trường `"template"` trỏ tới `assets/tpl.json` của skill (do `v11lib.finish()` tự điền).

---

## 1. Nhận diện & Thông số Kỹ thuật (Fixed)

| Hạng mục | Quy chuẩn `V11.15` | Cách áp dụng |
|---|---|---|
| **Khung hình & Tỷ lệ** | `1080 x 1920` (9:16 dọc), `30 fps` | Canvas cố định `[1080, 1920]` |
| **Nhịp cắt hình ảnh** | Nhanh, dứt khoát (`~1.1–1.8s/shot`) | Cắt sạch khoảng lặng bằng `onset.py`; câu dài `> 2.0s` tách nhịp bằng B-roll đè lên trên |
| **Color Grade (`tpl.json`)** | `brightness: -0.068`, `temperature: -0.159`, `saturation: +0.203`, `sharpen: +0.102` | `grade: true` (dịu sáng nhẹ, khử ám vàng showroom, tăng nét vân vật liệu) |
| **Beauty Filter (`tpl.json`)** | `15` bộ lọc khuôn mặt | `beauty: true` tự bật trên các đoạn A-roll có người dẫn |
| **Bảng màu chữ** (dùng chung với bltk-style2) | **Trắng** `#FFFFFF` (bóng đổ đen cứng, alpha 0.9, không viền), **Đỏ** `#FF3000` (viền trắng mảnh 0.04, 0.03 với Justice League, không bóng), **Vàng nhạt** `#FFF089` (chỉ để tô cụm từ khoá trong phụ đề) | Không màu nào khác (đỏ gạch `#B83A1B` cũ tự đổi thành `#FF3000`). **1 kiểu hộp tiêu đề là Pill đỏ `#FF3000`** (`radius: 0.2`) chữ trắng Montserrat nghiêng. Phụ đề: hộp đen `alpha 0.5`, `radius 0.2`. `title()` tự đặt viền/bóng theo màu. |
| **Logo thương hiệu** | `assets/el/18e1335628e7e75dcaf1f3b52b62c093.png` (`x=110, y=240, width=92`) | Chỉ gọi `logo()` khi order yêu cầu hoặc đúng thương hiệu tương ứng; bỏ qua (hoặc dùng logo riêng của khách) nếu không phù hợp |
| **Stickers / Emoji** | **`0` sticker, `0` emoji** | Giữ giao diện showroom sạch sẽ; điểm nhấn nằm ở typography, màu sắc và chuyển động |
| **Lớp phủ tối** | **Không Scrim** | Không chèn ảnh đen bán trong suốt phủ ngang khung hình |

### Hệ Font chuẩn (`v11lib.FONTS` — dùng chung với bltk-style2)
Toàn bộ video chỉ dùng 3 font (có sẵn trong `assets/fonts/`). Montserrat và Justice League luôn **nghiêng 10°** (`italic`), Nexa Rush đứng:

| Key | Tên font | Vai trò trong `V11.15` |
|---|---|---|
| `"M"` (`"P"`, `"BB"` là tên cũ, cùng trỏ về đây) | `Montserrat Bold` nghiêng | Dòng dẫn trắng, từ khoá chốt đỏ, chữ nối ở Hook, chữ trong **Pill đỏ** & **Nhãn 2 tầng CTA**. Rộng hơn UTM Bebas nên `pair`/`label_2tier`/`compare_hook` tự thu cỡ (`fit`). |
| `"JL"` | `SVN-Justice League` nghiêng | Vế so sánh lớn ở Hook (`compare_hook`): vế trái đỏ viền trắng, vế phải trắng có bóng. |
| `"NX"` | `SVN-Nexa Rush Sans Black` | Phụ đề (`sub`), 44px, trắng + cụm `hi` vàng `#FFF089`. |

> **Công thức phối 2 dòng sạch:** `1 Dẫn (Montserrat nghiêng trắng, bóng cứng)` + `1 Chốt (Montserrat nghiêng đỏ #FF3000, viền trắng)`.

---

## 2. Quy chuẩn Linh hoạt & Thông minh (Free)

### 2.1. Quy tắc Đi Text, Bố cục & Animation
1. **Phân tầng Phụ đề + Keyword:**
   - Bật `sub(a, b, text)` (`44 px`, `y=1560`, `<= 10` từ) cho các câu nói để người xem tắt tiếng vẫn hiểu trọn nội dung; bỏ `sub` ở đoạn cuối nếu `label_2tier` đang hiện ở vùng dưới.
   - Một dòng phụ đề tối đa khoảng `770px` để không lọt vào cột icon phải (`x > 945`). Câu dài hơn được `sub()` tự chia 2 dòng cân nhau. Nếu vẫn quá rộng, tách thành 2 `sub` nối tiếp nhau.
   - Chữ Kinetic phía trên chỉ giữ **2–4 từ đắt nhất** (`<= 14` ký tự/dòng), to rõ, không nhồi cả câu dài.
2. **Nhịp vào chữ theo bltk-style2:**
   - Dòng dẫn trắng và dòng chốt đỏ của một `pair()` vào **cùng lúc** (`stagger=0`), giống tác giả BANLETAIKHO. Cụm chữ bật đúng lúc đổi shot hoặc lúc người nói đọc tới ý đó.
   - Muốn nhấn từng vế (ví dụ Hook so sánh) thì đặt từng `title()` / vế tại đúng thời điểm đọc tới từ khóa.
3. **Đồng nhất ngôn ngữ chữ theo cấu trúc 3 phần:**
   - **Hook so sánh (`compare_hook`):** Mặc định **xếp dọc 3 tầng theo trục giữa `x=540`**, tự dò vùng tối sạch phía trên đầu người dẫn (`best_y(..., 'above_head')`). Chỉ dùng `mode="columns"` khi 2 vế ngắn đều nhau (`<= 2` từ) với Pill đỏ `#FF3000` cân xứng.
   - **Câu trả lời & Thân bài (`pair`):** Đồng nhất **Kinetic 2 dòng chữ trần**: dòng dẫn trắng và dòng chốt đỏ `#FF3000` viền trắng vào cùng lúc bằng `Mini Zoom`. Khoảng cách 2 dòng luôn lấy theo `stack_gap(cỡ_trên, cỡ_dưới)` (tính theo chiều cao dòng thật của font) để dấu tiếng Việt không chạm dòng trên. Đặt `y` thủ công thấp hơn mức này sẽ bị cảnh báo `TIGHT STACK`. Không dùng `pill()` đỏ đơn lẻ cho câu trả lời và không ghép Pill đỏ đè chung cụm với chữ hero `#FF3000`.
   - **Danh sách liệt kê (`pill(...)`, khi đọc 2–4 món rời liên tiếp):** Dùng đồng nhất **1 kiểu pill đỏ `#FF3000` (`radius: 0.2`) + chữ trắng Montserrat nghiêng** xếp so le trái–phải, bật đúng lúc đọc từng món (`Mini Zoom` + SFX `KIRATSU` mỗi món), tắt cùng nhau ở cuối câu.
   - **CTA cuối video (`label_2tier`):** Nếu có cảnh B-roll mặt bằng, bảng hiệu hoặc toàn cảnh showroom, ưu tiên trám B-roll phủ đoạn đọc địa chỉ/CTA (vào qua transition `Glare II` / `Right Flip`); chỉ giữ hình A-roll người dẫn khi không có cảnh mặt bằng phù hợp. Đặt **duy nhất 1 cụm nhãn 2 tầng** ở vùng dưới (`y=1470 / 1575`: dòng trên trắng không nền, dòng dưới pill đỏ `#FF3000`, cả 2 vào cùng lúc bằng `Mini Zoom` + `TING`).
4. **5 Luật Đặt Chữ Chuyên Nghiệp:**
   - **Tách vùng rõ ràng:** Trên **A-roll**, đặt chữ Kinetic ở vùng trống không dính chủ thể theo `scan_zones.py` / `best_y(t)` (ưu tiên `Upper 460–680` phía trên đầu người nói, tự né nếu chủ thể đứng cao và tránh mép trần `y < 250`). Trên **B-roll**, giữ chữ Kinetic ở vùng **`Upper (460–680)`** (`y_top=490, y_bot=585`), không dời xuống `Center` để nhường phần giữa khung hình cho sản phẩm. Vùng `Bottom (1360–1580)` dành riêng cho phụ đề và `label_2tier` CTA.
   - **Safe-Zone TikTok/Reels & Khoảng thở Logo:** Giữ overlay trong `y ∈ [210, 1650]`, tránh cột icon phải (`x > 945, y > 880`), cách logo ít nhất `24–40 px`.
   - **Xếp dọc thay vì ép ngang lệch weight:** Không đặt chữ 1 dòng ngắn ngang hàng với cụm 2 dòng dài; phép so sánh A vs B mặc định xếp dọc 3 tầng `x=540`.
   - **Tương phản theo nền:** Nền tối dùng chữ trần; nền sáng/chói dời sang vùng tối hơn (`best_y`), hoặc dùng `pill()` đỏ `#FF3000` khi ở dạng liệt kê/CTA.
   - **Chữ đỏ trên nền đỏ, gạch hoặc gỗ:** Gạch cotto, gạch thẻ đỏ và gỗ trầm làm chữ `#FF3000` chìm (cảnh báo `LOW_CONTRAST RED`). Khi gặp, dời `y` sang vùng nền khác hoặc đổi dòng đó sang chữ trắng.
5. **Animation (bộ của bltk-style2, có trong `assets/tpl.json`):**
   - `Mini Zoom` (0.5–0.8s) cho gần như mọi tiêu đề, pill, cặp chữ và nhãn CTA — tác giả dùng ~58% số lần, đây là chủ ý chứ không phải lặp.
   - `Showing Right` (~2s) cho dòng chữ kiểu header/địa điểm chạy vào; `Showing Up` cho pill vào muộn; `Fade In` cho phụ đề mở đoạn hoặc logo; `Glitch` cho hook giật mạnh; `Enlarge Letters` (loop) cho dòng câu hỏi cần "thở".
   - Không dùng pop keyframe (nảy scale) trên chữ. Tên animation cũ (`Mờ hiện ra`, `Thu phóng nhỏ`, `Rung`...) tự đổi sang tên mới; tên lạ báo `OFF-STYLE ANIM`.

### 2.2. Quy tắc Keyframe (bltk-style2)
1. **A-roll có người dẫn:** zoom chậm một mạch cả đoạn bằng `push_zoom(dur, "out")` (`1.11 -> 1.0`) hoặc `"in"` (`1.0 -> 1.11`). Đoạn A-roll lộ ra `>= 2.0s` mà không có keyframe sẽ báo `NO ZOOM`. `snap_zoom()` cũ vẫn chạy được nhưng không còn là mặc định.
2. **B-roll:** `broll(..., push="auto")` theo đúng tỉ lệ của tác giả: khoảng một nửa số shot có chuyển động, chủ yếu zoom-out chậm `1.10 -> 1.0`, thỉnh thoảng zoom-in, số còn lại để rung tay tự nhiên. Ép kiểu bằng `push="out"|"in"|None` và `amount=1.06–1.16`.
3. **Đoạn dồn nhịp:** shot `0.6–0.9s` khi liệt kê nhanh dùng `broll(..., zoom_lens=True)` (giật zoom `1.0 -> 1.08 -> 1.03 -> 1.05`).
4. Mỗi shot B-roll `1.0–2.5s`; dài hơn `3.6s` báo `LONG SHOT`.

### 2.3. Transition (bltk-style2)
- Bộ transition: `Glare II` (chủ đạo, 0.47s), `Comparison II` (so sánh), `Corner Tear` / `Blown Smoke` (thoát Hook), `Color Glitch`, `Right Flip`, `Snapshot`, `Blissful Flare`, `Delay Zoom`. Tên cũ tự đổi: `Chói lòa 2` → `Glare II`, `Sóng cuộn` → `Right Flip`, `Sóng bên trái` → `Corner Tear`, `Hút vào`/`Kéo vào` → `Delay Zoom`.
- Transition chạy ở **cuối** đoạn mang nó (CapCut lưu transition ở clip bên trái): đặt trong `opts` của đoạn A-roll trước điểm cắt, hoặc `broll(..., transition=...)` của shot đứng **trước** điểm cắt trên track B-roll. Đặt ở shot cuối của một dãy B-roll sẽ báo `TRANSITION GOES NOWHERE`.
- Khoảng 25–35% số điểm cắt có transition. Mỗi transition tự thêm SFX dẫn trước điểm cắt (`Glare II` → `KASHA` −0.23s, `Corner Tear` → `PAPER`, `Color Glitch` → `GLITCH`, `Right Flip`/`Blown Smoke`/`Delay Zoom` → `SWIPE`, `Comparison II` → `KIRATSU`, `Snapshot` → `KASHA`, `Blissful Flare` → `KIRARIN`). Điểm cắt thẳng dùng `cut_click(t)` (tiếng chụp ảnh −0.13s).

### 2.4. SFX (file gốc của tác giả trong `assets/sfx`) & Nhạc nền
| Mục đích | Khoá `S` |
|---|---|
| Mở Hook (`compare_hook` tự đặt `BOXING_BELL` + `FIRE_WHOOSH`) | `BOXING_BELL`, `FIRE_WHOOSH`, `RISER`, `GLITCH`, `DING` |
| Cắt cảnh / transition | `CLICK`, `KASHA`, `SWIPE`, `PAPER`, `SLIDE` |
| Hiện từ khoá / sản phẩm | `TING`, `KIRATSU` (mỗi pill trong danh sách), `KIRARIN`/`KIRARIN5`, `GLITTER`, `TWINKLE`, `TAP` |
| Mẹo / ý tưởng | `BULB` |
| Khẳng định đúng | `CORRECT`, `JINGLE`, `CORRECT2` |
| Sai lầm / cảnh báo | `BONK`, `CARTOON`, `CARTOON2`, `CARTOON3`, `QUESTION` |
| Giá / khuyến mãi | `CASH`, `WOW` |

- `add_sfx(t, KEY)` giữ trọn đuôi âm tự nhiên, âm lượng mặc định theo mức tác giả (`SFX_VOL`); cùng một âm được gọi 2 lần trong 0.12s chỉ đặt 1 lần. Khoá cũ (`WOOSH`, `POP1–4`, `ZOOM`, `BELL`, `RIGHT`...) tự đổi sang âm gần nhất.
- Mật độ khoảng 1 SFX mỗi 2–3s (`FEW SFX` / `TOO MANY SFX`), không để 2 âm bắt đầu cùng lúc ngoài lúc mở Hook (`SFX STACK`). SFX dẫn đặt sớm hơn điểm cắt 0.13–0.33s (`prelap_sfx`, `cut_click`).
- Cân bằng: voice A-roll `1.0`, BGM `music(name="corporate"|"fashion"|"happy"|"sunshine")` `0.16–0.20` (`fadeIn: 0.3, fadeOut: 0.8`).


## Cập nhật học từ bản sửa (2026-11-30, Order 16 - khi làm nhà tắm, nên chọn gạch trước hay thiết bị vệ sinh tr)
- Thời lượng đổi từ 22.85s thành 22.87s.


## Cập nhật học từ bản sửa (2026-11-30, Order 16 - khi làm nhà tắm, nên chọn gạch trước hay thiết bị vệ sinh tr)
- Thời lượng đổi từ 22.85s thành 22.87s.


## Cập nhật học từ bản sửa (2026-11-30, Order 16 - khi làm nhà tắm, nên chọn gạch trước hay thiết bị vệ sinh tr)
- Thời lượng đổi từ 22.85s thành 22.87s.


## Cập nhật học từ bản sửa (2026-11-30, Order 16 - khi làm nhà tắm, nên chọn gạch trước hay thiết bị vệ sinh tr)
- Thời lượng đổi từ 22.85s thành 22.87s.
