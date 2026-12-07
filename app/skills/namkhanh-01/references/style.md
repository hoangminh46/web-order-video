# Nam Khánh — Quy chuẩn phong cách, đo từ V10.07copy

Video mẫu: 47.4s, 1080x1920, 60 fps, quảng cáo iPhone 15 Pro Max cho shop điện thoại Nam Khánh ở Hải Phòng, một nhân viên bán hàng nói vào camera. Các con số đo từ draft của video đó. Lý do đi kèm là cách hiểu của skill, người dùng chưa nói ra, nên lý do chỉ là gợi ý còn con số mới là dữ kiện. Một quy tắc thấy ở một video là điểm xuất phát, không phải luật.

Mọi tọa độ trong `planlib` tính theo pixel trên khung `1080x1920`, gốc ở góc trên–trái.

---

## 1. Cố định và linh hoạt (của người dùng, 2026-11-05)
"Tự phong phú phong cách edit, đừng theo một khuôn mẫu, chỉ cần đúng bộ nhận diện thương hiệu." Người dùng nói câu này đầu tiên với skill GDTT, sau đó yêu cầu áp dụng cho mọi skill edit. Chỉ bộ nhận diện dưới đây là cố định. Phần còn lại của file mô tả các video đã đo: là ví dụ để biến tấu, không phải công thức để lặp lại. Hai video liền nhau không được trông như một template thay chữ. Các chỉnh sửa của chính người dùng (có ghi "của người dùng") vẫn giữ nguyên khi chúng nói về chất lượng chứ không phải bố cục của một video.

**Cố định — bộ nhận diện.** Người dùng chưa liệt kê, đây là cách hiểu của skill từ video mẫu. Nếu người dùng sửa, ghi lại ở đây.
- Logo `assets/el/logo.png` ở trên cùng suốt video (người dùng đặt lại đủ độ dài trên V11.05), và tên shop.
- **SFU Futura Bold** (`font="F"`, mặc định của `title`, `pill`, `strike` và tên máy) cho từ khoá nhấn viết hoa, tên máy, chữ trong viên kính, chữ bị gạch và lời kêu gọi, như video mẫu; **SVN-Product Sans Bold** (`font="P"`) cho phụ đề, chữ mềm, con số và danh sách nhỏ; **VL-Aston-Script-Regular** (`"S"`) làm điểm nhấn. Người dùng dùng lại SFU Futura từ 2026-12-05, sau khi đã bỏ trên V11.05.
- Giãn chữ -0.05, bóng đen mềm, và nền chữ chỉ dùng cho phụ đề (của người dùng).
- Sticker là emoji iOS, không dùng bộ icon 3D khác (của người dùng).
- Giá và điều kiện bảo hành đúng y lời nói, footage đúng model đang bán.
- Lớp CapCut gốc, sửa được.

**Linh hoạt — chọn theo từng video và từng phần theo nội dung đang nói.**
- Bố cục: hook sản phẩm → câu hỏi → lý do → giá là một mạch. Mở cách khác khi lời thoại gợi ý.
- Bố cục và cỡ tiêu đề. Cặp "nhẹ rồi nặng" là một lựa chọn. Lựa chọn khác: một từ khổng lồ, chữ đặt cạnh người nói hoặc chủ thể, nửa dưới khung, cột chữ căn trái, hai từ đặt xa nhau để so sánh, một nhịp không có chữ.
- Thiết bị đồ hoạ: viên kính, thẻ kính, vạch gạch, sticker và ảnh sản phẩm đều có thể đổi hoặc bỏ.
- Kiểu zoom, transition và animation chữ: bất kỳ thứ gì trong `assets/tpl.json`. `<SKILLKIT>/extract_motion.py --tpl <SKILL_DIR>/assets/tpl.json` bổ sung những gì người dùng đã dùng trong các project khác. `push=(1.0, 1.1)` trên một dòng `BROLL` cho shot trôi vào hoặc ra.
- Độ dài shot và lượng thời gian người nói xuất hiện.

`finish()` in `SAME LOOK AGAIN`, `MOULD`, `ONE ANIMATION`, `FEW ANIMATIONS` và `NO MOVEMENT` khi plan rơi vào một khuôn. Ngưỡng là ước đoán, nên coi mỗi cảnh báo là lời nhắc xem lại.

---

## 2. Chỉnh sửa của người dùng trên V11.05 (2026-11-07, MacBook Air M4)
Người dùng cắt và gõ lại chữ bản dựng của skill trong CapCut rồi yêu cầu học theo. Đo từ draft họ đã lưu so với `model.json` của skill.

**Cắt**
- Bỏ đoạn mở đầu skill mượn từ lần quay khác ("Mục tiêu mới, MacBook mới" từ IMG_0396, khung rộng hơn), cùng hai tiêu đề và tiếng ball. Video giờ mở thẳng vào câu hook. Không ghép câu từ lần quay hay khung hình khác vào trước hook.
- Bỏ chữ "Và" ở đầu câu hook.
- Cắt sớm điểm đầu hai đoạn 0.41s và 0.29s. Cả hai điểm đầu của skill dính đuôi từ trước, vì mốc từ của Whisper ở lần quay đó sớm 0.3–0.5s. Điểm cắt của người dùng nằm khoảng 0.05s trước khi giọng vào. Đặt mọi điểm đầu và cuối bằng `onset.py` (âm lượng bước 0.05s), không theo mốc Whisper.
- Tách đoạn tại chỗ chuyển câu mà không cắt bỏ (5.25s cho lúc lộ tên máy, 23.5s ở "tư vấn"), để mỗi cụm có phụ đề và shot riêng.
- Đổi transition ra khỏi hook từ "Kéo vào" 0.5s sang "Hút vào" 0.97s (đã có trong `tpl.json`).
- Tách phụ đề đầu 8 từ thành "nếu như bạn đang cần" và "một chiếc MacBook". Phụ đề của hook phải ngắn, 3–5 từ.
- Biến bản sao tách nền của hook thành compound clip có "Tách nền" và hiện ra bằng một đường mask mềm quét chéo trong 0.68s. Thêm hiệu ứng mặt "Ý tưởng hay 1" cho 2.9s đầu.

**Chữ**
- VL-Aston-Script-Regular làm điểm nhấn, toàn màu trắng: chữ hoa đầu của một từ viết tay, phần còn lại Product Sans ("M"ạnh, "N"hỏ gọn, "T"riệu, "N"am "K"hánh), hoặc cả một từ mềm viết tay ("thiết kế", "Macbook" xếp trên "AIR M4"). Dùng `accent("Nam Khánh")` trong plan, hoặc một run có trường thứ ba `("Macbook\n", 10, "S")`.
- Chữ mềm viết hoa đầu câu, bỏ từ đệm khỏi tiêu đề: "vừa MẠNH" thành "Mạnh", "vừa NHỎ GỌN" thành "Nhỏ gọn", "chỉ cần trả trước 10 TRIỆU" thành "trả trước" ở lớp riêng, rồi "10 Triệu" (10 cỡ 13, Triệu cỡ 9). "NAM KHÁNH" thành "Nam Khánh".
- Trên V11.05 (đã thay thế: SFU Futura dùng lại từ 2026-12-05) Product Sans Bold thay SFU Futura ở MỎNG NHẸ, HIỆU NĂNG MẠNH MẼ, mọi chữ trong viên kính và 12 THÁNG. Lượt thứ hai thay tiếp ở INBOX NGAY!!!, BỀN BỈ và chữ bị gạch QUẠT TẢN NHIỆT. Chỉ phần thân của "Nhỏ gọn" giữ Futura, sau chữ "N" viết tay. Chữ hoa vẫn giữ hoa.
- Tên máy: "Macbook" viết tay trên "AIR M4" Product Sans, giãn dòng -0.4, scale 2.44, không có ảnh phía sau.

**Đồ hoạ**
- Ẩn thẻ kính và bốn dòng của nó, thay bằng mỗi cụm lời hứa một phụ đề riêng. Ẩn cả túi tiền. Giữ bốn viên kính.
- Lượt đầu cắt logo chỉ còn ở hook (0–7.47s); lượt hai đặt lại cho cả video. Giữ cả độ dài.

**Âm thanh**
- Nhạc tăng từ 0.14 lên 0.24, một đoạn liền từ giây 1.27 của bản nhạc tới hết. `music()` giờ mặc định 0.24.
- Tách giọng ("Giọng hát") như dự kiến, và gom vài phần thành compound clip (tên máy ở hook với bản tách nền, shot thiết kế với A-roll, giá với hai shot).

**Footage**
- Thay shot xanh trời kết bài của skill (IMG_0405, độ nét 42) bằng một video mở hộp trên Instagram cùng màu (renzsadiwa). Đó là lựa chọn của người dùng; chưa rõ giấy phép.
- Yêu cầu thay các shot cửa hàng ở 22.05–30.18s vì rung và mềm: IMG_7171, IMG_6518, IMG_6516, IMG_7488, rung 3–13 px mỗi 0.1s ở 540 px và độ nét 320–960. Xem số rung và độ nét trong `broll/quality.json` (bước tiền xử lý đã đo) trước khi chọn. Ưu tiên shot rung dưới 1 (chân máy), như `Tháng 10/KH/` và các clip 4K chân máy của chính project, và kiểm tra đúng đoạn sẽ dùng, vì một clip có thể ổn ở đoạn này và rung ở đoạn khác.
- Trong bốn shot thay, người dùng giữ ba shot chân máy (KH/IMG_8307, IMG_7028 ở giây 4, KH/IMG_7484(1)) và đổi shot đầu — shot 4K một người xếp hộp MacBook — sang IMG_6518 ở 2.7–4.1s: nhân viên đang giải thích cho khách, rung khoảng 0.5–3. Với câu "tại Nam Khánh thì anh chị sẽ được" họ muốn nhân viên với khách, không phải hộp. Nội dung câu nói đứng trước; độ ổn định là bộ lọc trong số các shot thể hiện đúng nội dung.

---

## 3. Mạch video
| Thời gian | Phần | Người xem thấy |
|---|---|---|
| 0–0.10s (3 frame) | Bìa | Người nói, ảnh sản phẩm dưới logo, câu hỏi của hook và tên máy (`cover()`). Video mẫu để cảnh này ở 3.8s cuối cho người dùng tự cắt làm thumbnail; người dùng đã đổi (12/2026) sang bìa 3 frame ở đầu video như BLTK-01 để nền tảng tự lấy làm ảnh đại diện. Video vẫn kết ở CTA. |
| 0–1.8s | Hook sản phẩm | Người nói đứng trước ảnh và tên sản phẩm, trên tiếng "pokemon ball" |
| 1.8–7.3s | Câu hỏi | Người nói trên camera, zoom snap vào, một từ khoá gây sốc: "Chênh nhau / CẢ TRIỆU" kèm túi tiền |
| 7.3–33s | Câu trả lời | B-roll phủ kín, giọng nói tiếp. Danh sách trong viên kính, rồi quy trình của shop, rồi lời hứa bảo hành trong thẻ kính |
| 33–40s | Giá và CTA | Người nói quay lại sau transition sóng: hiện lại sản phẩm, "chỉ từ 18TR", "INBOX NGAY!!!" |
| 40–43.6s | Ưu đãi | Người nói trên camera, đẩy chậm |

Mạch là câu hỏi, lý do, bằng chứng, lời hứa, giá, inbox.

## 4. Cắt
- Bỏ khoảng lặng thật sát: thân bài 26s lấy từ 33s quay, 14 đoạn, có đoạn chỉ 0.43s. Khoảng hở giữa các đoạn giữ lại chủ yếu là 0.17–0.35s nguồn.
- Cảnh người nói chỉ nằm trên cùng ở hook và CTA. Thân bài không có A-roll, nên vết cắt nhảy được che.
- Shot B-roll dài 1.4–4.9s và đổi theo chủ đề, không đổi theo từng từ. Trộn cảnh cửa hàng, máy đang test, nhân viên với khách, và một đoạn quảng cáo sản phẩm chỉn chu cho khoảnh khắc cao cấp.
- Video mẫu lồng thân bài trong một compound clip. Skill giữ phẳng, vì phẳng dễ chỉnh hơn và người dùng tự gom được.

## 5. Hình ảnh
- Grade trên mọi clip: tương phản 0.12, bão hoà 0.04.
- Beauty trên mọi shot người nói: "Làm thon gọn mặt" 0.4, "Chiều rộng" 0.09, "Làm mịn" 0.2, "Thon thả" 0.16, thêm "Trắng hồng" và "Hàm". Lấy từ `beauty` trong `assets/tpl.json` (`"beauty": true` trên A-roll của plan).
- Zoom người nói: scale 1.0 lên 1.2 trong 0.22–0.38s như một cú snap ở câu mở một phần, giữ, rồi lùi ra trong khoảng 0.3s. Với câu dài, đẩy chậm: 1.0 lên 1.2 trong 2.15s, hoặc từ 1.2 xuống 1.0 trong 3.5s, 1.0 lên 1.1 trong 3.6s.
- Transition chỉ giữa các phần, gắn vào shot trước chỗ nối: "Sóng bên trái" 0.8s ra khỏi hook, "Sóng cuộn" 0.5s ra khỏi thân bài.
- Logo: `assets/el/logo.png` giữa phía trên suốt video, y 0.862, scale 0.409 (rộng 441 px).

## 6. Chữ
Mọi chữ giãn -0.05 và có bóng đen mềm từ template, alpha 0.45 (0.9 ở dòng kết).
- **Safe-Zone chữ bắt buộc:** Toàn bộ hộp chữ — kể cả **chữ trên bìa 3 frame (`cover`)** — phải nằm gọn trong **`y = 285..1620px`** (mép trên khớp khung feed 4:5 `1080x1350`, mép dưới giữ `1620px`; riêng logo `assets/el/logo.png` vẫn đặt trên cùng).
- **Nền chữ:** chỉ phụ đề có nền chữ CapCut (đen, alpha 0.4). Tiêu đề, viên kính và dòng trong thẻ tắt nền (người dùng sửa trên V10.06), dù giá trị lưu trong video mẫu đang bật.
- **Phụ đề:** SVN-Product Sans Bold, cỡ 10, scale 1, trắng, y -0.46 (cách trên 1402 px), một dòng, tối đa 10 từ, chỉ lời đã nói. Câu mà tiêu đề đã nói trên màn hình thì không có phụ đề, như các từ trong danh sách và "INBOX NGAY".
- **Từ khoá nhấn:** SFU Futura Bold viết hoa (người dùng dùng lại từ 2026-12-05), scale 2–3, ở nửa trên: y 0.4–0.5. "CẢ TRIỆU", "TRƯỚC KHI LÊN KỆ", "INBOX NGAY!!!".
- **Chữ mềm và con số:** SVN-Product Sans Bold, scale 1.8–2.3, viết hoa đầu câu hoặc trộn: "Chênh nhau", "kiểm tra kỹ", "khách hàng kiểm tra". Trộn cỡ trong một lớp cho giá: "chỉ từ" cỡ 6, "18" cỡ 10, "TR" cỡ 13.
- **Tên máy:** SFU Futura Bold, hai dòng, scale khoảng 3.1, sau lưng người nói. Lựa chọn khác là một từ viết tay trên một dòng Futura hoặc Product Sans, ví dụ `[("Macbook\n", 10, "S"), ("AIR M4", 10)]`.
- **Danh sách phụ nhỏ:** Product Sans cỡ 11, scale 1, có gạch đầu dòng, căn trái với mục hai dòng.

Animation chữ, vào trong 0.5s:
| Animation | Dùng cho |
|---|---|
| Mờ hiện ra | Từ nhẹ đầu tiên của một cặp ("Chênh nhau", "kiểm tra kỹ") |
| Chân trời hy vọng | Từ nặng đến sau nó ("CẢ TRIỆU", "TRƯỚC KHI LÊN KỆ") |
| Tiếng nhảy lên xuống | Tên máy, và chữ trong viên kính (người dùng chọn sau khi thử "Bật lên") |
| Gõ con trỏ | Dòng gõ chữ kèm tiếng bàn phím |
| Hiện sang phải | Giá |
| Rung (lặp) | Lời kêu gọi |
| Tiếp xúc bên phải, Trượt lên, Rơi hiện ra | Ba dòng của thẻ kính, mỗi dòng một kiểu |

Cặp chữ là dấu ấn: một từ nhẹ trước, rồi một từ nặng khoảng nửa giây sau, xếp chồng với một sticker bên cạnh.

## 7. Đồ hoạ
- **Sticker:** một emoji iOS cạnh từ khoá, khoảng 210 px: túi tiền cho tiền, kính lúp cho kiểm tra. Người dùng loại bộ icon 3D khác trên V10.06. Vào bằng "Thu nhỏ" hoặc "Rõ dần".
- **Ảnh sản phẩm:** chiếc điện thoại trên nền sạch, tên máy đè lên. Hiện lại ở phần giá. Người dùng cho phép tìm ảnh sản phẩm và đồ hoạ trên internet khi họ không đưa; quy tắc ở `SKILL.md` bước 2.
- **Viên kính:** khi người nói liệt kê, mỗi từ một viên kính bật đúng lúc được nói, rải trên khung, cùng biến mất. Sau khi vào, chúng nổi như bong bóng: khoảng 6 px ngang và 9 px dọc, chu kỳ 2.6s và 2s, mỗi viên lệch nhịp nhau. Người dùng yêu cầu chuyển động nổi này và yêu cầu kính sửa được.
- **Thẻ kính:** một thẻ chứa lời hứa xếp chồng, các dòng đến lần lượt, nổi như một khối.
- **Vạch gạch:** từ bị loại với vạch bút đỏ quét ngang trong 0.72s, trên tiếng bút chì. Video mẫu còn làm mờ chữ khi vạch đi qua (Mờ, 0 tới 0.25) trong compound clip; bản dựng phẳng bỏ phần mờ.
- **Kính không phải blur.** PNG không làm mờ được footage phía sau. Kính trông trong với lớp mờ xám, giúp chữ trắng vẫn đọc được trên tường trắng của shop.

## 8. Âm thanh
- Giọng: video mẫu tách giọng trong CapCut ("Giọng hát") và tắt tiếng gốc. Skill giờ làm thay bước này: `finish()` lọc ồn, làm đều giọng thành track "Giọng A-roll" ở -14.5 LUFS và tắt tiếng gốc; nhạc và SFX cũng được đưa về mức chuẩn chung (xem SKILL.md).
- SFX ở 0.56, gần như mọi lần xuất hiện, chọn theo nghĩa:

| Khoá trong `planlib.S` | Dùng cho |
|---|---|
| BALL | Cú mở sản phẩm |
| WOOSH | Chuyển phần và lần xuất hiện lớn |
| ZOOM | Âm dồn lên trước khi chuyển phần |
| POP1–POP4 | Mỗi viên kính một tiếng pop khác |
| CASH | Tiền và giá |
| SCAN | Kiểm tra và dữ liệu |
| PENCIL | Vạch gạch |
| WRONG / RIGHT | Mục bị loại / lời hứa chốt |
| TYPE | Chữ gõ |
| REMEMBER | Âm dồn dài dưới dòng lớn của thẻ |
| BELL | Lời kêu gọi |
| WHOOSH_LONG | Vút dài cho chuyển phần lớn |

- Nhạc ở 0.14 trong video mẫu, 0.24 từ lần sửa V11.05 của người dùng: "Driving Funk Rock Groove" từ giây 18.78 của bản nhạc. Video thứ hai nên chọn bản nhạc sôi, có nhịp đẩy tương tự nếu người dùng muốn đa dạng; template chỉ có bản này (`assets/music/bgm.mp3`).

## 9. Video thứ hai (V10.06), lựa chọn người dùng chưa xác nhận
- Danh sách thông số và danh sách công dụng mỗi cái có viên kính riêng. Từ ngắn bị gạch ("GIÁ") cần `over=2.0`, không thì vạch quá mảnh và ngắn. Vạch gạch giờ nằm trên chữ.
- Nhạc bắt đầu từ giây 0 của bản nhạc, vì thân bài dài hơn video mẫu.

## 10. Quy tắc câu chữ
Mọi chữ trên màn hình lấy từ lời người nói, cộng tên máy, giá và lời kêu gọi mà người nói nêu. Đây là quảng cáo có giá và lời hứa bảo hành, nên một con số sai là lỗi thật. Không bao giờ bịa số, và báo lại mọi giá và điều kiện bảo hành đã dùng.

## 11. Animation chữ lấy từ editappleui (thêm 2026-11-11)
Chép từ `editappleui/assets/tpl.json` vào thư viện của skill. Dùng theo tên trong `anim=` như trước. Chỉ là animation vào. Cách dùng là gợi ý từ appleui và từ tên gọi, chưa thử trong phong cách này, nên kiểm tra trong CapCut. Bảy animation của appleui (Mây gió, Tia sao lấp lánh, Vũ điệu thần tiên, Đập nhịp, Độ mờ thấp, Văn bản hình tròn, Rõ dần từ giữa) bị bỏ vì file hiệu ứng không có trong cache CapCut lúc trích xuất.

| Animation | Dùng cho |
|---|---|
| Nút mũi tên, Kéo để chọn | chữ trông như nút bấm hoặc lựa chọn trên giao diện |
| Phóng to hộp văn bản, Căn tỷ lệ xoay hộp, Mở bung hiện vào | chữ trong hộp, viên kính hoặc thẻ |
| Nhấn mạnh ngôi sao, Trượt sao, Tuyết rung | điểm lấp lánh cho một lợi ích |
| Đèn điện | từ bật sáng chập chờn như biển hiệu |
| Trượt xuống | từ rơi xuống từ phía trên |
