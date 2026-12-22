---
name: namkhanh-01
label: Nam Khánh
description: "Shop điện thoại Nam Khánh (Hải Phòng): video bán iPhone, MacBook, máy cũ, bảo hành; lời nói có Nam Khánh, INBOX NGAY, giá máy (TR, triệu). Phong cách: mở bằng tên máy, phụ đề, từ khoá kèm emoji iOS, viên kính, chốt giá và kêu gọi inbox."
enabled: true
layout: glass
font: SVN-Product Sans Bold.otf
color_text: #FFFFFF Màu chữ
color_sub_bg: #000000 Màu nền phụ đề
web_images: true
note: Logo của skill là logo shop Nam Khánh. Nguồn hay prompt không cho thấy đây là video của shop này thì gọi finish(logo=False).
---

# Nam Khánh

## Nhận diện
- Shop Nam Khánh (Hải Phòng), video bán điện thoại, iPhone, MacBook, máy cũ, bảo hành; tên project hoặc lời nói có "Nam Khánh", "INBOX NGAY", "bảo hành", giá máy ("TR", "triệu").

## Bộ nhận diện (giữ cố định)
- Logo Nam Khánh ở giữa phía trên suốt video.
- Ba font:
  - **SFU Futura Bold** viết hoa: từ khoá nhấn, tên máy, chữ trong viên kính, chữ bị gạch, lời kêu gọi ("INBOX NGAY!!!").
  - **SVN-Product Sans Bold**: phụ đề, chữ mềm, con số, giá, danh sách nhỏ.
  - **VL-Aston-Script** viết tay, chỉ làm điểm nhấn: chữ cái đầu (*M*ạnh, *N*hỏ gọn, *N*am *K*hánh) hoặc cả một từ mềm (*Macbook* xếp trên "AIR M4").
- Chữ giãn −0,05, bóng đen mềm. **Nền đen mờ chỉ có ở phụ đề**; tiêu đề, viên kính, thẻ kính không có nền.
- Sticker chỉ dùng emoji iOS, không dùng bộ icon 3D khác.
- Giá, tên máy, điều kiện bảo hành đúng y lời nói. Cảnh và ảnh sản phẩm đúng model, đúng màu đang bán.

Mọi thứ khác đổi theo từng video. Hai video liền nhau không được trông như một khuôn thay chữ.

## Mạch video
Bìa tĩnh 3 frame (0,00–0,10 s: người nói cầm máy, ảnh sản phẩm dưới logo, câu hỏi của hook và tên máy) → hook sản phẩm, người nói trước tên máy → câu hỏi → lý do và bằng chứng, B-roll phủ kín → giá → "INBOX NGAY!!!" → ưu đãi. Mở cách khác khi lời thoại gợi ý. Kết ở CTA, không phát lại đoạn tắt tiếng ở cuối.

## Cắt và hình
- Cắt giọng sát, bỏ khoảng lặng thừa, mở thẳng vào câu hook. Không mượn câu từ lần quay hay khung hình khác. Bỏ chữ "Và" ở đầu câu hook.
- Mặt người nói chỉ hiện ở hook và CTA. Câu mở một phần: snap zoom 1,0 → 1,2 trong 0,22–0,38 s, giữ, rồi lùi ra khoảng 0,3 s. Câu dài: đẩy chậm 1,0 → 1,1 hoặc 1,2.
- Thân bài phủ kín B-roll, 1,4–4,9 s mỗi shot, đổi theo chủ đề chứ không theo từng từ. Trộn cảnh cửa hàng, test máy, nhân viên với khách, một đoạn quảng cáo sản phẩm chỉn chu.
- Đúng nội dung câu nói đứng trước, rồi mới lọc shot chân máy, ổn định. "Tại Nam Khánh thì anh chị sẽ được…" → nhân viên với khách, không phải hộp máy.
- Chuyển cảnh chỉ giữa các phần lớn: "Sóng bên trái" 0,8 s ra khỏi hook, "Sóng cuộn" 0,5 s ra khỏi thân bài, "Hút vào" 0,9–1,0 s.
- Màu nhẹ, đều: tương phản +0,12, bão hoà +0,04.
- Soát kỹ để không lộ tên, số điện thoại khách trên phiếu bảo hành hay màn hình.

## Chữ
- **Phụ đề:** Product Sans cỡ 10, trắng, nền đen mờ 0,4, phía dưới, một dòng tối đa 10 từ; ở hook 3–5 từ. Câu đã có tiêu đề thì bỏ phụ đề.
- **Cặp chữ nhấn** là dấu ấn: một từ mềm trước (Product Sans, "Mờ hiện ra"), khoảng 0,5 s sau tới từ nặng viết hoa (Futura, "Chân trời hy vọng"), kèm một emoji bên cạnh. Ví dụ "Chênh nhau" / "CẢ TRIỆU" + túi tiền.
- Bỏ từ đệm khỏi tiêu đề: "vừa MẠNH" → "Mạnh". Chữ mềm viết hoa đầu câu.
- **Giá** trộn cỡ trong một dòng: "chỉ từ" cỡ 6, "18" cỡ 10, "TR" cỡ 13, "Hiện sang phải". "trả trước" để ở lớp nhẹ riêng.
- **Lời hứa bảo hành: mặc định chạy bằng phụ đề**, mỗi cụm một phụ đề gọn. Thẻ kính là lựa chọn khi order yêu cầu hoặc khi lời hứa là ý chính của video.
- **Liệt kê:** mỗi từ một viên kính, bật đúng lúc được nói, nổi bồng bềnh, cùng biến mất.
- Từ bị loại: vạch bút đỏ gạch ngang, kèm tiếng bút chì.
- Tên máy: Futura hai dòng lớn sau lưng người nói, chữ "Tiếng nhảy lên xuống". Lựa chọn khác: từ viết tay trên một dòng Product Sans.
- Lời kêu gọi: "Rung". Dòng gõ chữ: "Gõ con trỏ" kèm tiếng bàn phím.
- Không dùng một kiểu hiện chữ cho cả video. Có thể xen: chữ đặt cạnh người nói, cột chữ căn trái, một từ khổng lồ, hoặc một nhịp không chữ.

## Âm thanh
- Nhạc sôi, có nhịp đẩy (nhạc nền Nam Khánh trong kho chung), chạy liền đến hết video.
- Có tiếng ở gần như mọi lần chữ xuất hiện, chọn đúng nghĩa:

| Lúc nào | Tiếng |
|---|---|
| Mở sản phẩm | BALL |
| Chuyển phần, xuất hiện lớn | WOOSH, WHOOSH_LONG |
| Dồn lên trước khi chuyển phần | ZOOM |
| Mỗi viên kính | POP1–POP4 |
| Tiền và giá | CASH |
| Kiểm tra máy | SCAN |
| Vạch gạch | PENCIL |
| Mục bị loại / lời chốt | WRONG / RIGHT |
| Chữ gõ | TYPE |
| Dòng lớn của thẻ kính | REMEMBER |
| Lời kêu gọi | BELL |

- Khi sửa project có sẵn, âm lượng quen dùng: SFX 0,56, nhạc 0,24.

## Thói quen đã học
