---
name: namkhanh-01
label: Nam Khánh
description: "Shop điện thoại Nam Khánh (Hải Phòng): video bán iPhone, MacBook, máy cũ, bảo hành; lời nói có Nam Khánh, INBOX NGAY, giá máy (TR, triệu). Phong cách: chữ UTM-Bebas viết hoa, đỏ–trắng–đen, hộp đỏ góc vuông, cắt nhanh, có phụ đề chạy, Light Leak kèm Kasha khi đổi ý."
enabled: true
layout: editorial
font: UTM-Bebas.ttf
color_accent: #FF3000 Màu hộp nhấn
color_text: #FFFFFF Màu chữ (nền tối)
color_dark: #000000 Màu chữ nền sáng / viền
color_sub_bg: #000000 Màu nền phụ đề
max_shot: 2.6
text_anim: Mini Zoom
text_anim_dur: 1.2
transition_sfx: KASHA
banned_sfx: boxing, bonk, cartoon, glitch, wow
note: "Bìa phải gọi cover(..., logo_path=SHARED_ASSETS + '/logos/namkhanh.png', dark_top=True), vì mặc định của thư viện là logo BANLETAIKHO. Nguồn hay prompt không cho thấy đây là video của shop Nam Khánh thì dùng show_logo=False. Phụ đề chạy: thêm `from layouts import glass` vào plan.py rồi gọi glass.sub(a, b, text) cho từng câu, a từ 0.10 trở đi; không dùng note_sub()."
---

# Nam Khánh

## Nhận diện

- Shop Nam Khánh (Hải Phòng), video bán điện thoại, iPhone, MacBook, máy cũ, bảo hành; tên project hoặc lời nói có "Nam Khánh", "INBOX NGAY", "bảo hành", giá máy ("TR", "triệu").

## Mạch video

Xem nguồn trước để biết video thuộc dạng nào:

- **Chỉ có B-roll và giọng đọc:** B-roll phủ kín từ đầu tới cuối. Nhấn ý bằng cảnh, chữ và tiếng.
- **Có A-roll, B-roll và giọng đọc:** mặt người dẫn dùng ở câu cần nói trực tiếp với người xem (đặt vấn đề, nêu quan điểm, kêu gọi); B-roll phủ ở câu tả máy, tả lỗi, tả thao tác.

Độ dài, số ý, cách mở và cách kết theo kịch bản và lời nói của từng video. Không cắt bớt ý để ép ngắn, không kéo dài khi lời đã hết.

- **Bìa tĩnh 3 frame** (0,00–0,10 s): logo Nam Khánh ở trên cùng (logo màu sáng nên nền phía sau phải tối), tiêu đề 2 tầng (dòng trắng, hộp đỏ), chọn khung hình rõ nhất. Không dùng logo hay địa chỉ của BANLETAIKHO.
- Vào thẳng câu đầu tiên của lời nói ngay sau bìa.
- Cảnh mặt tiền chỉ thêm khi kịch bản yêu cầu.

## Hình và nhịp cắt

- Nhịp theo lời nói: shot mới vào đúng lúc nói tới thứ đó. Liệt kê thì cắt nhanh, thao tác cần nhìn rõ thì giữ lâu hơn.
- B-roll thường 0,6–2,0 s mỗi shot. Đổi góc rộng, trung, cận giữa các shot.
- Mặt người dẫn giữ theo trọn câu nói. Câu dài thì đổi cỡ khung hoặc chèn B-roll, không để một khung đứng yên quá lâu.
- **Đổi cỡ khung mặt người dẫn** khoảng 1,2 lần ở câu nhấn: đẩy vào trong 0,3–0,5 s, hoặc nhảy thẳng cỡ khung đúng lúc sang câu mới. B-roll giữ chuyển động tự nhiên, cảnh đặt máy quay tĩnh mới đẩy nhẹ 1,05–1,06.
- Ghép nghĩa câu với hành động, ví dụ "không nhận dây sạc" → cắm sạc; "tại Nam Khánh anh chị sẽ được…" → nhân viên với khách; nói tên máy → cận đúng máy đó.
- **Đúng máy đang nói:** đúng model, đúng màu. Không có cảnh đúng máy thì dùng cảnh cửa hàng hoặc bàn sửa máy.
- Xếp shot theo diễn biến hành động khớp từng câu, không nhặt rời rạc từ kho chung.
- Tránh: cảnh có logo TikTok hay watermark kênh khác, màn hình có số không khớp lời, cảnh mờ, clip quay ngang trong video dọc, lặp cùng một góc, lộ tên hay số điện thoại khách trên phiếu bảo hành hoặc màn hình.
- **Cảnh ngoài trời, mặt tiền:** chọn đoạn thoáng, né xe máy chạy ngang và biển số. Không tự thêm địa chỉ, số điện thoại.

## Chuyển cảnh

- Phần lớn là cắt thẳng.
- Light Leak cam–vàng (`Chói lòa 2` / `Blissful Flare`) đặt ở chỗ lời nói đổi ý lớn, mỗi lần kèm một tiếng Kasha ngay trước. Số lần theo số chỗ đổi ý của video, không đặt dồn sát nhau. Đang nói dở một ý thì cắt thẳng.

## Chữ

- **Phụ đề chạy suốt video**, kể cả CTA và outro: đúng lời nói, SVN-Product Sans Bold cỡ 10, trắng, nền đen mờ 0,4, phía dưới, một dòng tối đa 10 từ; ở hook 3–5 từ. Câu đã có tiêu đề thì bỏ phụ đề.
- Tiêu đề dùng một font **UTM-Bebas** đứng thẳng, viết hoa. Font này lỗi `²`, `³`, `₫`: viết `2`, `3`, `Đ`.
- **Chỉ 3 màu:** trắng, đen, đỏ `#FF3000`. Hộp đỏ đặc, góc vuông, chữ trắng.
- Nền sáng: chữ đen, không viền, không bóng. Nền tối hoặc rối: chữ trắng, viền đen mảnh, bóng mềm.
- Tiêu đề đi theo ý: mỗi cụm 2–6 từ, giữ 2–4 s qua 2–4 shot, tắt khi đổi ý.
- Chữ hiện bằng "Thu phóng nhỏ" 1,2 s. Cột chữ trên mảng sáng dùng "Máy chữ". Số liệu bật đúng nhịp cắt.
- Đặt ở 1/4–1/3 trên khung hình, lệch theo cảnh; người dẫn đứng bên phải thì đặt cột chữ bên trái.
- **CTA mặc định không tiêu đề**, chỉ có phụ đề; chỉ thêm tiêu đề khi kịch bản yêu cầu.
- Hook có thể bật từng từ (khối đen xếp dọc), mỗi từ một tiếng gõ phím; câu hỏi nằm trong hộp đỏ.
- Giá, tên máy, dung lượng, điều kiện bảo hành đúng y lời nói. Các mẫu dưới đây chỉ minh hoạ bố cục, không lấy số trong đó.
- Đổi bố cục giữa các ý, không lặp một kiểu:
  - hai vế (chủ đề và giá) → hai tầng: "GIÁ CHỈ TỪ" / [18 TRIỆU];
  - ý ngắn → một hàng: "BẢO HÀNH" [TẠI SHOP];
  - thông số 2–5 từ → một hộp đỏ: [BẢN 256GB];
  - cận máy trên nền sáng, tay thao tác → chữ đen trần: "KIỂM TRA TỪNG MÁY";
  - con số ấn tượng → số lớn xếp dọc cạnh người dẫn: "PIN CÒN" / "95" / "%";
  - danh sách "3 lưu ý" → con số lớn bên trái, hai dòng bên phải.

## Đồ hoạ chuyển động

- Toàn khung, gọn, hiện đại, chữ và hình vừa đủ, không rối; mọi nội dung nằm trong vùng 4:5. Mỗi video một tông khác video trước.
- Chữ trắng trên nền trắng cần thẻ tối phía sau. Đồ hoạ đặt hẳn phía trên đầu người nói.
- Viền sáng phải chừa lề ít nhất 3 lần bán kính mờ, nếu không sẽ lộ viền chữ nhật.

## Âm thanh

- Mật độ khoảng 1 tiếng mỗi 3–4 s, rải suốt video, theo ý của lời nói. Đổi tiếng cho đa dạng, không để Kasha lấn át.
- Đặt tiếng lúc cụm chữ quan trọng hiện ra hoặc lúc chuyển ý. Cắt thẳng giữa các B-roll thì không có tiếng. Câu chốt ý chính của video luôn có tiếng.

| Lúc nào                                     | Tiếng      |
| ------------------------------------------- | ---------- |
| Ngay trước Light Leak                       | Kasha      |
| Từ khoá, câu hỏi, đổi ý không có Light Leak | TING, DING |
| Lỗi máy, "không nên", "không nhận"          | 回答错误   |
| Đưa giải pháp, sửa được                     | 回答正确   |
| Giá, chi phí                                | CASH       |
| Liệt kê, cụm chữ nhỏ                        | TAP, CLICK |
| Câu chốt ý chính                            | DING       |
| Lời kêu gọi inbox                           | TING       |

- **Cấm:** Boxing Bell, tiếng hoạt hình, glitch, bonk, wow.
- Nhạc "Product reveal" từ giây 21,6 của bài, vào và ra 0,3 s.
- Khi sửa project có sẵn, âm lượng quen dùng: 回答错误 ~2, 回答正确 0,86, TING 0,8, nhạc 0,40.
- Giọng: chừa đuôi 0,05–0,08 s sau khi sóng tắt hẳn, câu cuối 0,10–0,15 s. Hình kết thúc đúng lúc giọng hết.

## Thói quen đã học
