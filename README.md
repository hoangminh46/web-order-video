# Web Order Video

Hệ thống web cá nhân / nội bộ phục vụ quy trình đặt hàng và tự động hóa biên tập video với **Claude Code**, tích hợp xuất project **CapCut** nhiều layer và tương tác feedback trực tiếp trên timeline demo.

---

## 📌 Tính năng nổi bật

- **Tự động hóa biên tập với Claude**: Nhận nguồn video, phân tích kịch bản theo style được chọn và tự động dựng video thông qua Claude Code CLI.
- **Nguồn video linh hoạt**:
  - *Đường dẫn cục bộ (Local Path):* Đọc trực tiếp từ ổ cứng máy tính, ổ cứng rời hoặc ổ mạng (không tốn dung lượng sao chép).
  - *Tải lên qua Web (Upload):* Hỗ trợ tải video lên trực tiếp (tối đa 20 GB/file).
- **Trình phát Demo & Timeline tương tác**:
  - Xem video demo với dải khung hình trực quan.
  - Đánh dấu mốc thời gian (phím tắt `M`), tua từng frame (phím `,` và `.`).
  - Chọn khoảng thời gian cần sửa và gộp các mốc đánh dấu thành yêu cầu feedback gửi lại cho Claude.
- **Xuất và đồng bộ Project CapCut**:
  - Tự động sinh project CapCut gồm đầy đủ các track (Cắt, B-roll, Text/Phụ đề, SFX, Âm nhạc).
  - Tự động phát hiện khi CapCut đóng để cài đặt project an toàn mà không xung đột file.
- **Phân quyền người dùng**:
  - **Admin**: Quản lý toàn bộ orders, xem trang Sessions, theo dõi tiến độ, chi phí token API và lịch sử xử lý.
  - **Client**: Giao diện tối giản, chỉ xem và upload order của riêng mình, feedback trực tiếp cho từng đơn.
- **Tự động phục hồi & Chạy ngầm**: Hỗ trợ tích hợp Windows Task Scheduler giúp server luôn chạy ngầm và tự khởi động lại khi có sự cố.

---

## 📂 Cấu trúc thư mục

```text
web-order-video-main/
├── Bat-server.bat         # Script bật server nhanh & mở trình duyệt (Windows)
├── Tat-server.bat         # Script kiểm tra order & tắt server an toàn
├── .gitignore             # Cấu hình bỏ qua file trong Git
├── README.md              # Tài liệu hướng dẫn dự án (file này)
└── app/                   # Mã nguồn chính của ứng dụng
    ├── assets/            # Tài nguyên mẫu (template CapCut...)
    ├── public/            # Giao diện web (HTML, CSS, JS frontend, fonts)
    ├── scripts/           # Các script hỗ trợ (CapCut, tạo client, service)
    ├── src/               # Mã nguồn backend (Express 5, SQLite, Claude runner)
    ├── test/              # Bộ kiểm thử tự động
    ├── package.json       # Danh sách dependencies & lệnh chạy
    └── pnpm-lock.yaml
```

---

## ⚙️ Yêu cầu môi trường

- **Hệ điều hành**: Windows 10 / 11 (khuyến nghị để tận dụng tích hợp Task Scheduler & CapCut)
- **Node.js**: Phiên bản `>= 24.0.0`
- **Package Manager**: `pnpm` (khuyến nghị) hoặc `npm`
- **Claude Code CLI**: Đã cài đặt và đăng nhập trên máy (`claude login`)
- **CapCut PC** *(tùy chọn)*: Để mở và hoàn thiện sản phẩm sau khi Claude dựng xong

---

## 🚀 Hướng dẫn cài đặt & Khởi chạy

### 1. Cài đặt thư viện

Mở terminal tại thư mục `app` và chạy:

```bash
cd app
pnpm install
```

### 2. Khởi chạy Server

#### Cách 1: Sử dụng File Tiện ích (.bat)
Ở thư mục gốc dự án:
- Nhấp đúp vào **`Bat-server.bat`**: Khởi động server và tự động mở trình duyệt tại `http://127.0.0.1:3210`.
- Nhấp đúp vào **`Tat-server.bat`**: Kiểm tra nếu có order đang chạy và xác nhận tắt server an toàn.

#### Cách 2: Chạy trực tiếp từ Terminal
```bash
cd app
pnpm start
```
Mở trình duyệt và truy cập: **`http://127.0.0.1:3210`**

> [!NOTE]
> Lần đầu tiên khởi chạy, hệ thống sẽ tự động tạo file `.env` tại thư mục `app/` và tạo sẵn mật khẩu Admin ngẫu nhiên ở biến `APP_PASSWORD`.

---

## 🔑 Quản lý Tài khoản

### 1. Tài khoản Admin
- **Tài khoản**: `admin`
- **Mật khẩu**: Lấy từ biến `APP_PASSWORD` trong file `app/.env` (có thể đổi lại theo ý muốn, sau khi đổi cần khởi động lại server).

### 2. Tạo tài khoản Client
Để tạo tài khoản riêng cho khách hoặc cộng tác viên:

```bash
cd app
node scripts/create-client.mjs <ten-dang-nhap> "<Tên hiển thị>"
```
*Mật khẩu của client sẽ được in ra một lần duy nhất trên màn hình console.*

---

## 🔧 Cấu hình biến môi trường (`app/.env`)

| Biến | Mặc định | Mô tả |
|---|---|---|
| `PORT` | `3210` | Cổng dịch vụ web lắng nghe |
| `APP_PASSWORD` | *(Ngẫu nhiên)* | Mật khẩu tài khoản `admin` |
| `CLAUDE_BIN` | *(Tự tìm)* | Đường dẫn đến file thực thi `claude.exe` |
| `CLAUDE_ALLOWED_TOOLS` | Xem `src/config.js` | Danh sách công cụ cho phép Claude thực thi |
| `ORDER_TIMEOUT_MIN` | `240` | Thời gian timeout tối đa cho một order (phút) |
| `MAX_UPLOAD_MB` | `20480` | Dung lượng upload tối đa cho mỗi file (MB) |
| `ZALO_PHONE` | *(Trống)* | Số điện thoại hoặc link Zalo cho nút hỗ trợ |

---

## 🔄 Tự động bật cùng Windows (Task Scheduler)

Dự án hỗ trợ chạy server dưới dạng một background task thông qua Task Scheduler:

- **Tác vụ**: `Web Order Video` chạy `app/scripts/start-server.ps1` khi người dùng đăng nhập Windows.
- **Log server**: Được ghi lại tại `app/data/server.log`.

Các lệnh PowerShell quản trị:

```powershell
# Tắt server tạm thời
powershell -ExecutionPolicy Bypass -File app\scripts\stop-server.ps1

# Bật lại tác vụ
Start-ScheduledTask -TaskName "Web Order Video"

# Huỷ kích hoạt tự động khởi động
Unregister-ScheduledTask -TaskName "Web Order Video" -Confirm:$false
```

---

## 🧪 Kiểm thử (Testing)

Chạy bộ test tự động của dự án:

```bash
cd app
pnpm test
```

---

## 🛡️ Lưu ý An toàn & Bảo mật

- **Quyền hạn của Claude**: Claude chạy với quyền thực thi lệnh hệ thống (Node.js, Python, npx) để phục vụ việc xử lý media và kịch bản. Hãy bảo vệ mật khẩu Admin và chỉ tạo tài khoản cho người đáng tin cậy.
- **Truy cập từ xa / Điện thoại**: Nên giữ cấu hình `HOST=127.0.0.1` và sử dụng mạng riêng ảo an toàn như [Tailscale](https://tailscale.com) (`tailscale serve --bg 3210`) thay vì mở cổng công khai (port forward) ra Internet.
