# Chuẩn thiết kế & kỹ thuật Motion Graphics (HyperFrames)

Tài liệu dùng chung cho mọi đoạn hoạt họa motion graphics tạo qua HyperFrames (cả chế độ **Kín màn hình** làm B-roll lẫn **Nền trong suốt** làm overlay đè lên cảnh quay).

## 1. Thẩm mỹ & Chiều sâu (Look & Depth)
- **Có chiều sâu vật lý, không làm đồ hoạ phẳng kiểu slide/icon bẹt:** dùng thẻ kính mờ (glassmorphism: nền bán trong suốt, viền sáng mảnh, `rim light` ở cạnh trên/trái, bóng đổ tiếp xúc dưới chân vật thể, ánh sáng nội nhẹ) hoặc bề mặt bóng/kim loại có highlight studio dịu.
- **Bảng màu tiết chế:** nền và bề mặt giữ tông trung tính (tối sâu navy/than hoặc sáng tinh khiết khớp bối cảnh/style video), chỉ dùng **1 màu nhấn thương hiệu** (brand accent) để phát sáng và nhấn đúng từ khóa/số liệu quan trọng.
- **Kín màn hình (`--mode=full`):** tạo không gian có không khí nhẹ (luồng sáng dịu từ trên, vài hạt bụi/bokeh trôi chậm có độ sâu, lưới chấm hoặc đường sóng nền cực mảnh, vignette rất nhẹ) nhưng giữ mặt nền sạch để chủ thể nổi bật.
- **Nền trong suốt (`--mode=transparent`):**
  - `html, body` và `#root` BẮT BUỘC `background: transparent !important;`.
  - Tuyệt đối không vẽ nền đặc, vignette hay ánh sáng tràn toàn khung che mất người nói/cảnh quay.
  - Chỉ vẽ các phần tử nổi (thẻ kính, biểu đồ gọn, nhãn, mũi tên, vật thể, callout) có viền sáng và bóng đổ rõ để tách hẳn khỏi cả nền video sáng lẫn tối.

## 2. Bố cục & Chữ (Typography & Minimalism)
- **Tối giản tuyệt đối:** mỗi clip chỉ **1 tiêu điểm chính** ở trung tâm (vật thể, biểu đồ, bảng so sánh hoặc con số lớn), **1 dòng tiêu đề ngắn phía trên** và **tối đa 2 chip/nhãn phụ**. Không viết đoạn văn dài.
- **Phân cấp chữ rõ:**
  - Tiêu đề dùng display sans đậm, có thể phủ gradient bạc/trắng (`linear-gradient`) và tô màu nhấn đúng vào từ khóa quan trọng.
  - Nhãn UI/chip dùng sans-serif sắc nét, kích thước dễ đọc trên điện thoại.
  - Tiếng Việt chuẩn dấu: dùng font hỗ trợ tiếng Việt tốt (`Be Vietnam Pro`, `Inter`, `Montserrat` qua Google Fonts hoặc chép file `.ttf`/`.otf` từ `assets/shared/fonts` vào thư mục project rồi khai báo `@font-face`).
- **Safe-Zone (video dọc 9:16):** giữ toàn bộ chữ và chi tiết chính cách mép trên ít nhất `14%`, mép dưới `18%` (tránh phụ đề), cạnh phải `12%` (tránh cột nút TikTok/Reels) và cạnh trái `8%`.

## 3. Quy tắc chuyển động (Motion Rules)
- **Luôn có chuyển động nhưng không rối:** CẤM `ease: "none"` (linear) cho các chuyển động vào/ra/tương tác. Luôn dùng curve mượt hoặc có độ nảy vật lý (`power3.out`, `expo.out`, `back.out(1.3)`).
- **Chữ xuất hiện tinh tế:** trượt nhẹ lên từ trạng thái mờ (`y: 18 → 0`, `opacity: 0 → 1`, `filter: blur(8px) → blur(0px)`), chạy lệch nhịp (stagger) từng chữ cái cho tiêu đề lớn/số và từng từ cho dòng ngắn.
- **Thẻ & widget sống động:** nảy vào có overshoot nhẹ (`scale: 0.92 → 1.02 → 1`), sau đó **trôi nổi chậm (ambient float/drift)** liên tục trong suốt đoạn giữ để khung hình không bao giờ "chết".
- **Chứng minh nội dung bằng tương tác:**
  - Số liệu luôn chạy tăng dần (`count-up` qua object trung gian trong GSAP).
  - Đường kẻ, viền, biểu đồ tự vẽ vào (`stroke-dashoffset` / `scaleY`).
  - Khi phù hợp, cho con trỏ di chuyển theo đường cong mềm đến thẻ/nút kèm phản hồi: hover glow, ấn nút nhẹ, gợn sóng (ripple) hoặc đổi trạng thái.
- **Nhịp vào / giữ / ra rõ ràng** trong đúng `duration` giây: vào ~`0.5–0.9s`, giữ + chuyển động sống ở giữa, thoát gọn ~`0.35–0.5s` (nếu có chuyển cảnh ánh sáng, vẽ vệt sáng từ `radial-gradient` / hình elip mềm, **không dùng CSS `filter: brightness(...)`** vì làm lệch màu vùng highlight).
- **1 chi tiết đắt giá cho mỗi clip:** thêm một điểm nhấn tinh tế khớp nội dung (vệt sáng quét qua bề mặt kính, gợn sóng lan tỏa khi số liệu chốt, vòng quỹ đạo xoay nhẹ, hoặc vật thể hơi nghiêng theo góc nhìn).

## 4. Kỹ thuật HyperFrames v0.10 & 3D/Canvas nhẹ
- **Cấu trúc bắt buộc của `index.html`:**
  - Wrapper gốc đúng kích thước canvas:
    `<div id="root" data-composition-id="root" data-width="1080" data-height="1920" data-fps="30" data-duration="<giay>">...</div>`
  - Dùng GSAP (`https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js`) với `const tl = gsap.timeline({ paused: true });` và đăng ký `window.__timelines = window.__timelines || {}; window.__timelines["root"] = tl;`.
  - **CẤM** dùng CSS `@keyframes`, `transition` tự chạy, `setInterval`, hay `requestAnimationFrame` độc lập vì HyperFrames seek từng frame theo `tl`.
  - Không thêm âm thanh (clip ghép vào timeline đã có giọng đọc và nhạc nền).
- **Khi yêu cầu có vật thể 3D / ánh sáng / hạt (Canvas 2D / WebGL / Three.js):**
  - Giữ nhẹ để render ổn định trong thời gian ngắn trên headless browser (kể cả software rendering, ở đúng kích thước canvas video — không tự tăng lên 4K trừ khi được yêu cầu rõ).
  - **Bắt buộc đồng bộ thời gian theo GSAP:** tạo biến thời gian được GSAP điều khiển:
    ```js
    const state = { t: 0 };
    renderScene(0);
    tl.to(state, { t: DURATION, duration: DURATION, ease: 'none', onUpdate: () => renderScene(state.t) }, 0);
    ```
    Hàm `renderScene(t)` phải hoàn toàn tất định (deterministic theo `t`, không cộng dồn delta giữa các frame) để seek tới bất kỳ frame nào cũng cho ra đúng hình.
  - Nếu làm bloom/glow trên canvas, chạy blur trên canvas thu nhỏ (downscaled canvas) rồi vẽ phủ lại để giữ tốc độ render.
  - Nếu viết shader cho họa tiết chấm nhỏ hoặc vòng mảnh, tránh dùng screen-space derivatives (`dFdx`/`dFdy`) gây nhiễu; ưu tiên anti-alias theo kích thước pixel hoặc hình học đường cong sạch.

## 5. Lệnh render & kiểm tra
- **Kín màn hình (`.mp4`):**
  `node "<hyperframes-render.mjs>" "<project_dir>" "<output.mp4>" --mode=full --fps=30`
- **Nền trong suốt (`.webm`):**
  `node "<hyperframes-render.mjs>" "<project_dir>" "<output.webm>" --mode=transparent --fps=30`
- Script đã tự chạy `hyperframes check` và `--workers 1` (tránh nháy sáng giữa các frame).
- **Khi gắn clip nền trong suốt trực tiếp vào CapCut Desktop (từ Chat):** CapCut Desktop không giữ alpha của VP9 `.webm`, nên đổi sang ProRes 4444 `.mov` trước khi `add`:
  `ffmpeg -y -c:v libvpx-vp9 -i "<output.webm>" -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le "<output.mov>"`
  (Trong trình chỉnh sửa web / `plan.json`, dùng thẳng `.webm` kèm `"transparent": true`, server sẽ tự chuyển sang `.mov` khi xuất CapCut.)
- Luôn kiểm tra file xuất bằng `ffprobe` (hoặc đảm bảo script render thoát mã 0) trước khi đưa vào video.
