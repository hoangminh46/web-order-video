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

Mỗi order có nguồn A-roll (bắt buộc) và B-roll (có thể bỏ trống). Mỗi loại nhận hai cách, có thể dùng cùng lúc:

- **Đường dẫn trên máy:** file hoặc thư mục trên ổ của máy đang chạy server, gồm cả ổ cắm ngoài và ổ mạng. Không sao chép nên không tốn thêm dung lượng.
- **Upload:** tải file lên qua web, tối đa 20 GB mỗi file và 50 file mỗi lần. File được lưu trong `data` cho đến khi xoá order.

## Prompt khi gửi nguồn

Form order có ô prompt: video nói về gì, ai đang nói, thứ tự clip, đoạn cần giữ hoặc cắt. Claude dùng nó để hiểu nguồn và ưu tiên hơn mặc định của style. Nếu prompt không khớp với nguồn, Claude làm theo nguồn và ghi lại trong báo cáo. Client cũng có ô này, tối đa 5000 ký tự, và chỉ thấy prompt của chính mình.

## Sửa bằng chat

Khi order đã chạy xong, ô **Feedback cho Claude** trong order cho phép gửi yêu cầu sửa. Claude chạy ngay khi bạn gửi, tiếp tục đúng phiên đã edit nên vẫn nhớ những gì đã làm, và sửa trực tiếp trên project, sản phẩm đã có thay vì tạo mới. Bản trước bị ghi đè nên không quay lại được, trừ khi bạn đã tự lưu một bản. Muốn bỏ hết và chạy lại theo yêu cầu ban đầu thì bấm **Làm lại từ đầu**.

## Timeline

Ngay dưới video demo trong trang order là dải khung hình. Bấm vào dải để tua, kéo trên dải để chọn một đoạn, bấm **Đánh dấu** hoặc phím `M` để thêm mark tại vị trí đang xem. Phím `,` và `.` lùi, tiến một khung hình (tính theo 30 khung hình mỗi giây). Danh sách mark nằm ngay dưới dải: bấm một mark để chọn, kéo hai đầu của đoạn đang chọn để đổi thời gian, và dùng các nút để phát đoạn, sửa nội dung hoặc xoá. Bấm **Gửi** để gộp các mark thành một tin feedback cho Claude.

## Tiến độ

Thanh % của mỗi order là ước lượng, không đo được chính xác, và lấy số lớn hơn của hai nguồn:

- **Thời gian:** tự tăng mỗi 5 giây, so với thời gian thực tế của các lượt đã xong cùng style (trung vị của tối đa 10 lượt gần nhất). Khi chưa có lượt nào thì tạm tính 30 phút cho lượt đầu và 15 phút cho lượt sửa.
- **Claude tự báo:** mỗi khi bắt đầu một bước lớn.

Thanh tăng chậm dần, dừng ở tối đa 95% nếu Claude chạy lâu hơn thường lệ, và chỉ lên 100% khi order thật sự xong.

## Project CapCut

Mọi style đều phải xuất project CapCut, trong đó mỗi đoạn cắt, B-roll, dòng chữ, đồ hoạ, SFX và nhạc là một lớp riêng.

- Claude ghi project vào `data/orders/<id>/capcut/`, không đụng vào thư mục của CapCut. haisanvanlee, dailychitrang, editpovbyntran, editannspa, editnamkhanh, editgdttnamkhanh, editquahd và edityonomi dùng cách dựng riêng của skill, các style khác dùng `scripts/capcut.mjs`.
- Nếu lượt đầu chưa có project, server tự yêu cầu Claude xuất lại một lần. Vẫn không có thì trang order báo "Chưa có project CapCut".
- Server chỉ cài project khi CapCut đã đóng hẳn, vì CapCut ghi đè danh sách project khi thoát. Nó kiểm tra mỗi 30 giây, và project hiện trong CapCut với tên `Order <id> - <tên>`.
- Sau khi bạn mở hoặc sửa project trong CapCut, bản sửa tiếp của Claude không tự ghi đè. Trang order sẽ hỏi trước, và bản cũ được sao lưu trong `data/orders/<id>/capcut/backups/`.
- Chữ dùng đúng file font của video demo. Plan thiếu font sẽ bị từ chối, không tự đổi sang font khác. Máy khác mở project mà không có file font đó sẽ thấy font khác.
- Hiệu ứng CapCut không dựng lại được (3D, hạt, chữ viết tay) sẽ là một clip riêng, chỉnh được vị trí và thời gian chứ không sửa được bên trong. Báo cáo của Claude liệt kê các phần này.
- Project trỏ tới file trong thư mục order. Xoá order sẽ làm project báo thiếu media.

## Ảnh từ internet

Order style editnamkhanh hoặc editgdttnamkhanh của admin được tìm và tải ảnh sản phẩm, sticker trên mạng (`WebSearch`, `WebFetch`), và báo cáo liệt kê nguồn ảnh. Order của khách và các style khác không có quyền này.

## Tốc độ

Video demo chỉ để xem trước: tối đa 1280 px và nén nhanh, trừ khi prompt yêu cầu khác. Bản cuối xuất từ CapCut.

Khi chạy `pnpm install` (hoặc `pnpm run setup:python`), hệ thống tự tạo `app/.venv` và cài gói tăng tốc Whisper theo đúng máy: `nvidia-cublas-cu12` trên Windows/Linux có card NVIDIA, hoặc `mlx-whisper` trên Mac Apple Silicon (M1–M4). Mặc định `WHISPER_DEVICE=auto` tự chọn GPU phù hợp (CUDA / Metal MLX) và tự chuyển về CPU nếu lỗi.

Với editpovbyntran, Whisper dùng GPU cho các lượt kiểm tra nhưng lần chép đầu vẫn chạy CPU, vì trên hội thoại thật GPU bỏ sót 8–11% số chữ, chủ yếu là các câu đáp ngắn. GPU cần gói `nvidia-cublas-cu12`, và tự quay về CPU nếu lỗi.

## Sessions

Trang **Sessions** cho biết Claude đang làm gì ở từng order: lượt đang chạy và bước gần nhất, hàng chờ, lịch sử các lượt kèm token và chi phí ước tính theo giá API. Từ đây có thể dừng lượt đang chạy, bỏ order khỏi hàng chờ, hoặc sao chép lệnh để mở đúng session đó trong Claude Code. Không gửi feedback trên web trong lúc đang mở session bằng lệnh này.

## Tài khoản

- **Admin:** tên đăng nhập `admin`, mật khẩu là `APP_PASSWORD` trong `.env`. Thấy toàn bộ order và trang Sessions, kể cả của client.
- **Client:** chỉ thấy order của mình, không có trang Sessions, chỉ upload được file chứ không dán được đường dẫn trên máy, chỉ thấy trạng thái và video chứ không thấy báo cáo hay lỗi của Claude. Mỗi client có tối đa 3 order đang chạy.

Tạo client (mật khẩu được in ra một lần):

```bash
node scripts/create-client.mjs ten-dang-nhap "Tên hiển thị"
```

Claude chạy ngay khi client gửi, và chữ của client được chuyển thẳng cho Claude, mà Claude chạy được Python và Node trên máy này. Vì vậy chỉ tạo tài khoản cho người bạn tin tưởng.

## Dữ liệu

- `data/app.db`: order. Công việc tạo trước đây vẫn nằm ở đây dù web không còn hiện mục này.
- `data/orders/<id>/input`: file upload.
- `data/orders/<id>/output`: sản phẩm Claude tạo ra.
- `data/orders/<id>/run.log`: nhật ký chạy, không hiện trên web, chỉ mở khi cần tìm lỗi.

Xoá order chỉ xoá dữ liệu trong `data/orders/<id>`, không xoá file gốc theo đường dẫn trên máy.

## Quyền của Claude

Cả ba runner đều chạy không giới hạn quyền, vì các skill edit cần tự chạy Python, Node và ffmpeg dưới nhiều dạng lệnh:

- Claude: `claude -p --dangerously-skip-permissions`
- Gemini: `--dangerously-skip-permissions`
- Codex: `--dangerously-bypass-approvals-and-sandbox`

Ngoại lệ duy nhất: Claude chỉ được dùng `WebSearch`/`WebFetch` ở order của chủ máy với skill bật tìm ảnh web; các order khác bị chặn hai công cụ này bằng `--disallowedTools`.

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
