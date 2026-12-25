# Chuẩn thiết kế & kỹ thuật Motion Graphics (HyperFrames)

Tài liệu dùng chung cho mọi đoạn hoạt họa motion graphics tạo qua HyperFrames (cả chế độ **Kín màn hình** làm B-roll lẫn **Nền trong suốt** làm overlay đè lên cảnh quay).

Mục tiêu: nhìn như đội thiết kế lớn làm, không phải slide có hiệu ứng. Clip **kín màn hình** mà chỉ có ảnh cắt đứng yên trên nền gradient, chữ ở trên, chip ở dưới là **chưa đạt**, dù không sai lỗi kỹ thuật nào.

## 0. Ba lớp quyết định
Tài liệu này dùng cho mọi thương hiệu và mọi sản phẩm, nên **không quy định màu, font hay bối cảnh cụ thể**. Mỗi quyết định thuộc về một lớp:

| Lớp | Quyết định | Lấy ở đâu |
|---|---|---|
| **Cố định** | Mức chất lượng, dễ đọc, vùng an toàn, kỹ thuật, render | Tài liệu này |
| **Thương hiệu** | Màu, font, viết hoa hay thường, kiểu hộp chữ, cách chữ hiện, nhịp mạnh hay nhẹ, logo, điều cấm | Skill của khách, nhất là mục Chữ, Chuyển cảnh và Đồ hoạ chuyển động (nếu có) |
| **Nội dung** | Chất liệu, bối cảnh, hành động, góc máy, chi tiết đắt giá | Sản phẩm thật trong clip và lời đang nói |

- **Đọc skill của khách trước khi thiết kế.** Khác nhau về phong cách thì theo: yêu cầu của editor hoặc order → skill của khách → tài liệu này. Không có skill thì theo style `basic`. Các gợi ý phong cách bên dưới chỉ dùng cho chỗ skill không nói tới.
- **Không mang màu, font, bối cảnh của thương hiệu này sang thương hiệu khác**, kể cả khi thấy clip cũ trên máy. Skill chỉ cho vài màu thì cả nền, ánh sáng và hạt cũng nằm trong các màu đó cùng sắc trung tính của chúng.
- **Phân cảnh trước khi viết code:** mỗi clip ghi 1 dòng gồm góc máy và đường máy đi, bối cảnh, hành động chứng minh nội dung, chi tiết đắt giá, cách nối sang clip sau. Bám mốc từng từ của giọng đọc.
- **Không lặp khuôn:** các clip trong cùng video chung màu, font, ánh sáng nhưng phải khác nhau về góc máy, cỡ cảnh (toàn / trung / cận) và bố cục. Hai clip liền nhau không dùng cùng một góc ảnh sản phẩm.
- **Duyệt ảnh mẫu (chỉ trong Chat, khi làm từ 3 clip trở lên):** chụp mỗi clip 1–2 khung đúng cỡ bằng `hyperframes snapshot`, gửi editor xem và dừng lại chờ duyệt trước khi render, chưa đụng vào project. Bỏ qua bước này khi editor bảo làm luôn, và trong luồng tự động (order, nút Tạo hoạt họa) vì không có ai trả lời.

## 1. Hình ảnh & Chiều sâu (Look & Depth)
- **Sản phẩm thật giữ ảnh thật, thêm hình khối:** không vẽ lại sản phẩm của khách bằng 3D (dễ sai mẫu, sai màu, sai logo). Lấy khung nét nhất từ clip hoặc ảnh gốc, tách nền, rồi dựng khối theo mục 4. Dùng 3D cho phần còn lại: bối cảnh, vật thể minh hoạ, chất lỏng, hạt. Không có hình gốc của sản phẩm thì minh hoạ ý bằng số liệu, sơ đồ hoặc vật thể tượng trưng, không bịa ra sản phẩm.
- **Chất liệu phản ứng với ánh sáng đúng như thật:** xác định bề mặt trước khi dựng đèn. Bóng (men, kính, sơn, kim loại) có phản chiếu gọn và viền sáng; nhám (gạch mờ, gỗ, đá, vải, giấy, da) nổi vân dưới đèn xiên, gần như không loé; trong suốt thì khúc xạ. Ánh sáng quét qua phải **ôm theo hình khối**, không phải dải trắng thẳng chạy ngang ảnh.
- **Bối cảnh có không gian (kín màn hình, `--mode=full`):** chọn nơi hợp với công dụng của sản phẩm và ý đang nói, có lớp gần, giữa, xa đi vào phối cảnh, và **phản ứng với hành động** của chủ thể. Tự hỏi: *thay sản phẩm khác vào mà cảnh vẫn dùng được y nguyên thì bối cảnh còn chung chung*. Không khí (tia sáng, bụi, hạt phim, vignette) chỉ thêm khi hợp tông, luôn nhẹ. Giữ vùng sau chữ và sau chủ thể đủ sạch để đọc.
- **Sản phẩm đứng đúng trong cảnh:** mặt sàn, bóng đổ và phản chiếu phải khớp góc chụp của ảnh gốc (chân sản phẩm nằm phẳng trên sàn, bóng cùng hướng đèn). Ảnh chụp nghiêng hay chụp từ trên xuống thì chỉnh lại góc ảnh, nghiêng sàn theo, hoặc cắt cận để không thấy chân; không để sản phẩm như đang đổ.
- **Chi tiết minh hoạ giống vật liệu thật:** chất lỏng, khói, bụi, vết bẩn, tia lửa, mảnh vỡ có hình dạng không đều, độ trong và độ nhoè. Không thay bằng chấm tròn, đốm màu hay sao lấp lánh. Nội dung nhạy cảm hoặc gây phản cảm thì làm nhẹ đi.
- **Đúng sự thật:** không minh hoạ công dụng, thông số, số liệu mà lời nói hoặc nguồn không nêu.
- **Màu:** lấy từ skill. Skill không nói thì nền trung tính hợp bối cảnh cộng **1 màu nhấn** lấy từ logo hoặc sản phẩm, chỉ dùng cho từ khóa, số liệu và điểm cần nhìn.
- **Hộp chữ, thẻ, nhãn:** hình dạng theo skill (hộp đặc góc vuông thì giữ đặc và vuông, không đổi thành thẻ kính). Skill không nói thì chọn một kiểu hợp tông và dùng thống nhất cả video; thẻ kính mờ có viền sáng chỉ là một lựa chọn.
- **Nền trong suốt (`--mode=transparent`):**
  - `html, body` và `#root` BẮT BUỘC `background: transparent !important;`.
  - Tuyệt đối không vẽ nền đặc, vignette hay ánh sáng tràn toàn khung che mất người nói/cảnh quay.
  - Chỉ vẽ các phần tử nổi (thẻ, biểu đồ gọn, nhãn, mũi tên, vật thể, callout), tách rõ khỏi cả nền video sáng lẫn tối.

## 2. Bố cục & Chữ
- **Tối giản:** mỗi thời điểm chỉ **1 tiêu điểm chính** (vật thể, biểu đồ, bảng so sánh hoặc con số lớn), **1 tiêu đề ngắn** (1–2 tầng) và **tối đa 2 nhãn phụ**. Không viết đoạn văn dài. Tiêu điểm không bắt buộc ở giữa, chữ không bắt buộc ở trên: đặt theo cảnh và theo skill. Skill hoặc editor muốn không chữ thì để hình tự kể.
- **Font:** đúng font của skill, chép file từ `assets/shared/fonts` vào thư mục project rồi khai báo `@font-face`; theo các lưu ý lỗi ký tự ghi trong skill. Skill không nêu font thì dùng font của style `basic`. Luôn soi dấu tiếng Việt trên ảnh chụp.
- **Dễ đọc:** đủ tương phản trên mọi khung hình khi máy quay di chuyển, đọc được trên điện thoại, chữ đứng yên đủ lâu để đọc hết.
- **Vùng an toàn cho chữ và chi tiết chính** (skill yêu cầu hẹp hơn, ví dụ vùng 4:5, thì theo skill):
  - Dọc 9:16: cách mép trên `14%`, dưới `18%` (tránh phụ đề), phải `12%` (tránh cột nút TikTok/Reels), trái `8%`.
  - Khung khác (16:9, 1:1, 4:5): cách mọi mép ít nhất `6%`, chừa `15%` dưới nếu video có phụ đề.

## 3. Chuyển động (Motion Rules)
- **Cường độ theo skill và nội dung:** quảng cáo cắt nhanh thì dứt khoát, có độ nảy; kể chuyện, kỷ niệm, cao cấp thì chậm, êm, không nảy, không loé. Các con số dưới đây là mốc cho quảng cáo, chỉnh theo tông.
- **Máy quay luôn di chuyển (kín màn hình):** trôi, xoay, trượt hoặc bay vào theo đường cong mượt suốt clip, để lớp gần và lớp xa lệch nhau rõ. Phóng to ảnh phẳng 2–5% **không tính** là chuyển động máy. Nền trong suốt thì không lia máy, chỉ cho vật thể trôi nhẹ.
- **Có diễn biến tới tận cuối:** chia clip thành các nhịp theo lời nói (nêu → chứng minh → kết quả). Không để quá khoảng `0.8s` mà chỉ còn máy trôi; kết quả phải là một hình đáng xem chứ không phải khung chờ hết giờ.
- **1 chi tiết đắt giá cho mỗi clip:** tự nghĩ từ chính đặc điểm của sản phẩm hoặc câu đang nói, không lặp giữa các clip. Cách tìm: *điều gì chỉ sản phẩm này làm được, và nhìn thấy nó bằng cách nào?* Ví dụ để hiểu mức độ, không chép lại: các chốt khoá lần lượt sập vào thân cửa; đế giày nén xuống rồi bật lại; ảnh cũ xếp thành con đường theo năm.
- **Nối cảnh:** hai clip liền nhau phải nối bằng một lý do nhìn thấy được, chọn theo skill và nội dung: máy lao tới rồi mở ra cảnh sau, vật thể che ngang khung, hình dạng giống nhau khớp vào nhau, vệt sáng, hoà mờ, hoặc cắt thẳng đúng nhịp. Không dùng một kiểu cho mọi điểm nối. Clip đứng giữa các cảnh quay thật thì vào và ra gọn để ghép được với cả hai phía.
- **Đường chuyển động:** CẤM `ease: "none"` (linear) cho các chuyển động vào/ra/tương tác; dùng curve mượt (`power3.out`, `expo.out`, `sine.inOut`) hoặc có độ nảy khi hợp tông (`back.out(1.3)`).
- **Chữ hiện:** theo cách skill quy định, làm lại bằng GSAP cho gần giống. Skill không nói thì trượt nhẹ lên từ trạng thái mờ, lệch nhịp theo chữ cái hoặc theo từ.
- **Phần tử đang giữ** vẫn sống: **trôi nổi chậm (ambient float/drift)** hoặc ánh sáng lướt nhẹ, không đứng chết. Hộp chữ thì giữ yên khi người xem đang đọc.
- **Chứng minh nội dung bằng hành động**, chọn cách hợp ý đang nói: sản phẩm tự hoạt động, tháo lớp cho thấy bên trong, so sánh trước/sau hoặc hai bên, số chạy tăng dần (`count-up`) khi có số liệu, đường kẻ và biểu đồ tự vẽ vào, con trỏ hoặc ngón tay thao tác khi nói về giao diện.
- **Nhịp vào / ra theo độ dài clip:** vào khoảng 15% (tối đa `0.8s`), ra khoảng 8% (tối đa `0.4s`), phần giữa dành cho nội dung. Clip dưới `2s` thì vào cảnh khi hành động đã bắt đầu.
- Hiệu ứng ánh sáng khi chuyển cảnh vẽ bằng `radial-gradient` / hình elip mềm, **không dùng CSS `filter: brightness(...)`** vì làm lệch màu vùng highlight.

## 4. Kỹ thuật HyperFrames v0.10 & 3D
- **Cấu trúc bắt buộc của `index.html`:**
  - Wrapper gốc lấy đúng kích thước canvas của video (dọc 1080x1920, ngang 1920x1080…), không mặc định khung dọc:
    `<div id="root" data-composition-id="root" data-width="<rong>" data-height="<cao>" data-fps="30" data-duration="<giay>">...</div>`
  - Dùng GSAP (`https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js`) với `const tl = gsap.timeline({ paused: true });` và đăng ký `window.__timelines = window.__timelines || {}; window.__timelines["root"] = tl;`.
  - **CẤM** dùng CSS `@keyframes`, `transition` tự chạy, `setInterval`, hay `requestAnimationFrame` độc lập vì HyperFrames seek từng frame theo `tl`.
  - Không thêm âm thanh (clip ghép vào timeline đã có giọng đọc và nhạc nền).
- **3D bằng Three.js (mặc định cho clip kín màn hình có sản phẩm hoặc vật thể; clip chỉ có chữ, số liệu, ảnh kỷ niệm thì HTML/CSS với `perspective` nhiều lớp là đủ):**
  - Dùng bản script thường `https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js` (tải về cạnh `index.html`), không dùng ES module. Tạo renderer với `preserveDrawingBuffer: true`. WebGL nằm dưới, chữ và hộp chữ là HTML/CSS nằm trên.
  - **Chọn cách dựng khối theo hình dạng sản phẩm:**
    - *Phẳng hoặc hình hộp* (điện thoại, tấm gạch, hộp, tranh, sách): nắn phẳng từng mặt từ ảnh rồi dán lên hộp 3D đúng tỉ lệ; xoay được góc rộng.
    - *Cong, phức tạp* (đồ sứ, tay nắm, giày, máy móc): dựng khối nổi từ ảnh như dưới.
    - *Người*: chỉ tách lớp và cho lệch nhẹ theo chiều sâu, không làm khối nổi, không biến dạng mặt.
  - **Khối nổi từ ảnh:** từ ảnh đã tách nền, dùng Python/OpenCV tạo ảnh độ cao (chỗ lõm, mép bo) và ảnh pháp tuyến; đặt ảnh lên `PlaneGeometry` chia lưới dày rồi đẩy đỉnh theo độ cao. Shader giữ màu ảnh gốc, cộng phản chiếu đèn tính theo pháp tuyến. Muốn có bề dày thì xếp khoảng 25 lớp hình bóng phía dưới, khoét các chỗ lõm. Góc máy lệch không quá khoảng 30–40° để ảnh không bị kéo giãn.
  - **Khi có nước / chất lỏng trên bề mặt sản phẩm:** tính ngay trong shader của bề mặt sản phẩm (lệch toạ độ ảnh để khúc xạ, pháp tuyến từ nhiễu theo hướng dòng chảy, bọt ở mép).
  - Bán kính, góc, khoảng cách dùng cho hoa văn phải tính bằng công thức; đọc từ ảnh 8 bit sẽ ra sọc bậc thang.
  - **Tải ảnh:** đặt `<img>` trong khối `display:none` và chỉ vẽ lần đầu sau sự kiện `load`. Không ép cỡ `<img>` bằng CSS: Three.js lấy nhầm cỡ đó và vật thể biến mất, chỉ báo `glTexSubImage2D ... Offset overflows` trong `check`.
  - Chấm, vân nhỏ khử răng cưa theo cỡ pixel (khoảng cách × góc một pixel). Trong shader luôn `clamp` tích vô hướng trước khi `pow`.
  - Render ở đúng kích thước canvas video, không tự tăng lên 4K trừ khi được yêu cầu rõ. Máy yếu hoặc render quá giờ thì giảm số lớp, số hạt và số tầng nhiễu trước, giữ lại chuyển động máy và ánh sáng.
  - **Bắt buộc đồng bộ thời gian theo GSAP:** tạo biến thời gian được GSAP điều khiển:
    ```js
    const state = { t: 0 };
    renderScene(0);
    tl.to(state, { t: DURATION, duration: DURATION, ease: 'none', onUpdate: () => renderScene(state.t) }, 0);
    ```
    (`ease: 'none'` ở đây chỉ là đồng hồ; đường máy và vật thể bên trong vẫn phải mượt.)
    Hàm `renderScene(t)` phải hoàn toàn tất định (deterministic theo `t`, không cộng dồn delta giữa các frame) để seek tới bất kỳ frame nào cũng cho ra đúng hình.
  - Nếu làm bloom/glow trên canvas, chạy blur trên canvas thu nhỏ (downscaled canvas) rồi vẽ phủ lại để giữ tốc độ render.
  - Nếu viết shader cho họa tiết chấm nhỏ hoặc vòng mảnh, tránh dùng screen-space derivatives (`dFdx`/`dFdy`) gây nhiễu; ưu tiên anti-alias theo kích thước pixel hoặc hình học đường cong sạch.

## 5. Lệnh render & kiểm tra
- **Tự soát trước khi render:** `hyperframes snapshot <project_dir> --at <giây,...>` ở lúc rối nhất, ngay trước và sau mỗi điểm cắt; mở ảnh ra xem. Làm lại nếu: chuỗi khung nhìn như một ảnh đứng yên, các clip giống khuôn nhau, chữ hoặc hộp chữ ra ngoài safe-zone hay che mất chi tiết đang nói tới, sai màu/font/kiểu hộp của skill, sản phẩm nghiêng lệch so với sàn, đoạn cuối không còn diễn biến, có đường cắt hoặc sọc lạ.
- **Kín màn hình (`.mp4`):**
  `node "<hyperframes-render.mjs>" "<project_dir>" "<output.mp4>" --mode=full --fps=30`
- **Nền trong suốt (`.webm`):**
  `node "<hyperframes-render.mjs>" "<project_dir>" "<output.webm>" --mode=transparent --fps=30`
- Script đã tự chạy `hyperframes check` và `--workers 1` (tránh nháy sáng giữa các frame).
- **Khi gắn clip nền trong suốt trực tiếp vào CapCut Desktop (từ Chat):** CapCut Desktop không giữ alpha của VP9 `.webm`, nên đổi sang ProRes 4444 `.mov` trước khi `add`:
  `ffmpeg -y -c:v libvpx-vp9 -i "<output.webm>" -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le "<output.mov>"`
  (Trong trình chỉnh sửa web / `plan.json`, dùng thẳng `.webm` kèm `"transparent": true`, server sẽ tự chuyển sang `.mov` khi xuất CapCut.)
- Luôn kiểm tra file xuất bằng `ffprobe` (hoặc đảm bảo script render thoát mã 0) trước khi đưa vào video.
