import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { SHARED_ASSETS } from './editor.js';
import { restoreMovedAssets } from './moved-assets.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');

function ensureEnvFile() {
  if (fs.existsSync(ENV_FILE)) return;
  fs.writeFileSync(ENV_FILE, `# Mật khẩu đăng nhập web mặc định (có thể đổi trực tiếp trong mục Cài đặt trên web).
APP_PASSWORD=123456

# Giữ 127.0.0.1 khi truy cập từ xa qua tunnel chạy trên máy này.
HOST=127.0.0.1
PORT=3210

# Tuỳ chọn:
# KHO_SOURCE=
# RUNNER=claude
# AGY_BIN=C:\\duong\\dan\\agy.exe
# AGY_MODEL=Gemini 4 Hydrogen (High)
# CLAUDE_BIN=C:\\duong\\dan\\claude.exe
# ORDER_TIMEOUT_MIN=240
# Số order chạy song song (mặc định 1). Tăng theo RAM/VRAM của máy.
# MAX_CONCURRENT_ORDERS=2
# MAX_UPLOAD_MB=20480
# ZALO_PHONE=0912345678
`, { flag: 'wx' });
  console.log(`Đã tạo file cấu hình mặc định trong ${ENV_FILE}`);
}

if (!process.env.APP_PASSWORD) {
  ensureEnvFile();
  process.loadEnvFile(ENV_FILE);
}

const config = loadConfig();

// Must run before createApp: starting up marks any running order as failed, which would hit the live server's work.
await new Promise((resolve) => {
  const probe = net.createServer();
  probe.once('error', (err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    console.error(`Web Order Video đang chạy sẵn ở http://${config.host}:${config.port}, không cần bật thêm.`);
    process.exit(1);
  });
  probe.listen(config.port, config.host, () => probe.close(resolve));
});

try {
  const back = restoreMovedAssets({ ...config, sharedDir: SHARED_ASSETS });
  if (back.length) console.log(`Đã nối lại ${back.length} file media cho các project CapCut và order cũ.`);
} catch (err) {
  console.error(`Không nối lại được media cho project cũ: ${err.message}`);
}

const { app, close } = createApp(config);
const server = app.listen(config.port, config.host, () => {
  console.log(`Web Order Video: http://${config.host}:${config.port}`);
});
// Allow slow multi-GB uploads over remote tunnels without hitting Node's 5-minute default request timeout.
server.requestTimeout = 0;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
