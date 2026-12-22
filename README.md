# Web Order Video

Hệ thống web tự động biên tập video bằng **Claude Code**, có trình xem/chỉnh sửa demo trực tiếp và xuất project **CapCut** nhiều layer (hỗ trợ đầy đủ **Windows 10/11** và **macOS**).

---

## ⚡ Bắt đầu nhanh (3 bước — không cần biết lập trình)

### Bước 1: Tải dự án về máy
- **Cách dễ nhất:** Trên GitHub bấm nút xanh **`<> Code`** → **`Download ZIP`** → giải nén ra một thư mục (ví dụ trên Desktop hoặc ổ `D:\`).
- **Hoặc dùng Git (khuyên dùng trên Mac):** mở Terminal và chạy `git clone <link-repo> web-order-video`.

### Bước 2: Cài đặt một lần duy nhất
Mở thư mục vừa tải và **nhấp đúp**:

| Máy tính của bạn | Nhấp đúp file | Lưu ý |
|---|---|---|
| **Windows 10 / 11** | **`Cai-dat.bat`** | Tự cài mọi thứ còn thiếu (Node.js, Python, ffmpeg, Whisper, Claude Code, bộ render video). |
| **macOS (M1/M2/M3/M4 hoặc Intel)** | **`Cai-dat.command`** | Nếu tải bản ZIP, lần đầu **chuột phải vào file → chọn Open** (nếu máy vẫn chặn, mở Terminal kéo file vào sau chữ `bash ` rồi nhấn Enter). Máy có thể hỏi mật khẩu Mac để cài Homebrew. |

Chờ chạy xong (lần đầu mất khoảng 5–10 phút để tải các công cụ). Khi màn hình hiện:

> **`HỆ THỐNG ĐÃ CÀI ĐẶT ĐẦY ĐỦ VÀ SẴN SÀNG SỬ DỤNG!`**

là xong! Trình duyệt sẽ tự mở trang web — đăng nhập mặc định là tài khoản **`admin`**, mật khẩu **`123456`** (có thể đổi bất cứ lúc nào trong mục **Cài đặt** ngay trên web).
- Nếu chưa từng đăng nhập Claude: ngay cuối màn hình cài đặt, gõ **`Y`** rồi nhấn **Enter** để đăng nhập Claude 1 lần (không cần tự mở Terminal).
- Nếu bị rớt mạng giữa chừng, chỉ cần **nhấp đúp lại file cài đặt** — phần nào cài rồi sẽ tự động bỏ qua.

### Bước 3: Sử dụng hằng ngày

| Việc cần làm | Windows | macOS |
|---|---|---|
| **Bật server & mở web** | Nhấp đúp **`Bat-server.bat`** | Nhấp đúp **`Bat-server.command`** |
| **Tắt server an toàn** *(cảnh báo nếu còn đơn đang chạy)* | Nhấp đúp **`Tat-server.bat`** | Nhấp đúp **`Tat-server.command`** |

- Địa chỉ web mặc định: **`http://127.0.0.1:3210`** (tài khoản `admin`, mật khẩu mặc định `123456` — đổi mật khẩu & chọn **Thư mục kho source** trực tiếp trong mục **Cài đặt** hoặc ngay trong nút **Chọn từ kho** khi tạo order).
- **CapCut (tuỳ chọn):** Không cần CapCut vẫn edit, xem demo và xuất MP4 đầy đủ. Nếu muốn xuất thêm project CapCut, chỉ cần cài **CapCut PC / CapCut for Mac**, mở CapCut lên 1 lần rồi tắt/bật lại server.

> [!NOTE]
> Lần đầu chạy đơn hàng AI, Whisper tự tải model nhận diện giọng nói (~3 GB). Máy cấu hình thấp có thể đặt `WHISPER_MODEL=large-v3-turbo` hoặc `medium` trong `app/.env`. Muốn dùng Gemini thay Claude, đặt `RUNNER=gemini` trong `app/.env`.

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

### Skill edit video

Skill chỉ quy định phong cách. Không có skill nào, hệ thống vẫn tự dựng video bằng phong cách cơ bản trong [`app/scripts/skillkit/basic/`](app/scripts/skillkit/basic/) (chọn "Cơ bản (không dùng skill)" khi gửi order).

Mỗi skill là một file `app/data/skills/<tên>/SKILL.md` của riêng máy này, sửa được trên web; order và trợ lý AI cùng đọc file đó. Quy tắc chung cho mọi khách nằm ở `app/data/skills/chung.md`. Bản mẫu trong [`app/skills/`](app/skills/) chỉ được chép sang một lần khi server khởi động, nên cập nhật repo không ghi đè phần editor đã sửa. Font, logo, sticker, nhạc, SFX và mẫu hiệu ứng nằm trong kho chung `app/assets/shared/`; các bố cục chữ, hình nằm trong thư viện chung `app/scripts/skillkit/layouts/`, skill nào cũng dùng được. Không cần copy vào `~/.claude/skills`: server tự đưa thư mục skill cho Claude mỗi khi chạy order. Tạo, sửa, nhân bản, nhập/tải file `.md`, xem lịch sử và khôi phục skill ở mục **Skill** trên menu. Mỗi lần lưu được giữ lại kèm tên người sửa.

Muốn chạy server thủ công không qua file `.bat`/`.command`: `cd app && npm start`. Log server ghi tại `app/data/server.log`.

---

## 🔑 Quản lý Tài khoản

### 1. Tài khoản Admin
- **Tài khoản**: `admin`
- **Mật khẩu**: Mặc định là **`123456`** (có thể đổi trực tiếp trong mục **Cài đặt** ngay trên web, áp dụng ngay không cần khởi động lại server).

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
| `APP_PASSWORD` | `123456` | Mật khẩu mặc định của tài khoản `admin` (khi chưa đổi trên web) |
| `KHO_SOURCE` | *(Trống)* | Thư mục kho source mặc định (có thể chọn/đổi trực tiếp trên web) |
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
