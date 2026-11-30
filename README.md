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
├── Cai-dat.bat / .command      # Cài đặt một lần trên máy mới (Windows / macOS)
├── Bat-server.bat / .command   # Bật server & mở trình duyệt
├── Tat-server.bat / .command   # Kiểm tra order & tắt server an toàn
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

## 🚀 Cài đặt trên máy mới (Windows & macOS)

Chỉ cần **Git** để tải dự án về. Mọi thứ còn lại (Node.js 24+, Python 3.10+, ffmpeg, Claude Code, thư viện Whisper) script cài đặt sẽ tự kiểm tra và cài cái còn thiếu.

### 1. Tải dự án

```bash
git clone <link-repo> web-order-video
```

> [!IMPORTANT]
> Nên dùng `git clone` thay vì tải file ZIP. Bản ZIP trên macOS mất quyền chạy của các file `.command`. Nếu lỡ tải ZIP, chạy bằng `bash Cai-dat.command` trong Terminal.

### 2. Chạy cài đặt (một lần)

| | Windows 10/11 | macOS (Apple Silicon hoặc Intel) |
|---|---|---|
| Cài đặt | Nhấp đúp **`Cai-dat.bat`** | Nhấp đúp **`Cai-dat.command`** |
| Cài bằng | `winget` | Homebrew (tự cài nếu chưa có, máy sẽ hỏi mật khẩu) |

Script sẽ: cài các phần còn thiếu → `npm install` → tạo `app/.venv` và cài Whisper, tự chọn GPU (NVIDIA CUDA trên Windows, MLX trên Mac M-series, CPU nếu không có) → bật server → in ra **mật khẩu admin**. Chạy lại script bao nhiêu lần cũng được, phần nào có rồi sẽ được bỏ qua.

Sau khi cài xong, làm thêm:
1. **Đăng nhập Claude một lần**: mở terminal, gõ `claude` và đăng nhập. Muốn dùng Gemini hoặc Codex thì đặt `RUNNER=gemini` / `RUNNER=codex` trong `app/.env`.
2. **Cài CapCut PC / CapCut for Mac và mở nó một lần** để có thư mục project, rồi tắt và bật lại server. Không có CapCut thì vẫn edit và xem demo được, chỉ thiếu bước xuất project CapCut.

> [!NOTE]
> Lần đầu chạy order, Whisper `large-v3` tự tải model về (khoảng 3 GB). Máy yếu có thể đặt `WHISPER_MODEL=large-v3-turbo` hoặc `medium` trong `app/.env`.

### 3. Bật / tắt hằng ngày

| | Windows | macOS |
|---|---|---|
| Bật server và mở web | `Bat-server.bat` | `Bat-server.command` |
| Tắt (cảnh báo nếu còn order đang chạy) | `Tat-server.bat` | `Tat-server.command` |

Web chạy tại **`http://127.0.0.1:3210`**. Server chạy ngầm và tự bật lại nếu bị dừng. Log ghi tại `app/data/server.log`. Muốn chạy tay không qua script: `cd app && npm start`.

### Skill edit video

Các skill nằm trong [`app/skills/`](app/skills/) (`bltk-style1`, `bltk-style2`) và đi kèm repo, cùng với font, nhạc và SFX dùng chung ở `app/assets/shared/`. Không cần copy vào `~/.claude/skills`: server tự đưa thư mục skill cho Claude mỗi khi chạy order. Muốn thêm skill thì tạo thư mục mới trong `app/skills/` (có `SKILL.md` + `skill.json`).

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

## 🔄 Tự động bật cùng máy

**macOS**: vào *System Settings → General → Login Items*, bấm `+` rồi chọn `Bat-server.command`.

**Windows**: `Cai-dat.bat` tự đăng ký task trong Task Scheduler:

- **Tác vụ**: `Web Order Video` chạy `app/scripts/start-server.ps1` khi người dùng đăng nhập Windows. Nếu chưa có task, `Bat-server.bat` sẽ tự chạy thẳng script này.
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
