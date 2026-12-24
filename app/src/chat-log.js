// What the assistant really did in each chat, kept on the editor's machine, and the zip an editor sends when asking for help.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP_DELETED_MS = 30 * 24 * 3600_000;
const MAX_TEXT = 200_000;
const MAX_FILE = 20 * 1024 * 1024;
const MAX_TOTAL = 100 * 1024 * 1024;
const TEXT_EXT = new Set(['.json', '.jsonl', '.txt', '.md', '.py', '.js', '.mjs', '.log', '.srt', '.csv', '.html', '.sha256']);

// Tools run with the server's environment, so a printed key could reach a log that leaves this machine.
const secrets = Object.entries(process.env)
  .filter(([name, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name) && value.length >= 8)
  .map(([, value]) => value);
const redact = (text) => secrets.reduce((out, secret) => out.replaceAll(secret, '[ĐÃ ẨN]'), text);

function slim(key, value) {
  // Claude repeats each tool's output here, images included.
  if (key === 'tool_use_result') return undefined;
  if (typeof value !== 'string') return value;
  if (value.length > 1000 && /^[A-Za-z0-9+/=\s]+$/.test(value)) return `[dữ liệu nhị phân, ${value.length} ký tự]`;
  const text = redact(value);
  return text.length > MAX_TEXT
    ? `${text.slice(0, MAX_TEXT / 2)}\n[… cắt bớt ${text.length - MAX_TEXT} ký tự …]\n${text.slice(-MAX_TEXT / 2)}`
    : text;
}

export function createChatLog(dataDir, threadIds) {
  const dir = path.join(dataDir, 'chat-logs');
  const fileFor = (threadId) => path.join(dir, `thread-${Number(threadId)}.jsonl`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const live = new Set(threadIds.map((id) => path.basename(fileFor(id))));
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (!live.has(name) && Date.now() - fs.statSync(file).mtimeMs > KEEP_DELETED_MS) fs.rmSync(file, { force: true });
    }
  } catch (err) {
    console.error('Không chuẩn bị được thư mục log chat:', err.message);
  }
  return {
    fileFor,
    // A log that cannot be written must never stop the chat.
    write(threadId, type, data = {}) {
      try {
        fs.appendFileSync(fileFor(threadId), `${JSON.stringify({ at: new Date().toISOString(), type, ...data }, slim)}\n`);
      } catch (err) {
        console.error('Không ghi được log chat:', err.message);
      }
    },
  };
}

// Word-by-word pieces: the whole text is logged when the message or the run ends.
export function isPartial(ev) {
  const update = ev?.step_update;
  return ev?.type === 'stream_event' || ev?.event === 'delta'
    || Boolean(update && update.step_type !== 'tool' && (update.text_delta || update.thought_delta));
}

export function systemInfo() {
  const git = spawnSync('git', ['-C', APP_ROOT, 'log', '-1', '--format=%h %cI %s'], { encoding: 'utf8', windowsHide: true });
  return {
    code: git.status === 0 ? git.stdout.trim() : null,
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    node: process.version,
    ram_gb: Math.round(os.totalmem() / 1024 ** 3),
  };
}

function walk(root, prefix) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true, recursive: true })
    // isFile() is false for links, so nothing outside the folder is followed.
    .filter((entry) => entry.isFile())
    .flatMap((entry) => {
      const full = path.join(entry.parentPath, entry.name);
      const rel = path.relative(root, full).replaceAll('\\', '/');
      if (rel.split('/').includes('node_modules')) return [];
      try {
        const stat = fs.statSync(full);
        return [{ full, name: `${prefix}/${rel}`, size: stat.size, mtime: stat.mtimeMs }];
      } catch {
        return []; // removed by a running turn
      }
    });
}

/** The zip for one chat. `roots` maps a folder name in the zip to a folder on disk; only text files are packed, the rest is listed. */
export function buildSupportZip({ info, logFile, roots, extraFiles = {} }) {
  const entries = [];
  for (const [name, file] of Object.entries({ 'log.jsonl': logFile, ...extraFiles })) {
    if (fs.existsSync(file)) entries.push({ name, data: fs.readFileSync(file) });
  }
  let total = 0;
  const files = Object.entries(roots).flatMap(([prefix, root]) => walk(root, prefix)).sort((a, b) => b.mtime - a.mtime);
  const listed = files.map((file) => {
    let included = TEXT_EXT.has(path.extname(file.name).toLowerCase()) && file.size <= MAX_FILE && total + file.size <= MAX_TOTAL;
    if (included) {
      try {
        entries.push({ name: file.name, data: Buffer.from(redact(fs.readFileSync(file.full, 'utf8'))) });
        total += file.size;
      } catch {
        included = false; // locked or removed by a running turn
      }
    }
    return { name: file.name, size: file.size, modified: new Date(file.mtime).toISOString(), included };
  });
  entries.unshift({ name: 'thong-tin.json', data: Buffer.from(JSON.stringify({ ...info, files: listed }, slim, 2)) });
  return zip(entries);
}

// shortcut: built in memory on the main thread, fine for one editor per server; stream it if servers become shared.
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name);
    const packed = deflateRawSync(data);
    // The fields both headers share: version, UTF-8 names, deflate, 1980-01-01, checksum, sizes, name length.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    locals.push(Buffer.from('PK\x03\x04'), common, nameBytes, packed);
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
