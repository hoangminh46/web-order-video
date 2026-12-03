# Kế hoạch: hệ thống dựng video độc lập, không phụ thuộc CapCut

> Bản 2 (2026-12-03), viết lại theo yêu cầu của quản lý. Bản 1 coi CapCut là chính và MP4 là phụ; bản này đảo ngược lại.
> Những chỗ còn cần chốt nằm ở **mục 9**.

## 1. Tóm tắt

- Người dùng **làm, xem, sửa và xuất video hoàn chỉnh ngay trên web**, không cần CapCut.
- Hệ thống chạy ổn định trên **cả Windows và Mac**.
- Mình **sửa tiếp hệ thống hiện tại**, không chuyển sang video-shotcraft. Chỉ lấy chọn lọc một số phần của họ: khung trình chỉnh sửa, hiệu ứng, cách kiểm thử.
- Bộ render bằng Remotion đã làm thử xong (giai đoạn 0) và chạy tốt: video 36 giây render trong khoảng 80 giây.
- CapCut chỉ còn là một tuỳ chọn "xuất thêm", mặc định tắt.

## 2. Mục tiêu

1. **Làm video:** agent dựng video từ source như hiện nay.
2. **Xem:** xem trước trực tiếp trên web, bấm play là xem được, không phải chờ render.
3. **Sửa:** sửa trên web theo hai cách:
   - nhờ agent sửa qua chat, như hiện nay;
   - tự sửa tay: chữ, màu, vị trí, cảnh, chuyển cảnh, nhạc…
4. **Xuất:** bấm nút để nhận file MP4 1080x1920 hoàn chỉnh.
5. **Ổn định:** cài và chạy được trên Windows và Mac; có kiểm thử tự động cho cả hai.

## 3. Hiện trạng: phần nào đang phụ thuộc CapCut

| Phần | Đang phụ thuộc CapCut thế nào | Hướng xử lý |
|---|---|---|
| Thành phẩm | Thành phẩm chính là project CapCut; `demo.mp4` chỉ là bản nháp | MP4 do hệ thống render là thành phẩm chính |
| Hiệu ứng | Tên và thông số lấy từ CapCut (`tpl.json`: Mini Zoom, Glare II…) | Thư viện hiệu ứng riêng (giai đoạn 1) |
| Chỉnh sửa | Muốn sửa tay phải mở CapCut | Trình chỉnh sửa trên web (giai đoạn 3–4) |
| Học style mới | Học từ project CapCut mẫu (`learn-capcut.py`) | Ngoài phạm vi kế hoạch này: anh làm style thủ công; phần học style giữ nguyên, không sửa |
| Cài đặt | `config.js` tìm thư mục project CapCut trên máy | Chuyển thành tuỳ chọn, không có CapCut vẫn chạy bình thường |

**Phần không phụ thuộc CapCut, giữ nguyên:**
- tài khoản, order, phiên bản, kho source;
- tiền xử lý: Whisper, lập chỉ mục B-roll, xử lý giọng;
- agent và các skill bltk-style1/2;
- `plan.json`.

## 4. Sau khi làm xong

```
                         ┌── Agent (chat) ────┐
                         │                    ▼
 source ─> tiền xử lý ─> │              plan.json  ◄── Trình chỉnh sửa trên web
                         │           (bản dựng gốc)        (người dùng sửa tay)
                         │                    │
                         │      ┌─────────────┼──────────────────┐
                         │      ▼             ▼                  ▼
                         │  Xem trước     Render MP4       Xuất CapCut
                         │  (Player,      (khi bấm nút,    (tuỳ chọn,
                         │  trên web)     hàng đợi)        mặc định tắt)
```

- **`plan.json` là bản dựng gốc duy nhất.** Agent và trình chỉnh sửa cùng đọc và ghi vào nó. Đường dẫn `capcut/plan.json` giữ nguyên để các order cũ vẫn mở được.
- **Xem trước** chạy trong trình duyệt của người dùng nên server không tốn gì.
- **Render MP4** chạy trên server khi người dùng bấm nút, qua hàng đợi.

## 5. Các giai đoạn

Mỗi giai đoạn kết thúc bằng một kết quả xem được. Em dừng chờ anh duyệt rồi mới làm tiếp.
Khối lượng ghi là tương đối: **nhỏ / vừa / lớn**.

### Giai đoạn 0: làm thử bộ render. ✅ Đã xong

**Đã làm:**
- `app/renderer/` (Remotion 4.0.548) đọc thẳng `plan.json`.
- Lệnh chạy: `node app/renderer/render.mjs <plan.json> <out.mp4>`.
- Đủ phần cốt lõi:
  - video: cắt, tốc độ, keyframe;
  - logo;
  - chữ: font, nhiều màu trong một dòng, viền, bóng, pill, nghiêng;
  - color grade.
- Âm thanh dùng lại bộ trộn và chuẩn hoá -14 LUFS sẵn có.

**Số đo trên máy dev** (12 nhân CPU, render dùng 6):

| Order | Độ dài | Thời gian render | File |
|---|---|---|---|
| 30 | 20,7 giây | 69 giây | 32 MB, 1080x1920, 12 Mbps |
| 27 | 36 giây | khoảng 80 giây | 55 MB |

Ước tính video 90 giây mất 3–4 phút.

**Phát hiện:** bộ làm nét chạy trong trình duyệt khiến render chậm gấp 6 lần. Em đã chuyển nó sang ffmpeg.

### Giai đoạn 1: thư viện hiệu ứng riêng. Khối lượng: vừa. ✅ Đã xong, chờ anh duyệt

**Kết quả (2026-12-03):**
- **Tên hiệu ứng riêng** trong `app/renderer/src/registry.ts`:
  - 9 animation chữ, 4 animation lặp, 13 chuyển cảnh.
  - Tên CapCut cũ (Mini Zoom, Glare II…) và một số tên CapCut tiếng Việt vẫn chạy nhờ bảng đổi tên.
  - Mỗi hiệu ứng ghi sẵn hiệu ứng CapCut thay thế, để dùng ở giai đoạn 4.
- **Chuyển cảnh vẽ cả hai cảnh cùng lúc:** cảnh cũ chạy tiếp và cảnh mới vào sớm, mỗi bên nửa thời gian chuyển cảnh. Nhờ vậy có được lật, xé góc, vòng tròn mở, vạch so sánh…
  - Chuyển cảnh đặt trên một B-roll mà lúc kết thúc bị cảnh khác che thì bị bỏ qua.
- **Animation theo từng chữ cái:** rơi từng chữ, máy chữ, phóng từng chữ, karaoke.
- **Hiệu ứng mới cho video:**
  - `freeze`: dừng hình.
  - `punch`: zoom giật.
- **Color grade** đủ các thông số của cả 2 style: brightness, contrast, saturation, temperature, shadow, black, sharpen, clear.
- **Beauty bản xấp xỉ:** làm mịn giữ cạnh rồi trộn lên hình, cộng thêm chút sáng. Lấy mức từ `tpl.json` của skill.
- **Xử lý trước bằng ffmpeg** (beauty, clear, sharpen) và lưu đệm ở `work/render_cache` của order. Lần đầu mất khoảng 50 giây, các lần sau dùng lại.
- **Tên hiệu ứng không có trong thư viện:** vẫn render (dùng mờ dần hoặc tối nhẹ thay thế) và in `[WARN]`.
- **Video giới thiệu đủ hiệu ứng:** `npm run showcase -- <plan.json> <out.json>` tạo plan, rồi render bằng `render.mjs`.
- **Kiểm thử:**
  - 5 test logic.
  - 1 test render so ảnh (SSIM ≥ 0.95) dùng video giả tạo bằng ffmpeg.
  - Kiểm tra kiểu TypeScript.
  - 82 test cũ của app vẫn đạt.
- **CI** `.github/workflows/ci.yml`: Windows chạy mỗi lần đẩy code và mỗi pull request, Mac chỉ khi gộp vào `main`. **Chưa chạy lần nào**, vì chưa đẩy code lên GitHub.
- **Bộ cài** (`setup.ps1`, `Cai-dat.command`) cài thêm bộ render và tải Chromium.
- **Tốc độ:** order 30 (20,7 giây) render khoảng 54 giây, cộng 49 giây xử lý trước ở lần đầu.

**Chưa làm hoặc còn hạn chế:**
- Chưa thử với một plan bltk-style2 thật. Các thông số grade riêng của style2 (shadow, black, clear) mới chỉ được kiểm tra bằng ảnh test.
- Karaoke tô màu theo độ dài dòng chữ, chưa theo thời điểm từng từ, vì plan chưa có mốc thời gian của từng từ.
- Clip không còn hình trước điểm cắt thì cảnh mới vào sớm hơn một chút, thay vì dừng hình.
- Kéo dài hai cảnh khi chuyển cảnh có thể lộ vài khung hình ngoài đoạn đã chọn. Với độ dài chuyển cảnh đang dùng (0,4–0,9 giây) thì không đáng kể.

**Kế hoạch ban đầu của giai đoạn 1:**

1. **Đặt tên hiệu ứng theo cách của mình**, không phụ thuộc CapCut. Plan cũ dùng tên CapCut (Mini Zoom, Glare II…) vẫn chạy nhờ một bảng đổi tên.
2. **Viết đủ hiệu ứng cho bltk-style1 và bltk-style2:**
   - 6 animation chữ;
   - 9 chuyển cảnh;
   - color grade;
   - beauty bản xấp xỉ (làm mịn nhẹ, chỉnh sáng).

   Tiêu chí là **đẹp và đúng style**, không cần giống CapCut từng khung hình.
3. **Thêm hiệu ứng lấy từ video-shotcraft:**
   - Chuyển cảnh: circle-iris, light-leak, glitch, whip-brake
   - Chữ: karaoke fill (phụ đề tô màu theo lời), blur-slide, letter-drop
   - Nhịp: punch-in, freeze-frame có chú thích
4. **Hiệu ứng lạ** (ví dụ từ skill mới học): bản MP4 dùng hiệu ứng mờ dần thay thế và báo trong báo cáo, không làm hỏng việc xuất.
5. **Có một trang xem mẫu từng hiệu ứng** để anh và người dùng chọn. Ảnh mẫu dùng luôn làm bộ kiểm thử tự động: render lại rồi so ảnh.

### Giai đoạn 2: xem trước và xuất MP4 trên web. Khối lượng: vừa. ✅ Đã xong, chờ anh duyệt

**Kết quả** (thử trên bản sao order 30, video 20,7 giây):

- Trang order có thêm thẻ **"Video thành phẩm"** với các nút **Xem trước**, **Xuất MP4**, thanh tiến độ, **Huỷ** và **Tải MP4**. Khi plan đổi sau lần xuất gần nhất, thẻ ghi rõ là cần xuất lại. Đang có agent chạy thì nút xuất bị khoá.
- Xem trước: mở hộp thoại, dựng trực tiếp từ plan bằng chính bộ vẽ của bản MP4. Dữ liệu sẵn sàng sau khoảng 1,3 giây, đã thử bấm phát trên trình duyệt thật và không có lỗi.
- Xuất MP4: 61 giây, ra file 1080×1920, 12 Mbps, tiếng AAC 192k, lưu thành `output/final.mp4`. Khởi động lại server thì bản đang render tự chạy lại. Huỷ thì không để lại file dở.
- Agent tự sửa hoặc làm lại order thì bản MP4 cũ được cất vào phiên bản trước, rồi mới bị xoá khỏi bản hiện tại.
- Agent làm video demo bằng `renderer/render.mjs --draft`, mất khoảng 45–50 giây. Ảnh kiểm duyệt `demo_qa_*.jpg` và dòng `Âm thanh:` vẫn như cũ. Đã xoá `render_plan_demo.py` và `calib_text.py` (công cụ đo chữ chỉ dùng cho bộ vẽ cũ).
- Test: app 85/85 (thêm 3 test hàng đợi), renderer 6/6, typecheck sạch.

**Khác so với kế hoạch / còn hạn chế:**

- Xem trước chưa dùng proxy nhẹ mà phát thẳng file gốc. Máy chủ ở mạng nội bộ nên vẫn mượt. Nếu xem qua mạng ngoài bị giật thì sẽ thêm proxy.
- Làm nét và làm mịn da chỉ hiện trong bản xem trước sau lần xuất MP4 (hoặc demo) đầu tiên, vì bước này xử lý bằng ffmpeg rồi lưu cache.
- Báo "cần xuất lại" so với lần xuất gần nhất. Nếu quay về bản cũ, thẻ có thể báo cần xuất lại dù file vẫn khớp. Báo nhầm theo hướng an toàn.
- Tiến độ nhảy theo bước 10%.
- Chính sách bảo mật của trang (CSP) nới thêm 2 điểm cho Player: cho phép style nội tuyến, và âm thanh dạng `data:`.

1. **Trang order:**
   - Khung xem trước bằng Remotion Player.
   - Nút **"Xuất MP4"**, thanh tiến độ và nút tải về.
2. **Hàng đợi render:**
   - Lưu trong database, nên server khởi động lại không mất việc.
   - Mặc định render 1 video một lúc, đổi được bằng `MAX_CONCURRENT_RENDERS`.
   - Có huỷ render, tự dọn file tạm.
3. **Phiên bản:** file MP4 đi theo phiên bản như demo hiện nay. Quay về bản cũ thì MP4 cũ cũng quay về.
4. **Video nguồn cho Player:** dùng bản proxy nhẹ đã có ở bước tiền xử lý để xem mượt; render cuối vẫn dùng file gốc. Media phát qua server có kiểm tra đăng nhập.
5. **Agent dùng Remotion:**
   - Ảnh tự kiểm duyệt (`demo_qa_*.jpg`) chụp từ Remotion, đúng hình người dùng sẽ nhận.
   - Bỏ `render_plan_demo.py`.
   - Cập nhật `SKILL.md` của bltk-style1/2 và các hướng dẫn trong `src/claude.js`, `src/skill-learner.js`.

### Giai đoạn 3: trình chỉnh sửa trên web. Khối lượng: lớn. ✅ Đã xong, chờ anh duyệt

**Kết quả:** trên trang order, thẻ "Video thành phẩm" có thêm nút **Chỉnh sửa**, mở trang `/editor.html#<mã order>`.

- **Bố cục kiểu CapCut, nền tối:**
  - bên trái là thư viện: Video, Ảnh, Chữ, Hiệu ứng chữ, Chuyển cảnh, SFX, Nhạc, Kho;
  - ở giữa là khung xem trước;
  - bên phải là bảng thuộc tính;
  - bên dưới là timeline nhiều track.
- **Đã thử trên trình duyệt thật** (bản sao order 30): mở trang mất khoảng 0,6 giây, không có lỗi console. Các thao tác đã chạy đúng:
  - cắt đầu clip A-roll: giọng cắt theo, phụ đề dồn lại;
  - kéo đổi thứ tự A-roll: giọng đi theo;
  - sửa chữ phụ đề;
  - tách clip, hoàn tác, làm lại;
  - kéo B-roll đè lên clip khác: tự sang track mới;
  - thêm SFX, thêm chữ theo mẫu có sẵn;
  - gắn chuyển cảnh, phát, lưu.
  - Plan đã sửa render ra MP4 bình thường, và track bị ẩn không xuất hiện.
- **A-roll:** cắt hai đầu, nới dài, tách, xoá, kéo đổi thứ tự và đổi tốc độ đều tự kéo theo giọng, phụ đề, chữ, B-roll và SFX.
  - Chữ đặt trên lời nào thì vẫn nằm trên lời đó.
  - Phần lời bị cắt thì chữ dồn về chỗ lời còn lại, hoặc bị bỏ nếu cả đoạn của nó bị cắt hết.
  - Logo và nhạc nền trải cả video thì tự co giãn theo độ dài mới.
  - Kiểm thử tự động: 200 chuỗi thao tác ngẫu nhiên trong bộ test thường xuyên; lúc làm em chạy thêm 18.000 chuỗi, mỗi chuỗi 10 thao tác. Các chuỗi này đã bắt được 4 lỗi, đều đã sửa.
- **Các track khác:**
  - kéo, kéo hai đầu (không vượt quá độ dài file nguồn), tách, nhân bản, xoá;
  - đổi tốc độ;
  - thay file từ thư viện;
  - ẩn track;
  - hít vào điểm cắt, đầu phát và mép clip khác (giữ Alt để tạm tắt);
  - phóng to/thu nhỏ timeline;
  - kéo chữ và ảnh ngay trên khung xem trước;
  - sửa keyframe (phóng to, vị trí, độ đậm).
- **Phím tắt:** Space, S, Delete, Ctrl+Z/Y/D/S, mũi tên.
- **Lưu:**
  - Lần lưu đầu của mỗi phiên sửa tạo một phiên bản để quay lại được.
  - Nếu agent hoặc người khác vừa đổi plan thì bị từ chối kèm lời nhắc tải lại.
  - Plan chỉ được trỏ tới file trong order, thư mục tài nguyên, skill hoặc kho source.
  - Khi agent đang chạy, trang chuyển sang chỉ xem.
  - Có nút "Xuất MP4" ngay trong trang chỉnh sửa.
- **Sửa tay rồi nhờ agent sửa tiếp:**
  - Server giữ bản plan agent làm lần trước, rồi gửi cho agent danh sách những chỗ đã sửa tay.
  - Prompt dặn agent không chạy lại `plan.py`, mà sửa thẳng `plan.json` hiện tại.
- **Sửa thêm 2 lỗi có sẵn của bộ render, phát hiện trong lúc thử:**
  - Khi B-roll phủ qua một điểm cắt A-roll, phần sau điểm cắt bị đen. Lỗi này có từ giai đoạn 1 và ảnh hưởng cả bản MP4 xuất ra.
  - Font chọn sau lần tải đầu không được tải.
- Test: app 88/88, renderer 13/13, typecheck không lỗi.

**Còn hạn chế:**

- **Chưa thử với agent thật** cho phần "sửa tay rồi nhờ agent sửa tiếp". Mới kiểm tra prompt và bản tóm tắt chỗ sửa. Cần anh thử một order thật: sửa tay, rồi gửi feedback cho agent.
- Bản xem trước trong trình chỉnh sửa:
  - phát từng âm thanh riêng, chưa chuẩn hoá -14 LUFS như bản xuất;
  - chưa có làm nét và làm mịn da;
  - không phát tiếng gốc của clip video.
- Timeline chưa có ảnh thu nhỏ và dạng sóng âm thanh.
- Chưa thử kéo thả từ thư viện bằng trình duyệt tự động; nút "+" (dùng cùng đường thêm clip) thì đã thử.
- Project CapCut chưa cập nhật theo bản sửa tay, và chưa bỏ qua track bị ẩn. Hai việc này đã làm ở giai đoạn 4.
- Một số codec (ví dụ HEVC) lấy từ kho có thể không xem trước được trên trình duyệt, dù vẫn xuất MP4 được.

**Kế hoạch ban đầu:**

Người dùng đã quen edit cơ bản (quen CapCut), nên làm **một trình chỉnh sửa kiểu CapCut, bật đủ tính năng ngay**, không chia bậc hay chia đợt.

1. **Bố cục:** khung xem trước (Remotion Player), timeline nhiều track, bảng thuộc tính khi bấm vào một clip, thư viện bên cạnh (B-roll từ kho source, hiệu ứng, chuyển cảnh, SFX, nhạc).
2. **Tính năng:**
   - **Chữ, logo:** kéo, kéo dài, cắt; sửa nội dung, màu, cỡ, font, vị trí, animation.
   - **B-roll:** kéo thả từ thư viện vào, thay cảnh, kéo hai đầu, đổi đoạn cắt trong video nguồn, đổi chuyển cảnh.
   - **A-roll:** cắt bớt hai đầu, xoá đoạn, tách đôi, kéo đổi thứ tự, đổi tốc độ. Giọng nói và phụ đề của đoạn đó **tự đi theo**, các đoạn phía sau tự dồn lại.
   - **Âm thanh:** SFX và nhạc kéo, cắt, đổi âm lượng, fade, đổi bài.
   - Tách, nhân bản, xoá clip; hít (snap) vào nhịp cắt; phóng to/thu nhỏ timeline.
   - Hoàn tác/làm lại; lưu thành phiên bản như các bản agent làm.
3. **Khung giao diện lấy từ workbench của video-shotcraft** (Apache-2.0). Phần lõi khoảng 1.600 dòng: timeline, clip, quản lý trạng thái, bảng thuộc tính, khung xem trước. Mô hình dữ liệu của họ (Project → Track → Clip) gần giống `plan.json` (tracks → items). Phần phải viết thêm:
   - đọc/ghi `plan.json`;
   - lưu lên server thay vì localStorage;
   - đăng nhập và nhiều người dùng;
   - logic A-roll kéo theo giọng và phụ đề.
4. **Trang chỉnh sửa viết bằng React** (Remotion Player là React) và mở từ trang order. Phần còn lại của web (`public/app.js`) giữ nguyên.
5. **Giữ phần người dùng đã sửa khi nhờ agent sửa tiếp.**
   - Vấn đề: hiện agent viết `plan.py` rồi sinh `plan.json`. Nếu chạy lại `plan.py`, các chỗ người dùng đã sửa tay sẽ mất.
   - Hướng em đề xuất: sau khi người dùng đã sửa tay, lượt sửa tiếp theo của agent **sửa trực tiếp trên `plan.json` hiện tại** thay vì chạy lại `plan.py`. Server báo cho agent biết những chỗ nào người dùng đã sửa, và các bước kiểm tra plan, kiểm duyệt ảnh vẫn chạy như cũ.
   - Em sẽ thử trên vài order thật trước khi chốt. Nếu không ổn thì dùng cách dự phòng: gán mã cố định cho từng thành phần và áp lại phần sửa tay sau mỗi lần agent dựng.
6. **Kiểm thử tự động riêng cho phần A-roll:** sau mỗi thao tác cắt, xoá, đổi thứ tự hay đổi tốc độ, kiểm tra giọng, phụ đề và hình vẫn khớp nhau. Đây là chỗ dễ lỗi nhất khi bật đủ tính năng ngay.

### Giai đoạn 4: CapCut thành tuỳ chọn. Khối lượng: nhỏ. ✅ Đã xong, chờ anh duyệt

**Kết quả:**

- Form tạo order có ô **"Xuất thêm project CapCut"**, mặc định tắt. Máy chủ không có CapCut thì ô bị khoá và có ghi chú giải thích.
- Order cũ đã có project CapCut được tự bật tuỳ chọn này, nên vẫn chạy như trước.
- Khi tắt:
  - agent chỉ phải làm `plan.json` (lệnh build chỉ dùng để kiểm tra), không bị nhắc làm project CapCut, không bị chạy thêm lượt vì "thiếu project";
  - server không cài gì vào CapCut, trang order không hiện thông báo CapCut.
- Order làm xong mà chưa bật vẫn bật được sau: nút **"Xuất thêm project CapCut"** trên thẻ "Video thành phẩm".
  - Server tự dựng project từ `plan.json`, không cần gọi agent.
  - Nếu plan không hợp với CapCut (ví dụ thiếu font .ttf) thì báo lỗi và giữ tuỳ chọn như cũ.
- Khi bật, mỗi lần lưu trên trình chỉnh sửa web, project CapCut được dựng lại và cài theo cơ chế an toàn cũ: đợi CapCut đóng, không ghi đè phần đã sửa tay trong CapCut. Nếu dựng lỗi, trình chỉnh sửa vẫn lưu và báo lý do.
- Khi dựng project CapCut (`capcut.mjs build`, nút xuất, lúc lưu bản sửa):
  - bỏ track bị ẩn và track rỗng;
  - hiệu ứng riêng của hệ thống được đổi sang hiệu ứng CapCut gần nhất có trong template của skill, kể cả khi template ghi tên tiếng Việt. Ví dụ: `iris` thành Delay Zoom, `whip` thành Right Flip, `slice-glitch` thành Color Glitch, `blur-slide` thành "Mờ hiện ra";
  - template không có hiệu ứng nào gần thì project CapCut bỏ hiệu ứng đó và in cảnh báo; video xuất trên web vẫn giữ;
  - tên gõ sai vẫn báo lỗi như trước.
- `capcut.mjs help` liệt kê thêm các hiệu ứng riêng của hệ thống.
- Lúc cài đặt mà không thấy CapCut, `setup.ps1` và `Cai-dat.command` chỉ ghi chú là không bắt buộc, không còn cảnh báo.
- Đã thử trên plan thật của order 30 (template bltk-style1) có gắn thêm `iris`, `whip`, `slice-glitch`, `blur-slide`, `karaoke` và một track ẩn: dựng được, chuyển cảnh ra đúng tên CapCut, track ẩn bị bỏ.
- Test: app 90/90 (thêm 2 test: order không bật CapCut và nút xuất sau; đổi hiệu ứng), renderer 13/13, typecheck sạch.

**Còn hạn chế:**

- Chưa thử giao diện form và nút xuất trên trình duyệt; phần server đã có test.
- Skill kiểu "native" (tự ghi project CapCut, không có `plan.json`) vẫn luôn làm project CapCut, vì đó là kết quả duy nhất của nó. Hiện chưa có skill nào như vậy đang cài.
- Bước tiền xử lý vẫn tạo một project CapCut nháp trong thư mục order dù tắt tuỳ chọn. Việc này vô hại, chỉ thừa vài file.

**Kế hoạch ban đầu:**

- Tuỳ chọn "Xuất thêm project CapCut" khi tạo order, **mặc định tắt**.
- Hiệu ứng nào CapCut không có thì tự đổi sang hiệu ứng gần nhất.
- Không cài CapCut thì hệ thống vẫn chạy đầy đủ.

### Làm song song từ giai đoạn 1: ổn định trên Windows và Mac

1. **Kiểm thử tự động** trên GitHub Actions, chạy cả Windows lẫn Mac: mỗi lần sửa code, tự render một video mẫu ngắn và so ảnh với bản chuẩn, cùng các test hiện có.
2. **Bộ cài** (`Cai-dat.bat`, `Cai-dat.command`, `setup.ps1`): cài thêm phần render và tải sẵn Chromium cho từng hệ điều hành, kiểm tra ffmpeg và Python.
3. **Trang "kiểm tra hệ thống"** trên web: báo thiếu gì (ffmpeg, Python, font, Chromium, dung lượng ổ đĩa) và cách sửa.
4. **Đường dẫn file:** kiểm tra mọi chỗ ghép đường dẫn chạy đúng trên cả hai hệ điều hành (dấu `\` và `/`, tên file tiếng Việt).
5. **Hiện không có máy Mac để test.** Mac chỉ được kiểm bằng GitHub Actions (máy Mac ảo, chip Apple), nên phải ghi rõ khi bàn giao: Mac mới được kiểm tự động, chưa chạy trên máy thật. Nếu repo để private, máy Mac của GitHub Actions tốn phút gấp 10 lần máy Windows (em chưa kiểm repo đang private hay public), nên chỉ chạy bộ test Mac khi gộp code vào `main`, không chạy mỗi lần đẩy code.

## 6. Lấy gì từ video-shotcraft

| Lấy | Dùng ở |
|---|---|
| Khung trình chỉnh sửa (workbench): timeline, kéo thả, quản lý trạng thái, gắn Player | Giai đoạn 3 |
| Hiệu ứng chuyển cảnh, chữ, nhịp (danh sách ở giai đoạn 1) | Giai đoạn 1 |
| Hàm chuyển động: rung tay, nảy, easing | Giai đoạn 1 |
| Cách kiểm thử render rồi so ảnh, workflow GitHub Actions | Phần ổn định Windows/Mac |

- **Giấy phép Apache-2.0:** file nào chép hoặc chuyển thể thì ghi nguồn ở đầu file, và có file `app/renderer/THIRD_PARTY.md` kèm license của họ.
- **Không lấy:** nhạc, SFX (giấy phép riêng từng file), phần xuất 剪映, phần đăng mạng xã hội.

## 7. Những gì không thay đổi

- Tài khoản, order, phiên bản, kho source.
- Tiền xử lý (Whisper, B-roll, giọng) và agent.
- Định dạng `plan.json`: chỉ thêm trường tuỳ chọn, các order cũ vẫn mở và xuất được.

## 8. Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| Trình chỉnh sửa là phần lớn nhất, bật đủ tính năng ngay nên lâu hơn mới có bản dùng được | Lấy khung có sẵn từ workbench của shotcraft; anh xem thử từng phần trong lúc làm, không đợi xong hết |
| Thao tác A-roll làm lệch tiếng với hình | Kiểm thử tự động riêng cho A-roll (giai đoạn 3, mục 6) |
| Agent ghi đè phần người dùng sửa tay | Cơ chế ở giai đoạn 3, thử trên order thật trước khi chốt |
| Render chậm hoặc làm nghẽn server dùng chung với bltk | Hàng đợi, giới hạn số video render cùng lúc, chỉ render khi bấm nút |
| Lỗi chỉ xảy ra trên Mac, mà không có máy thật để thử | Kiểm thử tự động trên máy Mac ảo của GitHub Actions; khi có người dùng Mac đầu tiên thì nhờ họ chạy thử theo danh sách kiểm tra |
| Video nguồn 4K phát giật trong trình duyệt | Dùng bản proxy nhẹ cho xem trước |
| Remotion cần license nếu công ty trên 3 người | Công ty hiện có 2 người nên miễn phí. Khi tuyển thêm cần xem lại |

## 9. Quyết định

**Đã chốt:**
1. Sửa tiếp hệ thống hiện tại, không chuyển sang video-shotcraft.
2. Dùng Remotion. Công ty 2 người nên miễn phí.
3. Làm cho cả bltk-style1 và bltk-style2.
4. Beauty dùng bản xấp xỉ (làm mịn nhẹ, chỉnh sáng).
5. Chỉ render MP4 khi người dùng bấm nút; xem trước bằng Player.
6. Chất lượng 1080x1920, 30fps, khoảng 10–15 Mbps.
7. Hiệu ứng từ shotcraft lấy theo danh sách ở giai đoạn 1.

8. CapCut giữ làm tuỳ chọn xuất thêm, mặc định tắt.
9. Phần học style mới nằm ngoài kế hoạch này: anh làm style thủ công, code học style giữ nguyên.
10. Hiện không có máy Mac: chỉ kiểm bằng GitHub Actions.
11. Không bắt buộc test bltk-style2; nếu cần thì em tự dựng `plan.json` mẫu.

12. Trình chỉnh sửa làm một lần kiểu CapCut, bật đủ tính năng ngay, không chia bậc hay chia đợt.

Không còn câu nào cần chốt.
