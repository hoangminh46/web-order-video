# Thư viện bố cục `editorial`

Hộp màu góc vuông, tiêu đề hai tầng, chữ kiểu poster, bìa tĩnh 3 frame, cảnh kết bằng hình thật. Ảnh mẫu: `editorial_sheet.jpg` cùng thư mục.

File này của hệ thống: chỉ nói cách gọi hàm. Dùng bố cục nào, nhịp cắt, tiếng, chữ ra sao do **skill** quyết định. Ví dụ dưới đây nói khác skill thì theo skill.

Toạ độ tính bằng px trên khung `1080x1920`, gốc ở góc trên–trái.

## Thông số lấy từ skill (`work/style.json`)
Hệ thống chép phần đầu của skill vào `work/style.json`, thư viện tự đọc:
- màu: `RED` (hộp nhấn), `WHITE` (chữ trên nền tối), `BLACK` (chữ trên nền sáng). Trong `plan.py` luôn dùng 3 hằng số này, không ghi mã hex. Đổi màu hộp cho cả video: sửa `colors.accent` trong `work/style.json`.
- `font`, `max_shot` (ngưỡng cảnh báo `LONG SHOT`), `text_anim` + `text_anim_dur` (cách chữ hiện ra khi để `anim="fade"`), `transition_sfx` (tiếng ngay trước Light Leak), `cover` (có bắt buộc bìa không), `banned_sfx`.

## Lớp hình (phủ kín từ `0.0` tới `total()`, không hở, không chồng)
- `cover(file, src, top_line, red_line, show_logo=True, dark_top=False)`: bìa tĩnh `0.00–0.10s` (3 frame) có logo BANLETAIKHO.vn; khách khác thì `logo_path=` hoặc `show_logo=False`. `finish()` tự đẩy shot đầu và chữ hook sang `0.10s`.
- `broll(file, src, a, b, push=None, amount=1.06, zoom=1.0, ox=0.0, oy=0.0, transition=None, speed=None, push_dur=None)`: một shot. `push="in"/"out"` cho cảnh đặt máy tĩnh, `None` cho cảnh đang lia. `zoom`, `ox`, `oy` để cắt vào chi tiết (`oy > 0` đẩy khung lên). `push=(1.8, 1.0), push_dur=0.33` là cú phóng mạnh rồi đứng yên. `transition="light-leak"` nằm ở ranh giới **vào** shot này và tự thêm tiếng.
- `montage([(file, src), ...], a, b)`: chia đều `[a, b]` cho nhiều shot ngắn.
- `face(a, b, push=None, zoom=1.0, ox=0.0, oy=0.0, transition=None, push_dur=None)`: hiện người dẫn từ A-roll.
- `outro_shots([(file, src), ...], a, b=None, transition="light-leak", push=None, amount=1.05)`: cảnh kết.

## Chữ
Chữ tự viết hoa; ký tự lỗi của UTM-Bebas tự đổi (`²`→`2`, `³`→`3`, `₫`→`Đ`, `°`→` DO`). `tone="auto"` chọn chữ đen không bóng trên nền sáng sạch, chữ trắng viền mảnh bóng mềm trên nền tối; `tone="dark"` ép chữ đen.
- `stack(top, red_text, a, b, y=370, tone="auto", stagger=0.0, sfx="TAP")`: dòng trần ở trên, hộp màu ở dưới. `stagger=0.6–0.9` để hộp hiện trễ theo nhịp chốt.
- `inline(left_text, red_text, a, b, y=360)`: một hàng, dòng trần bên trái, hộp màu bên phải.
- `bar(text, a, b, y=380)`: một hộp màu.
- `clean(text, a, b, x=540, y=540, tone="auto", sfx=None)`: một dòng trần.
- `hook_number(num, top_line, red_line, end, y=470)`: con số lớn bên trái, hai dòng xếp bên phải.
- `poster_words(lines, a, b, x=240, y=680, tone="dark", anim="typewriter")`: cột chữ lớn trên mảng sáng.
- `poster_stat(lead, big_num, unit, a, b, x=260, y=960, impact_at=...)`: cụm số liệu xếp dọc.
- `poster_spec(main_spec, sub_unit, a, b, y=620, tone="dark")`: thông số lớn ở giữa.
- `note_sub(a, b, text, y=1260)`: câu dẫn dài trên hộp đen mờ (cảnh báo khi quá 3 câu).
- `best_y(t)`: vị trí `y` thoáng nhất ở giây `t`.

## Âm thanh
- `add_sfx(t, KEY)`: `TAP`, `CLICK`, `TING`, `DING`, `CASH`, `KIRARIN`, `TWINKLE`, `SWIPE`, `FIRE_WHOOSH`, `KASHA`, `CORRECT` (回答正确), `GLITTER`, `BOXING_BELL`, trừ tiếng skill cấm. File khác trong kho thì truyền đường dẫn đầy đủ.
- `music()`: "Product reveal" từ giây 21.6. Máy không có bài này thì dùng `"corporate"` và in cảnh báo `BGM:`. Bài khác: `"corporate"`, `"fashion"`, `"happy"`, `"sunshine"` hoặc `path=`.
- `finish("../capcut/plan.json")`.

## Cảnh báo riêng của thư viện
`NO COVER`, `LONG SHOT`, `TEXT ON OUTRO`, `NO TRANSITION`, `TOO MANY TRANSITIONS`, `FEW SFX`, `TOO MANY SFX`, `OFF-STYLE`, `OFF-PALETTE COLOR`, `TOO MANY SUBTITLES`. Sửa hết, trừ khi skill hoặc kịch bản yêu cầu đúng điều đó.
- `[too-short] 0.00s` cho hai dòng chữ của bìa là bình thường, bỏ qua. Không kéo dài bìa.
