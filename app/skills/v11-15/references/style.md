# V11.15 (bản sạch đỏ–trắng) — Quy chuẩn Style, Choreography Chữ, SFX & Keyframe

> **Phạm vi:** Đây là phiên bản "sạch" phát triển từ project V11.15. Skill **giữ** của bản gốc: nhịp cắt (~1.19s/shot), color grade, beauty, bối cảnh showroom và transition `Chói lòa 2`. Skill **cố ý bỏ** những thứ đặc trưng của bản gốc: chữ script vàng gold có glow, hiệu ứng chữ nghệ thuật, hơn 10 font và lớp phủ overlay. `references/draft_analysis.json` chỉ để tham khảo nhịp và grade; không lấy font, màu hay hiệu ứng chữ từ đó.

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
| **Bảng màu chữ** | 2 nhóm màu: **Trắng** `#FFFFFF` và **Đỏ**. Nhóm đỏ gồm đỏ thương hiệu `#FF3000` (chữ hero và Pill) và đỏ gạch `#B83A1B` (biến thể tối của nhóm đỏ, chỉ dùng trên nền sáng). Viền chữ `#1A1A1A` | **Không dùng màu nào khác (không vàng/gold, không đen/xám cho chữ).** **1 kiểu hộp duy nhất là Pill đỏ `#FF3000`** (`radius: 0.15`) + font `UTM Bebas`. Chữ Kinetic dùng `stroke: 0.06–0.08` + `shadow: 0.75–0.90`; `bg` chỉ dùng cho **Phụ đề** (`alpha: 0.48`) và **Pill đỏ `#FF3000`**. |
| **Logo thương hiệu** | `assets/el/18e1335628e7e75dcaf1f3b52b62c093.png` (`x=110, y=240, width=92`) | Chỉ gọi `logo()` khi order yêu cầu hoặc đúng thương hiệu tương ứng; bỏ qua (hoặc dùng logo riêng của khách) nếu không phù hợp |
| **Stickers / Emoji** | **`0` sticker, `0` emoji** | Giữ giao diện showroom sạch sẽ; điểm nhấn nằm ở typography, màu sắc và chuyển động |
| **Lớp phủ tối** | **Không Scrim** | Không chèn ảnh đen bán trong suốt phủ ngang khung hình |

### Hệ Font chuẩn (`v11lib.FONTS` — Kỷ luật đúng 2 Font)
Toàn bộ video chỉ dùng đúng 2 font cố định theo 2 vai trò riêng biệt (không thêm font thứ 3 hay font script):

| Key | Tên font | Vai trò trong `V11.15` |
|---|---|---|
| `"P"` | `SVN-Product Sans Bold` | **Font Thông tin & Đọc nhanh:** Phụ đề (`Subtitles`), dòng dẫn/giải thích đi cùng từ khóa, chữ nối ở Hook (`hay`, `nên chọn`). |
| `"BB"` | `UTM Bebas` | **Font Khẳng định & Hero (In hoa):** Từ khóa chốt ý đỏ `#FF3000`, vế so sánh ở Hook, thông số kỹ thuật, chữ trong **Pill đỏ `#FF3000`** & **Nhãn 2 tầng CTA** cuối video. |

> **Công thức phối 2 dòng sạch:** `1 Dẫn (P trắng #FFFFFF)` + `1 Chốt (BB đỏ #FF3000 hoặc đỏ gạch #B83A1B)`.

---

## 2. Quy chuẩn Linh hoạt & Thông minh (Free)

### 2.1. Quy tắc Đi Text, Bố cục & Animation
1. **Phân tầng Phụ đề + Keyword:**
   - Bật `sub(a, b, text)` (`44 px`, `y=1560`, `<= 10` từ) cho các câu nói để người xem tắt tiếng vẫn hiểu trọn nội dung; bỏ `sub` ở đoạn cuối nếu `label_2tier` đang hiện ở vùng dưới.
   - Một dòng phụ đề tối đa khoảng `770px` để không lọt vào cột icon phải (`x > 945`). Câu dài hơn được `sub()` tự chia 2 dòng cân nhau. Nếu vẫn quá rộng, tách thành 2 `sub` nối tiếp nhau.
   - Chữ Kinetic phía trên chỉ giữ **2–4 từ đắt nhất** (`<= 14` ký tự/dòng), to rõ, không nhồi cả câu dài.
2. **Stagger theo lời thoại (Bắt buộc):**
   - Không bật 2 dòng chữ trong cùng 1 cảnh tại đúng 1 thời điểm `at` giống nhau.
   - Dùng `pair(top, bot, a, b, stagger=0.35–0.50)` hoặc đặt từng `title()` tại chính thời điểm người nói đọc tới từ khóa đó.
3. **Đồng nhất ngôn ngữ chữ theo cấu trúc 3 phần:**
   - **Hook so sánh (`compare_hook`):** Mặc định **xếp dọc 3 tầng theo trục giữa `x=540`**, tự dò vùng tối sạch phía trên đầu người dẫn (`best_y(..., 'above_head')`). Chỉ dùng `mode="columns"` khi 2 vế ngắn đều nhau (`<= 2` từ) với Pill đỏ `#FF3000` cân xứng.
   - **Câu trả lời & Thân bài (`pair`):** Đồng nhất **Kinetic 2 dòng chữ trần**: dòng dẫn `P` trắng (`Mờ hiện ra` / `Trượt lên`) vào trước, dòng chốt `BB` đỏ `#FF3000` (hoặc đỏ gạch `#B83A1B`) vào sau `0.35–0.45s` (`stroke: 0.08`, `shadow: 0.90`). Khoảng cách 2 dòng luôn lấy theo `stack_gap(cỡ_trên, cỡ_dưới)` (mặc định `490 → ~594`) để dấu tiếng Việt không chạm dòng trên. Đặt `y` thủ công thấp hơn mức này sẽ bị cảnh báo `TIGHT STACK`. Không dùng `pill()` đỏ đơn lẻ cho câu trả lời và không ghép Pill đỏ đè chung cụm với chữ hero `#FF3000`.
   - **Danh sách liệt kê (`pill(...)`, khi đọc 2–4 món rời liên tiếp):** Dùng đồng nhất **1 kiểu pill đỏ `#FF3000` (`radius: 0.15`) + chữ trắng `BB`** xếp so le trái–phải, bật đúng lúc đọc từng món (`Thu phóng nhỏ` + `pop=True` + `POP1..4`), tắt cùng nhau ở cuối câu.
   - **CTA cuối video (`label_2tier`):** Nếu có cảnh B-roll mặt bằng, bảng hiệu hoặc toàn cảnh showroom, ưu tiên trám B-roll phủ đoạn đọc địa chỉ/CTA (vào qua transition `Sóng cuộn` / `Chói lòa 2`); chỉ giữ hình A-roll người dẫn khi không có cảnh mặt bằng phù hợp. Đặt **duy nhất 1 cụm nhãn 2 tầng `BB`** ở vùng dưới (`y=1470 / 1575`: dòng trên trắng không nền, dòng dưới pill đỏ `#FF3000` + `Rung` loop).
4. **5 Luật Đặt Chữ Chuyên Nghiệp:**
   - **Tách vùng rõ ràng:** Trên **A-roll**, đặt chữ Kinetic ở vùng trống không dính chủ thể theo `scan_zones.py` / `best_y(t)` (ưu tiên `Upper 460–680` phía trên đầu người nói, tự né nếu chủ thể đứng cao và tránh mép trần `y < 250`). Trên **B-roll**, giữ chữ Kinetic ở vùng **`Upper (460–680)`** (`y_top=490, y_bot=585`), không dời xuống `Center` để nhường phần giữa khung hình cho sản phẩm. Vùng `Bottom (1360–1580)` dành riêng cho phụ đề và `label_2tier` CTA.
   - **Safe-Zone TikTok/Reels & Khoảng thở Logo:** Giữ overlay trong `y ∈ [210, 1650]`, tránh cột icon phải (`x > 945, y > 880`), cách logo ít nhất `24–40 px`.
   - **Xếp dọc thay vì ép ngang lệch weight:** Không đặt chữ 1 dòng ngắn ngang hàng với cụm 2 dòng dài; phép so sánh A vs B mặc định xếp dọc 3 tầng `x=540`.
   - **Tương phản theo nền:** Nền tối dùng chữ trần; nền sáng/chói dời sang vùng tối hơn (`best_y`), dùng chữ đỏ gạch `#B83A1B`, hoặc dùng `pill()` đỏ `#FF3000` khi ở dạng liệt kê/CTA.
   - **Chữ đỏ trên nền đỏ, gạch hoặc gỗ:** Gạch cotto, gạch thẻ đỏ và gỗ trầm làm chữ `#FF3000`/`#B83A1B` chìm (cảnh báo `LOW_CONTRAST RED`). Khi gặp, dời `y` sang vùng nền khác hoặc đổi dòng đó sang chữ trắng.
5. **Animation đa dạng & gọn (`0.4–0.55s`):**
   - Tối thiểu `4` loại animation `in` khác nhau trong 1 video; không dùng 1 loại quá `35%` tổng số title.
   - Gợi ý theo vai trò:
     - Chữ dẫn mềm / chữ nối: `Mờ hiện ra`, `Trượt lên`, `Hiện ra`
     - Từ khóa nặng / chốt ý: `Chân trời hy vọng`, `Nhấn mạnh ngôi sao`, `Trượt xuống`
     - Pill / câu hỏi bật nảy: `Tiếng nhảy lên xuống`, `Thu phóng nhỏ`, `Bật lên`
     - Số liệu / giá / địa điểm: `Hiện sang phải`, `Gõ con trỏ`
     - Nhấn 2 tầng / đóng khung: `Phóng to hộp văn bản`, `Mở bung hiện vào`, `Rơi hiện ra`
     - CTA cuối: `Rung` (loop)

### 2.2. Quy tắc Keyframe
1. **A-roll Hook & CTA dùng Snap Zoom đa điểm (`snap_zoom`):**
   - Hook mở đầu: vào nhanh `1.0 -> 1.16–1.18` trong `0.28–0.32s`, giữ tập trung hết vế 1, nhả nhẹ xuống `1.05` khi chuyển vế hỏi, rồi đẩy lên `1.16` trước transition.
   - CTA kết (khi giữ A-roll): vào `1.0 -> 1.15` trong `0.28s`, giữ ở câu khẳng định rồi kéo mượt `1.15 -> 1.0` ở câu địa chỉ kết.
2. **B-roll 100% có chuyển động đổi chiều:**
   - Gọi `broll(file, src, a, b)` để tự động luân phiên đẩy vào `(1.0, 1.07)` và kéo ra `(1.07, 1.0)` giữa các shot liên tiếp — không để shot B-roll đứng im.
3. **Keyframe cho Pill & Chữ nhấn:**
   - `pill()` và các từ khóa mạnh có pop nảy dứt khoát (`scale: 0.88 -> 1.03 -> 1.0`); không dùng hiệu ứng trôi lơ lửng hay sticker/emoji.

### 2.3. Quy tắc SFX & Nhạc nền
1. **Đuôi âm tự nhiên nhưng không đè thoại:** `add_sfx()` tự đo `dur` thật của file và tự tách lane `SFX-1`, `SFX-2`.
   - SFX ngắn (`<= 1.6s`: `WOOSH`, `POP1–4`, `SCAN`, `ZOOM`, `CASH`, `WRONG`, `TYPE`) giữ trọn đuôi, không cắt cụt.
   - SFX dài (`TADA`/`RIGHT` 3.0s, `BELL` 2.2s, `PENCIL` 2.8s, `REMEMBER` 4.9s, `BALL` 5.8s) tự cắt về `1.6s` kèm fade-out `0.45s`. Chỉ dùng `full=True` khi phía sau là đoạn không có thoại.
2. **SFX theo hành động chữ & chuyển ý:**
   - Hook: `WOOSH` vào chữ dẫn, `POP1` / `POP2` theo từng vế so sánh, `ZOOM` pre-lap trước khi cắt vào thân bài.
   - Thân bài: `RIGHT`/`TADA` khi khẳng định giải pháp, `SCAN` khi nói đến kỹ thuật/chọn lựa, `POP1 -> POP2 -> POP3 -> POP4` luân phiên cho từng Pill đỏ.
   - Trước chuyển cảnh lớn (`Chói lòa 2` / `Sóng cuộn` / `Sóng bên trái`): dùng `prelap_sfx(cut_t, "ZOOM", lead=0.26)` hoặc `"WOOSH"`.
   - CTA cuối: `WOOSH` vào tiêu đề + `BELL` đúng thời điểm hiện địa chỉ/hotline.
3. **Cân bằng âm lượng:** Voice A-roll `1.0`, SFX `0.48–0.56`, BGM `bgm.m4a` `0.16–0.20` (`fadeIn: 0.3, fadeOut: 0.8`).
