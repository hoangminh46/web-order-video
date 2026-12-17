# Nam Khánh (shop điện thoại, iPhone, MacBook, máy cũ, bảo hành)
> Nhận diện: shop Nam Khánh (Hải Phòng), video bán điện thoại / iPhone / MacBook / máy cũ / bảo hành, tên project hoặc lời nói có "Nam Khánh", "INBOX NGAY", "bảo hành", giá máy ("TR", "triệu").

## Bộ nhận diện cố định
- Logo Nam Khánh (`logos/namkhanh.png` trong kho chung nếu project chưa có) đặt giữa phía trên (y≈0.86, scale≈0.41) xuyên suốt video.
- Hệ 3 font:
  - **SFU Futura Bold** (viết hoa): từ khoá nhấn, tên máy, chữ trong viên kính, chữ bị gạch, lời kêu gọi (`INBOX NGAY!!!`).
  - **SVN-Product Sans Bold**: phụ đề, chữ mềm, con số, giá, danh sách nhỏ.
  - **VL-Aston-Script**: chữ cái đầu viết tay hoặc cả từ mềm làm điểm nhấn (VD: *M*ạnh, *N*hỏ gọn, *N*am *K*hánh, *Macbook* xếp trên `AIR M4`).
- Mọi chữ giãn `-0.05` và có bóng đen mềm (alpha ~0.45; dòng chốt ~0.9). **Nền chữ đen mờ (`alpha 0.4`) CHỈ bật cho phụ đề**, tắt nền ở tiêu đề, viên kính và thẻ kính.
- Sticker: **chỉ dùng emoji iOS** (có sẵn trong `stickers/` ở kho chung: `fire`, `sparkles`, `camera`, `gift`, `check`, `phone`, `money_bag`, `magnifier`), tuyệt đối không dùng bộ icon 3D khác.
- Giá, tên model và điều kiện bảo hành phải khớp 100% lời người nói; footage/ảnh sản phẩm phải đúng model và màu đang bán.

## Mạch dựng & hình ảnh
- Linh hoạt theo từng video (không rập khuôn 2 video liền nhau). Mạch thường gặp: bìa tĩnh 3 frame (0,00–0,10 s) → Hook sản phẩm (người nói trước tên máy) → Câu hỏi → Thân bài phủ B-roll → Giá & CTA (`INBOX NGAY!!!`). Video kết ở CTA, không chèn đoạn phát lại tắt tiếng ở cuối.
- Cắt giọng sát (bỏ khoảng lặng thừa, mở thẳng vào câu hook, không mượn câu từ lần quay khác).
- Cảnh người nói giữ ở Hook và CTA: dùng snap zoom `1.0→1.2` (0,22–0,38 s) ở câu nhấn hoặc đẩy chậm `1.0→1.1/1.2` ở câu dài.
- Thân bài phủ kín B-roll đổi theo chủ đề (~1,4–4,9 s/shot: cảnh cửa hàng, test máy, nhân viên tư vấn khách). Nội dung khớp lời đứng trước, sau đó lọc ưu tiên shot chân máy/ổn định (tránh shot rung mạnh, mờ).
- Chuyển cảnh chỉ đặt giữa các phần lớn (gắn cuối shot trước chỗ nối): `Sóng bên trái` (~0,8 s), `Sóng cuộn` (~0,5 s), `Hút vào` (~0,9–1,0 s).
- Grade nhẹ đồng đều: tương phản `+0.12`, bão hoà `+0.04`.

## Chữ & đồ hoạ
- **Phụ đề**: SVN-Product Sans Bold, cỡ 10, scale 1, trắng, nền đen mờ 0.4, vị trí dưới `y≈-0.46`, 1 dòng tối đa 10 từ (hook ngắn 3–5 từ). Bỏ phụ đề ở những câu đã có tiêu đề lớn.
- **Cặp chữ nhấn**: hay đi theo cặp 1 từ mềm trước (Product Sans, "Mờ hiện ra") + 1 từ nhấn viết hoa ngay sau ~0,5 s (Futura, "Chân trời hy vọng") + 1 emoji iOS bên cạnh; bỏ từ đệm thừa khỏi tiêu đề ("vừa MẠNH" → "Mạnh").
- **Giá**: trộn cỡ trong cùng lớp (VD: `chỉ từ` cỡ 6, `18` cỡ 10, `TR` cỡ 13, animation "Hiện sang phải"); bỏ riêng `trả trước` ở lớp nhẹ.
- **Liệt kê & bảo hành**: có thể dùng viên kính nổi bồng bềnh (chữ Futura, bật từng viên theo lời nói) hoặc thẻ kính chứa lời hứa bảo hành (hoặc tách từng cụm phụ đề gọn nếu editor muốn tối giản). Từ bị loại dùng vạch đỏ gạch ngang (`stickers/red_line.png`).
- **Hiệu ứng người nói đứng trước tên máy**: nếu cần tách nền, đặt 1 bản sao A-roll **đang ẩn** ở lớp trên cùng cao hơn lớp tên máy rồi báo editor bật "Tách nền" trong CapCut (vì CapCut không cho ghi mask tách nền từ ngoài).

## Âm thanh & kiểm lỗi
- Nhạc nền sôi động, nhịp đẩy (`music/namkhanh/bgm.mp3` hoặc bài tương tự trong CapCut), vol `~0.24`, chạy liền đến hết video.
- SFX đặt ở hầu hết các lần hiện chữ/chuyển phần (vol `~0.56`), chọn đúng nghĩa (`sfx/namkhanh/` trong kho chung: `ball` mở sản phẩm, `woosh`/`whoosh_long` chuyển phần, `pop1–pop4` viên kính, `cash` giá tiền, `scan` kiểm tra máy, `pencil` vạch gạch, `wrong`/`tada` mục loại/chốt, `type` gõ chữ, `bell` CTA).
- Soát kỹ khung hình để không lộ tên/số điện thoại khách hàng trên phiếu bảo hành hay màn hình máy.
