---
name: basic
label: Cơ bản (không dùng skill)
description: "Phong cách trung tính có sẵn của hệ thống, hợp mọi loại video: chữ trắng Montserrat, phụ đề nền tối, cắt thẳng, ít hiệu ứng, nhạc và SFX tiết chế, không logo."
enabled: true
layout: basic
font: Montserrat-Bold.otf
color_text: #FFFFFF Màu chữ
color_sub_bg: #000000 Màu nền phụ đề
---

# Phong cách cơ bản: rõ, sạch, trung tính

Phần của hệ thống, dùng khi order không chọn skill nào hoặc không skill nào hợp nội dung. Khung `work/plan.py` đã có hai hàm chữ `title()` (ý chính) và `sub()` (phụ đề). Tên thư mục con trong kho dùng chung là nơi file được lấy về, không phải thương hiệu của video. Yêu cầu của người order và phần mẫu của editor luôn thắng các mặc định ở đây.

## Cố định
- **Khung:** 1080x1920, 30 fps, trừ khi prompt yêu cầu khác.
- **Font:** Montserrat Bold cho mọi chữ. Viết hoa chữ đầu câu như bình thường, không viết hoa toàn bộ.
- **Màu:** chữ trắng; phụ đề nằm trên nền đen mờ. Người order chọn màu khác thì dùng `TEXT`, `SUB_BG` của khung.
- **Tiêu đề** (`title()`): tối đa 6 từ, y khoảng 420, mỗi ý lớn một tiêu đề. Nền phía sau sáng hoặc rối thì truyền `box=True`.
- **Phụ đề** (`sub()`): một dòng, 3–6 từ, y khoảng 1480, đúng lời đang nói, tắt khi dứt câu. Câu đã có tiêu đề cùng nội dung thì bỏ phụ đề.
- **Không logo, không bìa, không sticker, không chỉnh màu**, trừ khi prompt yêu cầu hoặc cung cấp file.

## Nhịp và hình
- Mở bằng câu mạnh nhất và hình liên quan trực tiếp ngay từ khung đầu.
- Cảnh B-roll dài 1.5–3 s, cắt theo ý và theo câu. Video kể chuyện hoặc hướng dẫn có thể giữ cảnh lâu hơn.
- Có người nói: giữ mặt ở câu mở đầu và lời kêu gọi, phủ B-roll ở thân bài khi có cảnh khớp lời.
- Chỉ có giọng đọc: B-roll phủ kín.
- Cắt thẳng là chính. Chuyển cảnh `zoom-blur` chỉ khi đổi phần lớn, tối đa 2 lần mỗi video.
- Cảnh tĩnh có thể phóng nhẹ (`push="in"`), cảnh đang lia thì để nguyên.

## Âm thanh
- SFX chỉ khi tiêu đề hoặc con số quan trọng xuất hiện, tối đa khoảng 1 tiếng mỗi 4 s. Không gắn SFX vào phụ đề.
- Một bài nhạc nền xuyên suốt. Nội dung nghiêm túc hoặc buồn mà nhạc trong kho không hợp thì bỏ nhạc và nêu trong báo cáo.
