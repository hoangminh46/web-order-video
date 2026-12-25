# Web Order Video

Web cá nhân để order edit video cho Claude: nhập tên, nguồn A-roll và B-roll, chọn style, đợi demo trong sheet rồi feedback trực tiếp. Claude chạy ngay khi bạn gửi order.

## Chạy

Cần Node.js 24 trở lên và Claude Code đã đăng nhập trên máy này.

```bash
pnpm install
pnpm start
```

Mở http://127.0.0.1:3210. Lần chạy đầu tiên tự tạo file `.env` chứa mật khẩu đăng nhập ngẫu nhiên ở dòng `APP_PASSWORD`. Đổi mật khẩu xong cần khởi động lại server.

Order chỉ chạy khi server và máy đang bật.

## Tự bật cùng máy

Tác vụ **Web Order Video** trong Task Scheduler chạy `scripts/start-server.ps1` khi bạn đăng nhập Windows. Server chạy ngầm, tự bật lại sau khoảng 10 giây nếu bị dừng, và ghi nhật ký vào `data/server.log`.

Tắt server cho đến lần đăng nhập sau (order đang chạy sẽ bị dừng và báo lỗi):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\stop-server.ps1
```

Bật lại:

```powershell
Start-ScheduledTask -TaskName "Web Order Video"
```

Bỏ hẳn việc tự bật:

```powershell
Unregister-ScheduledTask -TaskName "Web Order Video" -Confirm:$false
```

Khi tác vụ đang chạy, `pnpm start` chỉ báo server đã chạy sẵn rồi thoát.

## Nguồn video

Mỗi order có nguồn A-roll (bắt buộc) và B-roll (có thể bỏ trống). Mở web trên chính máy chạy server thì order dùng thẳng footage gốc, không chép: bấm vào ô nguồn để chọn file, hoặc kéo thả để hệ thống tự dò file gốc theo tên, dung lượng và ngày sửa (không dò ra mới chép vào order). Đừng di chuyển, đổi tên hay xoá footage khi order còn dùng; xoá order không đụng tới file gốc. Mở web từ máy khác thì file được tải lên và lưu trong `data` cho đến khi xoá order, tối đa 20 GB mỗi file và 50 file mỗi lần.

Footage nặng hoặc trình duyệt không phát được (4K, 60fps, HEVC, HDR) có bản xem 1080p tạm trong `data/orders/<id>/work/render_cache`. Bản này tự xoá sau khi xuất MP4, hoặc sau 7 ngày không dùng; cần thì hệ thống tạo lại.

### Kho source

Kho là một thư mục trên máy chủ, thường là thư mục Google Drive đã đồng bộ bằng Google Drive for desktop. Người đặt order bấm **Chọn từ kho** ở ô A-roll, B-roll hoặc giọng đọc, duyệt thư mục và tick file, không phải tải về rồi tải lên lại. Order dùng thẳng file trong kho, không chép. File còn nằm trên mây thì Drive tự kéo về máy khi đọc.

- Cài kho: thêm dòng `KHO_SOURCE=<đường dẫn đầy đủ tới thư mục kho>` vào `.env` rồi khởi động lại server. Không có dòng này, hoặc thư mục không tồn tại, thì nút **Chọn từ kho** không hiện.
- Web chỉ đọc kho, không bao giờ ghi, xoá hay đổi tên gì trong đó. Chỉ duyệt được bên trong thư mục kho: thư mục ẩn, `..` và đường tắt trỏ ra ngoài kho đều bị chặn.
- Ngoại lệ duy nhất là lối tắt Google Drive: footage nằm ở Drive của người khác thì bấm **Thêm lối tắt vào Drive** và đặt lối tắt vào thư mục kho.
- Mọi tài khoản đều xem được toàn bộ cây thư mục kho, nên đừng để tài liệu riêng trong đó.
- File chép vào order chiếm thêm dung lượng trên máy chủ cho đến khi xoá order.

## Prompt khi gửi nguồn

Form order có ô prompt: video nói về gì, ai đang nói, thứ tự clip, đoạn cần giữ hoặc cắt. Claude dùng nó để hiểu nguồn và ưu tiên hơn mặc định của style. Nếu prompt không khớp với nguồn, Claude làm theo nguồn và ghi lại trong báo cáo.

## Sửa bằng chat

Khi order đã chạy xong, ô **Feedback cho Claude** trong order cho phép gửi yêu cầu sửa. Claude chạy ngay khi bạn gửi, tiếp tục đúng phiên đã edit nên vẫn nhớ những gì đã làm, và sửa trực tiếp trên project, sản phẩm đã có thay vì tạo mới. Muốn bỏ hết và chạy lại theo yêu cầu ban đầu thì bấm **Làm lại từ đầu**.

## Đọc lướt footage

Dự án có nhiều footage thì Trợ lý AI chép nháp lời nói của mọi clip trong bảng Media bằng model nhẹ trước, chọn đúng clip theo kịch bản, rồi mới tiền xử lý kỹ (Whisper `large-v3`, điểm cắt, ảnh lưới) các clip đó. Bản nháp chỉ dùng để chọn clip và được lưu trong `data/footage-cache` theo tên, dung lượng và ngày sửa của file, nên mọi dự án dùng chung và mỗi file chỉ đọc một lần. Chạy tay: `node scripts/capcut-draft.mjs footage "<thư mục project>" --work "<thư mục>"`.

## Hàng chờ việc nặng

Chép lời (Whisper) và render video xếp hàng chung cho cả máy, dù do cuộc trò chuyện, order hay nút **Xuất MP4** gọi. Máy từ 16 GB RAM trở xuống chạy một việc nặng mỗi lúc; máy nhiều RAM hơn chạy được một lượt chép lời và một lượt render cùng nhau. Render đi trước chép lời (dự án đang render là dự án gần xong), cùng loại thì dự án bắt đầu trước đi trước; việc đang chạy không bị ngắt. Khi phải đợi, web hiện `Đang chờ tới lượt…`; thời gian đợi không tính vào giới hạn thời gian của order. Muốn ép chế độ thì đặt `HEAVY_SHARED=1` (một việc mỗi lúc) hoặc `0` trong `app/.env`; số luồng render chỉnh bằng `RENDER_CONCURRENCY` (mặc định trên Mac: 3).

## Log hỗ trợ của Trợ lý AI

Mỗi cuộc trò chuyện với Trợ lý AI tự ghi log vào `data/chat-logs/thread-<id>.jsonl`: yêu cầu, prompt, từng lệnh AI chạy, kết quả, lỗi và cách lượt kết thúc. Bấm **Xuất log** trên khung chat để tải một file `.zip` gồm log, tin nhắn, file chữ trong thư mục làm việc (plan, kết quả soát), skill và draft CapCut. Video, ảnh, âm thanh không được đóng gói, chỉ liệt kê tên và dung lượng trong `thong-tin.json`. File chứa nội dung chat và đường dẫn trên máy, chỉ gửi cho người hỗ trợ. Xoá cuộc trò chuyện thì log được giữ thêm 30 ngày.

## Duyệt kịch bản

Tick **Duyệt kịch bản trước khi dựng** khi tạo order thì Claude dừng sau bước lên kịch bản. Mỗi nhịp có B-roll kèm tối đa 2 cảnh dự phòng: bấm vào một cảnh để đổi, rồi bấm **Duyệt** (có thể đổi nhiều nhịp cùng lúc). Server tự ghi cảnh đã đổi vào `storyboard.json` trước khi Claude dựng, nên đổi cảnh không tốn thêm một lượt Claude viết lại kịch bản.

## Các bản trước

Trước mỗi lượt chạy lại hoặc sửa, server tự lưu video demo, project CapCut, `plan.py` và `storyboard.json` đang có vào `data/orders/<id>/versions/<n>/`. Mục **Các bản trước** dưới video demo liệt kê các bản này: bấm **Xem** để xem lại, **Quay về bản này** để đưa bản đó trở lại. Quay về cũng lưu bản đang có trước, nên vẫn đổi ý được. Project CapCut của bản cũ được cài lại theo đúng quy tắc như bản mới (đợi CapCut đóng, hỏi trước nếu bạn đã sửa trong CapCut). Lượt feedback tiếp theo sẽ sửa từ bản vừa quay về.

Mỗi order giữ tối đa 10 bản, bản cũ nhất tự bị xoá. Các file phụ trong `work/` (đoạn cắt, audio đã xử lý) không nằm trong bản lưu.

Sau mỗi lượt sửa, nếu video demo giống hệt trước khi sửa, khung trao đổi hiện thông báo **Hệ thống** để bạn biết lượt đó chưa làm video thay đổi.

## Timeline

Ngay dưới video demo trong trang order là dải khung hình. Bấm vào dải để tua, kéo trên dải để chọn một đoạn, bấm **Đánh dấu** hoặc phím `M` để thêm mark tại vị trí đang xem. Phím `,` và `.` lùi, tiến một khung hình (tính theo 30 khung hình mỗi giây). Danh sách mark nằm ngay dưới dải: bấm một mark để chọn, kéo hai đầu của đoạn đang chọn để đổi thời gian, và dùng các nút để phát đoạn, sửa nội dung hoặc xoá. Bấm **Gửi** để gộp các mark thành một tin feedback cho Claude.

## Tiến độ

Thanh % của mỗi order là ước lượng, không đo được chính xác, và lấy số lớn hơn của hai nguồn:

- **Thời gian:** tự tăng mỗi 5 giây, so với thời gian thực tế của các lượt đã xong cùng style (trung vị của tối đa 10 lượt gần nhất). Khi chưa có lượt nào thì tạm tính 30 phút cho lượt đầu và 15 phút cho lượt sửa.
- **Claude tự báo:** mỗi khi bắt đầu một bước lớn.

Thanh tăng chậm dần, dừng ở tối đa 95% nếu Claude chạy lâu hơn thường lệ, và chỉ lên 100% khi order thật sự xong.

## Project CapCut

Mọi style đều phải xuất project CapCut, trong đó mỗi đoạn cắt, B-roll, dòng chữ, đồ hoạ, SFX và nhạc là một lớp riêng.

- Claude ghi project vào `data/orders/<id>/capcut/`, không đụng vào thư mục của CapCut. haisanvanlee, dailychitrang, editpovbyntran, editannspa, editgdttnamkhanh, editquahd và edityonomi dùng cách dựng riêng của skill, các style khác dùng `scripts/capcut.mjs`.
- Nếu lượt đầu chưa có project, server tự yêu cầu Claude xuất lại một lần. Vẫn không có thì trang order báo "Chưa có project CapCut".
- Server chỉ cài project khi CapCut đã đóng hẳn, vì CapCut ghi đè danh sách project khi thoát. Nó kiểm tra mỗi 30 giây, và project hiện trong CapCut với tên `Order <id> - <tên>`.
- Sau khi bạn mở hoặc sửa project trong CapCut, bản sửa tiếp của Claude không tự ghi đè. Trang order sẽ hỏi trước, và bản cũ được sao lưu trong `data/orders/<id>/capcut/backups/`.
- Chữ dùng đúng file font của video demo. Plan thiếu font sẽ bị từ chối, không tự đổi sang font khác. Máy khác mở project mà không có file font đó sẽ thấy font khác.
- Hiệu ứng CapCut không dựng lại được (3D, hạt, chữ viết tay) sẽ là một clip riêng, chỉnh được vị trí và thời gian chứ không sửa được bên trong. Báo cáo của Claude liệt kê các phần này.
- Project trỏ tới file trong thư mục order. Xoá order sẽ làm project báo thiếu media.

## Ảnh và video từ internet

Mọi skill mặc định được tìm ảnh, video, sticker trên mạng (`WebSearch`, `WebFetch`); bỏ chọn ở trang Skill (`web_images: false`) để tắt. AI chỉ tìm ảnh và video khi người dùng yêu cầu trong order, góp ý sửa hoặc tin nhắn. `scripts/skillkit/fetch_asset.py` loại file nhỏ hoặc mờ, AI xem hình để loại file có chữ, tên kênh hay watermark đè lên, và báo cáo liệt kê nguồn. Chỉ tải được link trực tiếp tới file, không tải từ YouTube hay TikTok.

## Tốc độ

Video demo là bản xem duy nhất trên trang order nên render đúng chất lượng bản xuất (1080x1920, 30 fps), trừ khi prompt yêu cầu khác.

Khi chạy `pnpm install` (hoặc `pnpm run setup:python`), hệ thống tự tạo `app/.venv` và cài gói tăng tốc Whisper theo đúng máy: `nvidia-cublas-cu12` trên Windows/Linux có card NVIDIA, hoặc `mlx-whisper` trên Mac Apple Silicon (M1–M4). Mặc định `WHISPER_DEVICE=auto` tự chọn GPU phù hợp (CUDA / Metal MLX) và tự chuyển về CPU nếu lỗi.

Với editpovbyntran, Whisper dùng GPU cho các lượt kiểm tra nhưng lần chép đầu vẫn chạy CPU, vì trên hội thoại thật GPU bỏ sót 8–11% số chữ, chủ yếu là các câu đáp ngắn. GPU cần gói `nvidia-cublas-cu12`, và tự quay về CPU nếu lỗi.

## Sessions

Trang **Sessions** cho biết Claude đang làm gì ở từng order: lượt đang chạy và bước gần nhất, hàng chờ, lịch sử các lượt kèm token và chi phí ước tính theo giá API. Từ đây có thể dừng lượt đang chạy, bỏ order khỏi hàng chờ, hoặc sao chép lệnh để mở đúng session đó trong Claude Code. Không gửi feedback trên web trong lúc đang mở session bằng lệnh này.

## Tài khoản

Mọi tài khoản có quyền như nhau: thấy và sửa toàn bộ order, trang Sessions và Skills. Order ghi lại người tạo. Nguồn video vào bằng chọn file trên máy chạy server, upload hoặc chọn từ kho source.

- Tài khoản có sẵn: tên đăng nhập `admin`, mật khẩu là `APP_PASSWORD` trong `.env`.
- Thêm tài khoản (mật khẩu được in ra một lần):

```bash
node scripts/create-client.mjs ten-dang-nhap "Tên hiển thị"
```

Chữ của người dùng được chuyển thẳng cho agent, mà agent chạy được Python và Node trên máy này. Vì vậy chỉ tạo tài khoản cho người bạn tin tưởng.

## Dữ liệu

- `data/app.db`: order. Công việc tạo trước đây vẫn nằm ở đây dù web không còn hiện mục này.
- `data/orders/<id>/input`: file upload (footage dùng tại chỗ không nằm ở đây).
- `data/orders/<id>/output`: sản phẩm Claude tạo ra.
- `data/orders/<id>/run.log`: nhật ký chạy, không hiện trên web, chỉ mở khi cần tìm lỗi.

Xoá order chỉ xoá dữ liệu trong `data/orders/<id>`.

## Quyền của Claude

Cả ba runner đều chạy không giới hạn quyền, vì các skill edit cần tự chạy Python, Node và ffmpeg dưới nhiều dạng lệnh:

- Claude: `claude -p --dangerously-skip-permissions`
- Gemini: `--dangerously-skip-permissions`

Ngoại lệ duy nhất: order có skill đã tắt tìm trên internet thì Claude bị chặn `WebSearch`/`WebFetch` bằng `--disallowedTools`.

Agent có thể chạy mã tuỳ ý trên máy, nên hãy giữ mật khẩu cẩn thận và chỉ duyệt order bạn đã đọc.

## Truy cập từ điện thoại

Giữ `HOST=127.0.0.1` và đưa web ra ngoài qua tunnel chạy trên máy này. Nên dùng mạng riêng như Tailscale thay vì mở công khai, vì ai vào được web và có mật khẩu đều có thể ra lệnh cho Claude trên máy bạn.

Với Tailscale, sau khi cài và đăng nhập trên cả máy tính lẫn điện thoại:

```bash
tailscale serve --bg 3210
```

## Tuỳ chọn trong `.env`

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `3210` | Cổng web |
| `CLAUDE_BIN` | Tự tìm | Đường dẫn tới `claude.exe` |
| `ORDER_TIMEOUT_MIN` | `240` | Thời gian tối đa cho một order |
| `MAX_UPLOAD_MB` | `20480` | Dung lượng tối đa mỗi file upload |
| `ZALO_PHONE` | Không có | Số Zalo hoặc link `https://zalo.me/...` cho nút **Liên hệ qua Zalo**. Để trống thì nút không hiện |

## Test

```bash
pnpm test
```
