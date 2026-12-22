# Quy tắc chung
> Áp dụng cho mọi video, cả order lẫn trợ lý AI. Skill nói khác thì theo skill.

Rút từ các bản editor tự sửa lại bản dựng của AI và kinh nghiệm biên tập của team (11–12.2026). Điều mới hơn ghi đè điều cũ.

## Cách editor chuẩn bị project (chỉ khi làm trong project CapCut có sẵn)
- Phần mẫu (một video cùng series đã hoàn thiện) thường nằm phía sau timeline. Dựng video mới từ 0 s, clone kiểu chữ, SFX, nhạc, Adjust, làm đẹp da từ chính phần mẫu đó. Không xoá phần mẫu: editor tự xoá khi xong. Lớp phủ của mẫu bị lệch về 0 s thì dời về cùng chỗ với phần mẫu.
- "Bản ráp thô" editor đặt sẵn ở 0 s: đoạn có hình = người dẫn nói; đoạn chỉ có tiếng (track giọng, không hình) = lời đọc, phủ B-roll lên. Theo đúng take và khoảng nguồn họ chọn, chỉ cắt khoảng lặng/vấp.
- Project nhân bản từ video trước còn để lại các cặp chữ cũ: dùng lại (đổi chữ, đổi thời gian), cặp dư thì ẩn và dời ra sau, không xoá.
- Editor thay file giọng mới: cắt thành mảnh trên track của file mới; giọng cũ giữ lại, để âm lượng 0; hình và chữ co giãn theo câu mới; SFX chỉ dời, giữ độ dài; nhạc cắt đúng lúc video hết.

## Nhịp cắt, hình ảnh & âm thanh
- Lọc take vấp kỹ: tách rõ hai bên khoảng lặng > 0,4 s để tìm lần đọc lại, giữ take trôi chảy nhất (thường là take cuối sạch vấp); không mượn/ghép câu từ lần quay khác góc vào trước hook; bỏ từ đệm thừa ở đầu hook ("Và", "Thì").
- Nhịp cắt theo skill. Cảnh đặt máy tĩnh có thể push-in/out nhẹ 1,05–1,06; cảnh đang lia máy/gimbal giữ tự nhiên, không push. Ưu tiên cảnh nét, ổn định (chân máy) khi cùng nội dung; có video thì ưu tiên video hơn ảnh tĩnh.
- Bìa tĩnh 3 frame: nếu cần ảnh đại diện cho nền tảng video, đặt bìa tĩnh ở 0,00–0,10 s (3 frame), đẩy shot đầu và chữ hook bắt đầu từ 0,10 s (giọng vẫn chạy dưới bìa).
- Cảnh mặt tiền / ngoài trời (outro): chọn đoạn thoáng, chủ động né xe máy chạy ngang, biển số xe và thông tin riêng tư (tên, số điện thoại trên phiếu/màn hình).
- Adjust layer kéo hết video (video dài hơn thì nối thêm). Bộ làm đẹp da (Làm mịn, Làm trắng, Đều màu da…) cho mọi đoạn có mặt người, kể cả mảnh mới tách ra. Clip trên track phụ đã ẩn là dự phòng của editor: giữ nguyên.
- "Ống kính zoom": không tự thêm, trừ khi skill nói có.
- Chuyển cảnh editor quen dùng: "Chói lòa 2", "Thu phóng nhanh dần", "BLUR Traverse". SFX quen dùng: Kasha, 回答正确, Fuwa, Glitter, Cash Register, TING, 鼠标单击1 (click chuột). Lấy mẫu từ project hoặc bộ hay dùng (lệnh `assets`), không tự chọn tiếng mới.

- **Âm lượng:** con số âm lượng ghi trong skill (giọng 5,0–5,6, nhạc 0,40…) chỉ dùng khi sửa project có sẵn. Dựng mới thì hệ thống tự cân độ lớn, không chỉnh tay.

## Chữ & kiểm tra chất lượng
- Không rập khuôn 2 video liền nhau thành một template thay chữ; giữ đúng bộ nhận diện thương hiệu, còn bố cục/nhịp biến tấu theo nội dung lời nói.
- Mọi hộp chữ (kể cả chữ trên bìa 3 frame) nằm gọn trong vùng an toàn 4:5 (y 285–1620 px trên 1080×1920; riêng logo đặt trên cùng). Câu nào đã có tiêu đề lớn thì không lặp lại phụ đề.
- Tương phản chữ: nền sáng dùng chữ màu tối sạch (không bóng dày), nền tối/rối dùng chữ trắng kèm bóng mềm hoặc thẻ tối phía sau.
- Mọi con số **giá, tên model, khổ/kích thước, điều kiện bảo hành** phải đúng 100% lời nói hoặc kịch bản, không bao giờ bịa số, và nêu lại rõ trong báo cáo.

## Mẹo kỹ thuật khi chỉnh file draft CapCut (chỉ khi sửa project có sẵn)
- `vocal_separations`: khi nhân bản clip có thoại từ project khác, nếu thấy `removed_sounds` chứa `"human"` phải đặt về trung tính, nếu không CapCut tự tách âm ngầm làm người nói bị câm.
- Khi đặt keyframe phóng to/thu nhỏ, giữ `uniform_scale.value = 1.0` để hình không bị méo.
- Thứ tự `render_index`: lớp chữ từ 14000 trở lên; lớp video/bản sao tách nền muốn nằm trước chữ phải có `render_index` cao hơn lớp chữ đó.

## Thói quen đã học
