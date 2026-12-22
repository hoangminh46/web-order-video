---
name: basic
description: Phong cách cơ bản của hệ thống, dùng khi order không chọn skill nào hoặc không skill nào hợp nội dung.
---

# Phong cách cơ bản

Đây là phần của hệ thống, không phải skill của một editor. Làm theo quy trình chung tại `../PIPELINE.md`; file này chỉ ghi phong cách mặc định.

- Đọc `references/style.md` trước khi viết `work/plan.py`.
- `scripts/plan_template.py`: khung `plan.py`, đã khai báo font, màu, SFX, nhạc và hai hàm chữ `title()` (ý chính) và `sub()` (phụ đề). Hệ thống chép sẵn thành `work/plan.py`.
- Tài nguyên lấy từ kho dùng chung (`assets/shared`). Tên thư mục con ở đó là nơi file được lấy về, không phải thương hiệu của video.
- Yêu cầu của người order, ghi chú của khách và phần mẫu của editor luôn thắng các mặc định ở đây.
- Mọi `[WARN]` đều phải sửa; phong cách này không có cảnh báo nào được bỏ qua sẵn.
