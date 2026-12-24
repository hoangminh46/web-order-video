// Every account sees the same screens; signing in or out reloads the page.
const ME = await fetch('/api/me').then((res) => res.json()).catch(() => ({ authenticated: false }));
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
const API_BASE = '/api';
const EDITOR = 'Agent';
// Must match REPORT_SEPARATOR in src/claude.js: the agent's report puts its technical part after this line.
const REPORT_SEPARATOR = '--- Chi tiết kỹ thuật ---';
const RUNNER_NAMES = { claude: 'Claude', gemini: 'Gemini' };
const runnerName = () => 'Agent';
const statusLabel = (order) => (order.status === 'running' ? 'Agent đang edit' : ORDER_STATUS[order.status]);

const root = document.getElementById('root');
const dialog = document.getElementById('dialog');

const ORDER_STATUS = {
  pending: 'Chưa chạy',
  queued: 'Đang xếp hàng',
  running: 'Agent đang edit',
  done: 'Hoàn thành',
  failed: 'Có lỗi',
  cancelled: 'Đã huỷ',
  storyboard: 'Chờ duyệt kịch bản',
};
const ACTIVE = ['queued', 'running'];
const FINISHED = ['done', 'failed', 'cancelled'];
const POLL_MS = 3000;
const ORDER_PAGE_SIZE = 5;
const SESSION_PAGE_SIZE = 5;

const state = {
  authed: false,
  isAdmin: false,
  local: false,
  styles: {},
  styleHints: {},
  styleColors: {},
  runners: {},
  defaultRunner: 'claude',
  zalo: null,
  orders: [],
  activeOrderCount: 0,
  runningOrderCount: 0,
  queuedOrderCount: 0,
  knownStatuses: new Map(),
  statusesInitialized: false,
  unseenFinished: [],
  baseTitle: 'Web Order Video',
  orderFilter: 'all',
  orderSearch: '',
  orderPage: 1,
  sessionPage: 1,
};
// What is on screen now; a page that was left must not be updated by a late response.
let page = null;
let pollTimer = null;
let pollTick = 0;
let shellRefs = null;

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

// Rebuilds a part of the page only when its content changed, so a playing video or a half-typed message survives polling.
function patch(slot, key, build) {
  if (slot.dataset.key === key) return;
  slot.dataset.key = key;
  slot.replaceChildren(...[build()].flat(Infinity).filter(Boolean));
}

const ICONS = {
  play: 'M8 5.5v13l10-6.5z',
  upload: 'M12 16V4m0 0L8 8m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
  film: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9.5h4M4 14.5h4M16 9.5h4M16 14.5h4',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z',
  back: 'M19 12H5m6-6-6 6 6 6',
  send: 'M12 19V5m-6 6 6-6 6 6',
  pause: 'M9 5v14M15 5v14',  flag: 'M6 21V4m0 1h11l-2.5 4 2.5 4H6',
  close: 'M6 6l12 12M18 6 6 18',
  chat: 'M21 12a8 8 0 0 1-8 8H4l2.2-3A8 8 0 1 1 21 12z',
  pencil: 'M4 20h4L19 9l-4-4L4 16v4z',
  edit: 'M8.6 7.6 20 18M8.6 16.4 20 6M6 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  order: 'M8 3h8l1 3H7zM4 6h16v15H4zM9 11h6M9 15h4',
  task: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h4',
  troly: 'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z',
  caidat: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm7.4 6a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.09a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z',
  eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zm11-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22',
  check: 'm5 13 4 4L19 7',
  bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0',
  bellOff: 'M13.73 21a2 2 0 0 1-3.46 0M18.63 13A17.89 17.89 0 0 1 18 8M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.33-5M1 1l22 22',
  search: 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM21 21l-4.35-4.35',
  volume: 'M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14',
  volumeMute: 'M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6',
  fullscreen: 'M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3',
  fullscreenExit: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2',
  trash: 'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6h12z',
  chevronDown: 'm6 9 6 6 6-6',
  video: 'M2 7a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7zM17 10l5-3v10l-5-3v-4z',
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8',
  plus: 'M12 5v14M5 12h14',
  undo: 'M3 7v6h6M21 17a9 9 0 0 0-15-6.7L3 13',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
  paperclip: 'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  copy: 'M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1',
  alert: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
  arrowRight: 'M5 12h14m-6-6 6 6-6 6',
  pin: 'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
};

const NOTIFY_STORAGE_KEY = 'bltk_notify';
const toastStack = h('div', { class: 'toast-stack', 'aria-live': 'polite' });
document.body.append(toastStack);

const notificationsSupported = () => typeof Notification !== 'undefined';

function notificationPref() {
  try {
    return localStorage.getItem(NOTIFY_STORAGE_KEY) === 'off' ? 'off' : 'on';
  } catch {
    return 'on';
  }
}

function setNotificationPref(val) {
  try { localStorage.setItem(NOTIFY_STORAGE_KEY, val); } catch {}
}

function isNotifyEnabled() {
  return notificationsSupported() && Notification.permission === 'granted' && notificationPref() !== 'off';
}

function playDoneChime(isError = false) {
  if (notificationPref() === 'off') return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = isError ? [330, 261.63] : [523.25, 659.25];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.13;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.055, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.24);
    });
    setTimeout(() => ctx.close().catch(() => {}), 800);
  } catch {}
}

function showToast({ title, body, href, tone = 'done' }) {
  const card = h('div', { class: `toast toast-${tone}`, role: 'status' },
    h('div', { class: 'toast-body' },
      h('strong', {}, title),
      body ? h('p', {}, body) : null),
    h('div', { class: 'toast-actions' },
      href ? h('a', {
        class: 'button small primary',
        href,
        onclick: () => card.remove(),
      }, 'Xem') : null,
      h('button', {
        type: 'button',
        class: 'ghost small toast-close',
        'aria-label': 'Đóng thông báo',
        onclick: () => card.remove(),
      }, icon('close'))));
  toastStack.append(card);
  setTimeout(() => {
    if (card.isConnected) card.remove();
  }, 8000);
}

function updateDocumentTitle() {
  if (state.unseenFinished.length) {
    const latest = state.unseenFinished.at(-1);
    const prefix = latest.status === 'failed' ? '❌ Có lỗi' : '🔔 Xong';
    document.title = `(${state.unseenFinished.length}) ${prefix}: ${latest.title} — Web Order Video`;
  } else {
    document.title = state.baseTitle;
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.unseenFinished.length) {
    state.unseenFinished = [];
    updateDocumentTitle();
  }
});

const NOTIFY_STATUSES = ['done', 'failed', 'storyboard'];

function notifyOrderComplete(order) {
  const isFailed = order.status === 'failed';
  const isStoryboard = order.status === 'storyboard';
  const title = isFailed ? `Order gặp lỗi: ${order.title}` : isStoryboard ? `Kịch bản chờ duyệt: ${order.title}` : `Hoàn thành: ${order.title}`;
  const body = isFailed
    ? (order.error || 'Hãy kiểm tra lỗi trong chi tiết order.')
    : isStoryboard ? 'Bấm để xem và duyệt kịch bản.' : 'Bấm để xem kết quả.';

  playDoneChime(isFailed);
  showToast({
    title: isFailed ? 'Order gặp lỗi' : isStoryboard ? 'Kịch bản chờ duyệt' : 'Video đã hoàn thành',
    body: order.title,
    href: `#/orders/${order.id}`,
    tone: isFailed ? 'failed' : 'done',
  });

  if (document.hidden) {
    state.unseenFinished.push({ id: order.id, title: order.title, status: order.status });
    updateDocumentTitle();
  }

  if (isNotifyEnabled()) {
    try {
      const n = new Notification(title, { body, tag: `order-done-${order.id}` });
      n.onclick = () => {
        window.focus();
        location.hash = `#/orders/${order.id}`;
        n.close();
      };
    } catch {}
  }
}

function trackOrderTransitions(orders) {
  if (!state.statusesInitialized) {
    state.statusesInitialized = true;
    for (const order of orders) state.knownStatuses.set(order.id, order.status);
    return;
  }
  for (const order of orders) {
    const prev = state.knownStatuses.get(order.id);
    state.knownStatuses.set(order.id, order.status);
    if (prev && ACTIVE.includes(prev) && NOTIFY_STATUSES.includes(order.status)) {
      notifyOrderComplete(order);
    }
  }
}

function trackSingleOrderTransition(order) {
  if (!state.statusesInitialized) return;
  const prev = state.knownStatuses.get(order.id);
  state.knownStatuses.set(order.id, order.status);
  if (prev && ACTIVE.includes(prev) && NOTIFY_STATUSES.includes(order.status)) {
    notifyOrderComplete(order);
  }
}

const THEME_STORAGE_KEY = 'bltk_theme';
const THEMES = [
  { key: 'teal', name: 'Xanh teal', light: '#E6F2F0', dark: '#0D9488' },
  { key: 'nau-cam', name: 'Nâu cam', light: '#FAE8CC', dark: '#C45D13' },
  { key: 'nau-kem', name: 'Nâu kem', light: '#E9DECC', dark: '#8A6240' },
  { key: 'xanh-khoi', name: 'Xanh khói', light: '#E4E9F0', dark: '#44688E' },
  { key: 'bac-ha', name: 'Bạc hà', light: '#DFEEE3', dark: '#35795B' },
  { key: 'oai-huong', name: 'Oải hương', light: '#E6E0F2', dark: '#6C55A3' },
  { key: 'hong-dat', name: 'Hồng đất', light: '#F6E3E1', dark: '#A2574F' },
  { key: 'xam-khoi', name: 'Xám khói', light: '#ECEEF0', dark: '#565E66' },
  { key: 'xanh-reu', name: 'Xanh rêu', light: '#DFEBDB', dark: '#255D28' },
];

function currentTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return THEMES.some((t) => t.key === saved) ? saved : 'teal';
  } catch {
    return 'teal';
  }
}

function applyTheme(key) {
  const valid = THEMES.some((t) => t.key === key) ? key : 'teal';
  if (valid === 'teal') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = valid;
  try { localStorage.setItem(THEME_STORAGE_KEY, valid); } catch {}
}

applyTheme(currentTheme());

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', name === 'play' ? 'icon icon-solid' : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const brandMark = () => h('span', { class: 'brand-mark' }, icon('play'));

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const isForm = body instanceof FormData;
  const res = await fetch(`${path === '/login' ? '/api' : API_BASE}${path}`, {
    method,
    headers: {
      'x-app-request': '1',
      ...(body !== undefined && !isForm && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : (isForm ? body : JSON.stringify(body)),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') showLogin();
    throw new ApiError(res.status, data.error || 'Có lỗi xảy ra.');
  }
  return data;
}

function uploadFiles(orderId, roll, files, onProgress) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const file of files) form.append('files', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/orders/${orderId}/files?roll=${roll}`);
    xhr.setRequestHeader('x-app-request', '1');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON error body */ }
      if (xhr.status < 300) resolve(data);
      else reject(new Error(data.error || 'Upload thất bại.'));
    };
    xhr.onerror = () => reject(new Error('Mất kết nối khi upload.'));
    xhr.send(form);
  });
}

const formatSize = (bytes) => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
};

// SQLite stores UTC without a zone marker.
const sqliteTime = (value) => new Date(`${value.replace(' ', 'T')}Z`).getTime();

const formatElapsed = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const hours = Math.floor(minutes / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return hours ? `${hours}:${pad(minutes % 60)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
};

// Claude reports in Markdown; only bold and inline code matter here, and nothing is parsed as HTML.
// Links point at paths on the server machine, so only their label is shown.
const inlineText = (value) => value.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\))/).map((part) => {
  const link = part.match(/^\[([^\]\n]+)\]\([^)\n]+\)$/);
  if (link) return h('code', {}, link[1]);
  if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return h('strong', {}, part.slice(2, -2));
  if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return h('code', {}, part.slice(1, -1));
  return part;
});

const richText = (value) => value.split('\n').map((line, index) => {
  const heading = line.match(/^#{1,6}\s+(.*)$/);
  return [index ? '\n' : null, heading ? h('strong', { class: 'md-heading' }, inlineText(heading[1])) : inlineText(line)];
});

function workImageUrl(rawSrc, threadId) {
  if (!threadId) return null;
  let s = String(rawSrc ?? '').trim().replaceAll('\\', '/');
  if (!s || /^(?:https?:|data:|javascript:|file:|\/\/)/i.test(s)) return null;
  const workMatch = s.match(/(?:^|\/)chat-work\/thread-(\d+)\/(.+)$/i);
  if (workMatch) {
    if (Number(workMatch[1]) !== Number(threadId)) return null;
    s = workMatch[2];
  }
  s = s.replace(/^\.?\//, '');
  if (!s || s.includes('..') || /^[a-zA-Z]:/.test(s) || !/\.(png|jpe?g|webp|gif)$/i.test(s)) return null;
  return `${API_BASE}/chats/${threadId}/work-file?path=${encodeURIComponent(s)}`;
}

const CHAT_IMG_EXT = /\.(png|jpe?g|webp|gif)$/i;
const CHAT_VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv)$/i;
const CHAT_AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg)$/i;

function chatMediaKind(att) {
  if (att?.kind === 'image' || att?.kind === 'video' || att?.kind === 'audio') return att.kind;
  const name = String(att?.name ?? '');
  if (CHAT_IMG_EXT.test(name)) return 'image';
  if (CHAT_VIDEO_EXT.test(name)) return 'video';
  if (CHAT_AUDIO_EXT.test(name)) return 'audio';
  return null;
}

function openChatMediaModal({ url, kind = 'image', title = '' }) {
  const label = title || (kind === 'video' ? 'Xem video' : kind === 'audio' ? 'Nghe âm thanh' : 'Ảnh xem trước');
  const downloadName = /\.[a-z0-9]{2,5}$/i.test(title) ? title : '';
  const badgeIcon = kind === 'video' ? 'video' : kind === 'audio' ? 'volume' : 'eye';
  const stage = h('div', { class: `chat-media-stage is-${kind}` });
  let mediaEl = null;
  let closed = false;

  const showLoadError = () => {
    if (closed) return;
    stage.classList.remove('is-zoomed');
    stage.replaceChildren(h('div', { class: 'chat-media-error' },
      icon('alert'),
      h('p', {}, kind === 'video'
        ? 'Trình duyệt không phát trực tiếp được định dạng video này.'
        : kind === 'audio'
          ? 'Trình duyệt không phát trực tiếp được tệp âm thanh này.'
          : 'Không tải được ảnh xem trước.'),
      h('a', { class: 'button small', href: url, download: downloadName }, icon('download'), 'Tải về máy')));
  };

  if (kind === 'video') {
    mediaEl = h('video', { class: 'chat-media-video', src: url, controls: true, autoplay: true, playsInline: true, preload: 'metadata' });
    mediaEl.addEventListener('error', showLoadError);
    stage.append(mediaEl);
  } else if (kind === 'audio') {
    mediaEl = h('audio', { class: 'chat-media-audio', src: url, controls: true, autoplay: true, preload: 'metadata' });
    mediaEl.addEventListener('error', showLoadError);
    stage.append(h('div', { class: 'chat-media-audio-card' },
      h('div', { class: 'chat-media-audio-icon', 'aria-hidden': 'true' }, icon('volume')),
      h('div', { class: 'chat-media-audio-name', title: label }, label),
      mediaEl));
  } else {
    mediaEl = h('img', { class: 'chat-media-img', src: url, alt: label, title: 'Bấm để phóng to / thu nhỏ' });
    mediaEl.addEventListener('click', () => stage.classList.toggle('is-zoomed'));
    mediaEl.addEventListener('error', showLoadError);
    stage.append(mediaEl);
  }

  const closeModal = () => modal.close();
  const modal = h('dialog', { class: `chat-media-dialog is-${kind}`, 'aria-label': label },
    h('div', { class: 'chat-media-shell' },
      h('div', { class: 'chat-media-head' },
        h('div', { class: 'chat-media-title-wrap' },
          h('span', { class: 'chat-media-badge', 'aria-hidden': 'true' }, icon(badgeIcon)),
          h('span', { class: 'chat-media-title', title: label }, label)),
        h('div', { class: 'chat-media-actions' },
          h('a', { class: 'chat-media-action', href: url, download: downloadName, title: 'Tải về', 'aria-label': 'Tải về' }, icon('download')),
          h('button', { type: 'button', class: 'chat-media-close', title: 'Đóng (Esc)', 'aria-label': 'Đóng', onclick: closeModal }, icon('close')))),
      stage));

  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  modal.addEventListener('close', () => {
    closed = true;
    if (mediaEl && (kind === 'video' || kind === 'audio')) {
      mediaEl.pause();
      mediaEl.removeAttribute('src');
      mediaEl.load();
    }
    modal.remove();
  }, { once: true });

  document.body.append(modal);
  modal.showModal();
}

function onChatMediaClick(item) {
  return (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    openChatMediaModal(item);
  };
}

function makeMdFigure(alt, url) {
  const img = h('img', { class: 'chat-md-img', src: url, alt: alt || 'Ảnh xem trước', loading: 'lazy' });
  const figure = h('figure', { class: 'chat-md-figure' },
    h('a', {
      class: 'chat-md-img-link',
      href: url,
      title: alt || 'Xem ảnh cỡ lớn',
      onclick: onChatMediaClick({ url, kind: 'image', title: alt || 'Ảnh xem trước' }),
    }, img),
    alt ? h('figcaption', { class: 'chat-md-caption' }, alt) : null);
  img.addEventListener('error', () => {
    figure.replaceChildren(h('code', {}, alt || 'Không tải được ảnh'));
  });
  return figure;
}

function mdInline(value, opts = {}) {
  const str = String(value ?? '');
  if (!str) return [];
  const out = [];
  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf) {
      out.push(buf);
      buf = '';
    }
  };
  while (i < str.length) {
    if (str[i] === '`') {
      const end = str.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push(h('code', {}, str.slice(i + 1, end)));
        i = end + 1;
        continue;
      }
    }
    if (str[i] === '!' && str[i + 1] === '[') {
      const closeBracket = str.indexOf(']', i + 2);
      if (closeBracket >= i + 2 && str[closeBracket + 1] === '(') {
        const closeParen = str.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const alt = str.slice(i + 2, closeBracket).trim();
          const src = str.slice(closeBracket + 2, closeParen).trim();
          const url = workImageUrl(src, opts.threadId);
          flush();
          if (url) out.push(makeMdFigure(alt, url));
          else out.push(h('code', {}, alt || src));
          i = closeParen + 1;
          continue;
        }
      }
    }
    if (str[i] === '[') {
      const closeBracket = str.indexOf(']', i + 1);
      if (closeBracket > i + 1 && str[closeBracket + 1] === '(') {
        const closeParen = str.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = str.slice(i + 1, closeBracket);
          const href = str.slice(closeBracket + 2, closeParen).trim();
          flush();
          if (/^https?:\/\//i.test(href)) {
            out.push(h('a', { class: 'md-link', href, target: '_blank', rel: 'noopener noreferrer' }, mdInline(label, opts)));
          } else {
            out.push(h('code', {}, label));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }
    if (str[i] === '*' && str[i + 1] === '*') {
      let end = str.indexOf('**', i + 2);
      if (end > i + 2) {
        if (str[end + 2] === '*') end += 1;
        flush();
        out.push(h('strong', {}, mdInline(str.slice(i + 2, end), opts)));
        i = end + 2;
        continue;
      }
    }
    if (str[i] === '~' && str[i + 1] === '~') {
      const end = str.indexOf('~~', i + 2);
      if (end > i + 2) {
        flush();
        out.push(h('del', {}, mdInline(str.slice(i + 2, end), opts)));
        i = end + 2;
        continue;
      }
    }
    if (str[i] === '*' && str[i + 1] !== '*' && str[i + 1] && str[i + 1] !== ' ') {
      let end = i + 1;
      let found = -1;
      while (end < str.length) {
        if (str[end] === '`') {
          const closeTick = str.indexOf('`', end + 1);
          end = closeTick > end ? closeTick + 1 : end + 1;
          continue;
        }
        if (str[end] === '*' && str[end - 1] !== ' ' && str[end + 1] !== '*') {
          found = end;
          break;
        }
        end += 1;
      }
      if (found > i + 1) {
        flush();
        out.push(h('em', {}, mdInline(str.slice(i + 1, found), opts)));
        i = found + 1;
        continue;
      }
    }
    buf += str[i];
    i += 1;
  }
  flush();
  return out;
}

const MD_FENCE = /^\s*```([a-zA-Z0-9_+-]*)\s*$/;
const MD_HR = /^\s*(?:---+|___+|\*\*\*+)\s*$/;
const MD_HEADING = /^(#{1,6})\s+(.+)$/;
const MD_QUOTE = /^\s*>\s?(.*)$/;
const MD_LIST = /^(\s*)(?:([-*•])|(\d+)\.)\s+(.*)$/;
const MD_IMAGE = /^\s*!\[([^\]]*)\]\(([^)\n]+)\)\s*$/;
const MD_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((cell) => cell.trim());
}

function isTableStart(lines, i) {
  return i + 1 < lines.length && lines[i].includes('|') && MD_TABLE_SEP.test(lines[i + 1]);
}

function isBlockStart(lines, i) {
  const line = lines[i];
  return MD_FENCE.test(line)
    || MD_HR.test(line)
    || MD_HEADING.test(line)
    || MD_QUOTE.test(line)
    || MD_LIST.test(line)
    || MD_IMAGE.test(line)
    || isTableStart(lines, i);
}

function makeCodeBlock(lang, codeText) {
  const copyLabel = h('span', {}, 'Sao chép');
  const copyBtn = h('button', {
    type: 'button',
    class: 'ghost small md-code-copy',
    title: 'Sao chép đoạn code',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(codeText);
        copyLabel.textContent = 'Đã chép';
        copyBtn.classList.add('is-copied');
        setTimeout(() => {
          copyLabel.textContent = 'Sao chép';
          copyBtn.classList.remove('is-copied');
        }, 1500);
      } catch {
        showToast({ title: 'Không sao chép được', body: 'Trình duyệt chặn quyền clipboard.', tone: 'failed' });
      }
    },
  }, icon('copy'), copyLabel);
  return h('div', { class: 'md-code-block' },
    h('div', { class: 'md-code-head' },
      h('span', { class: 'md-code-lang' }, lang || 'code'),
      copyBtn),
    h('pre', { class: 'md-pre' }, h('code', {}, codeText)));
}

function renderMarkdown(value, opts = {}) {
  const raw = String(value ?? '').replace(/\r\n?/g, '\n');
  if (!raw.trim()) return [];
  const lines = raw.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Standalone image block (only relative workDir images served via /api/chats/:id/work-file)
    const imgMatch = line.match(MD_IMAGE);
    if (imgMatch) {
      const alt = imgMatch[1].trim();
      const url = workImageUrl(imgMatch[2].trim(), opts.threadId);
      blocks.push(url ? makeMdFigure(alt, url) : h('p', { class: 'md-p' }, h('code', {}, alt || imgMatch[2].trim())));
      i += 1;
      continue;
    }

    // Fenced code block (also tolerates unclosed fence while streaming)
    const fence = line.match(MD_FENCE);
    if (fence) {
      const lang = fence[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(makeCodeBlock(lang, codeLines.join('\n')));
      continue;
    }

    // Horizontal rule
    if (MD_HR.test(line)) {
      blocks.push(h('hr', { class: 'md-hr' }));
      i += 1;
      continue;
    }

    // Heading
    const heading = line.match(MD_HEADING);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      blocks.push(h(`h${level + 2 > 6 ? 6 : level + 2}`, { class: `md-h md-h${level}` }, mdInline(heading[2].trim(), opts)));
      i += 1;
      continue;
    }

    // Blockquote
    if (MD_QUOTE.test(line)) {
      const quoteLines = [];
      while (i < lines.length && MD_QUOTE.test(lines[i])) {
        quoteLines.push(lines[i].match(MD_QUOTE)[1]);
        i += 1;
      }
      blocks.push(h('blockquote', { class: 'md-quote' }, renderMarkdown(quoteLines.join('\n'), opts)));
      continue;
    }

    // Pipe table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      const aligns = splitTableRow(lines[i + 1]).map((cell) => {
        if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
        if (cell.endsWith(':')) return 'right';
        return 'left';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !MD_FENCE.test(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const colCount = Math.max(headers.length, ...rows.map((r) => r.length));
      const headRow = h('tr', {}, ...Array.from({ length: colCount }, (_, c) => h('th', {
        style: aligns[c] && aligns[c] !== 'left' ? `text-align:${aligns[c]}` : null,
      }, mdInline(headers[c] ?? '', opts))));
      const bodyRows = rows.map((row) => h('tr', {}, ...Array.from({ length: colCount }, (_, c) => h('td', {
        style: aligns[c] && aligns[c] !== 'left' ? `text-align:${aligns[c]}` : null,
      }, mdInline(row[c] ?? '', opts)))));
      blocks.push(h('div', { class: 'md-table-wrap' },
        h('table', { class: 'md-table' },
          h('thead', {}, headRow),
          bodyRows.length ? h('tbody', {}, ...bodyRows) : null)));
      continue;
    }

    // Lists (unordered & ordered with nesting)
    if (MD_LIST.test(line)) {
      const rootLists = [];
      const stack = []; // { indent, tag, el, lastLi }
      while (i < lines.length) {
        const m = lines[i].match(MD_LIST);
        if (!m) break;
        const indent = m[1].replace(/\t/g, '  ').length;
        const tag = m[3] ? 'ol' : 'ul';
        const content = m[4];
        while (stack.length > 1 && indent < stack[stack.length - 1].indent) {
          stack.pop();
        }
        const top = stack[stack.length - 1];
        if (!top || indent > top.indent) {
          const listEl = h(tag, { class: `md-list is-${tag}` });
          if (top?.lastLi) top.lastLi.append(listEl);
          else rootLists.push(listEl);
          stack.push({ indent, tag, el: listEl, lastLi: null });
        } else if (top.tag !== tag) {
          stack.pop();
          const parent = stack[stack.length - 1];
          const listEl = h(tag, { class: `md-list is-${tag}` });
          if (parent?.lastLi) parent.lastLi.append(listEl);
          else rootLists.push(listEl);
          stack.push({ indent, tag, el: listEl, lastLi: null });
        }
        const li = h('li', {}, mdInline(content, opts));
        stack[stack.length - 1].el.append(li);
        stack[stack.length - 1].lastLi = li;
        i += 1;
      }
      blocks.push(...rootLists);
      continue;
    }

    // Paragraph (preserve single line breaks inside prose/scripts)
    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      para.push(lines[i]);
      i += 1;
    }
    const children = [];
    para.forEach((pLine, idx) => {
      if (idx > 0) children.push(h('br'));
      children.push(...mdInline(pLine, opts));
    });
    blocks.push(h('p', { class: 'md-p' }, children));
  }

  return blocks;
}

const errorBox = () => h('p', { class: 'error', role: 'alert', hidden: true });
function showError(box, err) {
  box.textContent = err.message;
  box.hidden = false;
}

function ask(message, confirmLabel, danger = false) {
  return new Promise((resolve) => {
    let answer = false;
    dialog.addEventListener('close', () => resolve(answer), { once: true });
    dialog.replaceChildren(h('div', {},
      h('p', { class: 'ask' }, message),
      h('div', { class: 'row end' },
        h('button', { type: 'button', onclick: () => dialog.close() }, 'Thôi'),
        h('button', {
          type: 'button',
          class: danger ? 'danger-solid' : 'primary',
          onclick: () => {
            answer = true;
            dialog.close();
          },
        }, confirmLabel))));
    dialog.showModal();
  });
}

function sidebarWaveSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 360 480');
  svg.setAttribute('preserveAspectRatio', 'xMinYMax slice');
  svg.setAttribute('class', 'sidebar-wave');
  svg.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS(ns, 'defs');
  const makeGrad = (id, stops) => {
    const g = document.createElementNS(ns, 'linearGradient');
    g.setAttribute('id', id);
    g.setAttribute('x1', '0');
    g.setAttribute('y1', '0');
    g.setAttribute('x2', '.4');
    g.setAttribute('y2', '1');
    for (const [offset, color, opacity] of stops) {
      const s = document.createElementNS(ns, 'stop');
      s.setAttribute('offset', offset);
      s.setAttribute('stop-color', color);
      s.setAttribute('stop-opacity', opacity);
      g.append(s);
    }
    return g;
  };
  defs.append(
    makeGrad('w1', [['0', '#4BB2E0', '.52'], ['.45', '#2878B4', '.20'], ['1', '#1C5C96', '.06']]),
    makeGrad('w2', [['0', '#3FE2D4', '.60'], ['.4', '#17A3A8', '.22'], ['1', '#0C8C92', '.06']]),
  );
  const p1 = document.createElementNS(ns, 'path');
  p1.setAttribute('d', 'M0 98 C 75 115 125 235 195 300 C 245 346 285 353 315 348 C 335 344 350 355 360 362 L360 480 L0 480 Z');
  p1.setAttribute('fill', 'url(#w1)');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M0 240 C 70 262 115 345 185 388 C 230 415 270 421 305 415 C 330 410 348 424 360 430 L360 480 L0 480 Z');
  p2.setAttribute('fill', 'url(#w2)');
  svg.append(defs, p1, p2);
  return svg;
}

// Login

function showLogin() {
  state.authed = false;
  page = null;
  clearTimeout(pollTimer);
  if (dialog.open) dialog.close();
  const error = errorBox();
  const username = h('input', { name: 'username', autocomplete: 'username', placeholder: 'admin', required: true, autocapitalize: 'none', spellcheck: false });
  const password = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const eyeIcon = h('span', { style: 'display:inline-flex' }, icon('eye'));
  const eyeBtn = h('button', {
    type: 'button',
    class: 'pw-eye',
    'aria-label': 'Hiện hoặc ẩn mật khẩu',
    title: 'Hiện mật khẩu',
    onclick: () => {
      const hidden = password.type === 'password';
      password.type = hidden ? 'text' : 'password';
      eyeIcon.replaceChildren(icon(hidden ? 'eyeOff' : 'eye'));
      eyeBtn.title = hidden ? 'Ẩn mật khẩu' : 'Hiện mật khẩu';
      password.focus();
    },
  }, eyeIcon);
  root.replaceChildren(h('div', { class: 'login-wrap' },
    h('form', {
      class: 'login card',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('/login', { method: 'POST', body: { username: username.value, password: password.value } });
          location.reload();
        } catch (err) {
          showError(error, err);
        }
      },
    },
    h('div', { class: 'login-head' }, brandMark(), h('h1', {}, 'Web Order Video')),
    error,
    h('label', { class: 'field' }, h('span', {}, 'Tên đăng nhập'), username),
    h('label', { class: 'field' }, h('span', {}, 'Mật khẩu'), h('div', { class: 'pw-wrap' }, password, eyeBtn)),
    h('button', { class: 'primary btn-big', type: 'submit' }, 'Đăng nhập'))));
  username.focus();
}

// Shell and routing

function renderNotifyButton() {
  if (!notificationsSupported()) return null;
  const btn = h('button', { type: 'button', class: 'topbar-notify' });
  const sync = () => {
    const perm = Notification.permission;
    const enabled = isNotifyEnabled();
    if (perm === 'denied') {
      btn.className = 'topbar-notify is-denied';
      btn.title = 'Trình duyệt đang chặn thông báo. Hãy cho phép trong cài đặt trang web.';
      btn.replaceChildren(icon('bellOff'), h('span', {}, 'Đã chặn thông báo'));
    } else if (perm === 'default') {
      btn.className = 'topbar-notify is-prompt';
      btn.title = 'Nhận thông báo desktop khi video edit xong';
      btn.replaceChildren(icon('bell'), h('span', {}, 'Bật thông báo'));
    } else if (enabled) {
      btn.className = 'topbar-notify is-on';
      btn.title = 'Đang bật thông báo khi video xong (bấm để tắt)';
      btn.replaceChildren(icon('bell'), h('span', {}, 'Thông báo: Bật'));
    } else {
      btn.className = 'topbar-notify is-off';
      btn.title = 'Thông báo đang tắt (bấm để bật)';
      btn.replaceChildren(icon('bellOff'), h('span', {}, 'Thông báo: Tắt'));
    }
  };
  btn.addEventListener('click', async () => {
    if (Notification.permission === 'default') {
      const result = await Notification.requestPermission().catch(() => 'default');
      if (result === 'granted') {
        setNotificationPref('on');
        showToast({ title: 'Đã bật thông báo', body: 'Sẽ báo ngay khi có video xong.', tone: 'done' });
      }
      sync();
    } else if (Notification.permission === 'granted') {
      setNotificationPref(notificationPref() === 'off' ? 'on' : 'off');
      sync();
    } else {
      showToast({
        title: 'Thông báo đang bị trình duyệt chặn',
        body: 'Bấm biểu tượng ổ khoá cạnh thanh địa chỉ để cho phép Thông báo.',
        tone: 'failed',
      });
    }
  });
  sync();
  return btn;
}

function applySidebarStats() {
  if (!shellRefs) return;
  const { activeOrderCount: active, runningOrderCount: running, queuedOrderCount: queued } = state;
  const badges = [shellRefs.navEditBadge];
  for (const badge of badges) {
    badge.hidden = active === 0;
    badge.textContent = String(active);
    badge.classList.toggle('is-running', running > 0);
  }
  if (shellRefs.sidefoot) {
    if (active > 0) {
      const parts = [
        running > 0 ? `${running} đang chạy` : null,
        queued > 0 ? `${queued} xếp hàng` : null,
      ].filter(Boolean).join(' · ');
      shellRefs.sidefoot.replaceChildren(
        h('a', { class: 'sidefoot-status is-active', href: '#/sessions' },
          h('span', { class: `sidefoot-dot ${running > 0 ? 'is-running' : ''}` }),
          h('span', {}, parts)));
    } else {
      shellRefs.sidefoot.replaceChildren(
        h('span', { class: 'sidefoot-status' },
          h('span', { class: 'sidefoot-dot' }),
          h('span', {}, 'Hệ thống sẵn sàng')));
    }
  }
}

function syncGlobalOrders(orders) {
  state.orders = orders;
  state.runningOrderCount = orders.filter((o) => o.status === 'running').length;
  state.queuedOrderCount = orders.filter((o) => o.status === 'queued').length;
  state.activeOrderCount = state.runningOrderCount + state.queuedOrderCount;
  trackOrderTransitions(orders);
  applySidebarStats();
}

function shell(content, { title = 'Web Order Video', navKey = 'edit', back = null, subnavExtra = null } = {}) {
  const inEdit = navKey === 'edit';
  const navEditBadge = h('span', { class: 'nav-badge', hidden: true });
  const sidefoot = h('div', { class: 'sidefoot' });

  const userName = ME.name || 'Admin';
  state.baseTitle = title === 'Web Order Video' ? title : `${title} — Web Order Video`;
  updateDocumentTitle();

  shellRefs = { navEditBadge, sidefoot };

  const editNav = h('a', { href: '#/orders', class: inEdit ? 'on' : '' }, icon('edit'), h('span', { class: 'nav-label' }, 'Edit video'), navEditBadge);
  const chatNav = h('a', { href: '#/chat', class: navKey === 'chat' ? 'on' : '' }, icon('troly'), h('span', { class: 'nav-label' }, 'Trợ lý AI'));

  root.replaceChildren(h('div', { class: 'app' },
    h('nav', { class: 'sidebar' },
      sidebarWaveSvg(),
      h('a', { class: 'logo', href: '#/orders' }, brandMark(), h('span', {}, 'Web Order Video')),
      h('div', { class: 'nav' },
        editNav,
        chatNav,
        h('a', { href: '#/skills', class: navKey === 'skills' ? 'on' : '' }, icon('task'), h('span', { class: 'nav-label' }, 'Skill')),
        h('a', { href: '#/theme', class: navKey === 'theme' ? 'on' : '' }, icon('caidat'), h('span', { class: 'nav-label' }, 'Cài đặt'))),
      sidefoot),
    h('main', { class: 'main' },
      h('header', { class: 'topbar' },
        h('div', { class: 'topbar-left' },
          back ? h('a', { class: 'topbar-back', href: back.href }, icon('back'), back.label) : null,
          h('div', { class: 'topbar-title' }, title)),
        h('div', { class: 'topbar-right' },
          renderNotifyButton(),
          h('span', { class: 'topbar-user' }, 'Xin chào, ', h('b', {}, userName), ' ·'),
          h('button', {
            type: 'button',
            class: 'topbar-logout',
            onclick: async () => {
              await api('/logout', { method: 'POST' });
              location.href = '/';
            },
          }, 'Đăng xuất'))),
      h('div', { class: 'content' }, subnavExtra, content))));

  applySidebarStats();
}

async function show() {
  if (!state.authed) return;
  if (page?.unsaved?.()) {
    if (location.hash === page.hash) return;
    if (!await ask('Phần đang sửa chưa được lưu. Rời trang này?', 'Rời trang')) {
      history.replaceState(null, '', page.hash);
      return;
    }
  }
  if (dialog.open) dialog.close();
  page?.cleanup?.();
  page = null;
  const hash = location.hash || '#/orders';
  const order = hash.match(/^#\/orders\/(\d+)(\/edit)?$/);
  const chatMatch = hash.match(/^#\/chat(?:\/(\d+))?$/);
  try {
    if (hash === '#/theme') await showTheme();
    else if (hash === '#/sessions') await showSessions();
    else if (hash === '#/skills') await showSkills();
    else if (chatMatch) await showChat(chatMatch[1] ? Number(chatMatch[1]) : null);
    else if (order?.[2]) await showOrderEdit(order[1]);
    else if (order) await showOrder(order[1]);
    else await showOrders();
  } catch (err) {
    if (err.status === 404) location.hash = '#/orders';
    else if (err.status !== 401) throw err;
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', show);
window.addEventListener('beforeunload', (e) => { if (page?.unsaved?.()) e.preventDefault(); });

// Home: order form and sheet

const progressOf = (order) => (order.status === 'done' ? 100 : order.progress ?? 0);

// A plain progress element keeps the value readable by screen readers; the number beside it is for everyone else.
function progressBar(order) {
  const percent = progressOf(order);
  return h('div', { class: `progress-row status-${order.status}` },
    h('progress', { max: 100, value: percent, 'aria-label': `Tiến độ ${order.title}` }),
    h('span', { class: 'progress-value' }, `${percent}%`));
}

const statusPill = (status, label = ORDER_STATUS[status]) => h('span', { class: `pill status-${status}` }, label);

async function deleteOrdersFromList(targets) {
  if (!targets.length) return;
  const msg = targets.length === 1
    ? `Xoá order "${targets[0].title}"? File upload và sản phẩm trong app sẽ bị xoá.`
    : `Xoá ${targets.length} order đã chọn? File upload và sản phẩm trong app sẽ bị xoá.`;
  if (!await ask(msg, targets.length === 1 ? 'Xoá order' : `Xoá ${targets.length} order`, true)) return;
  for (const order of targets) {
    await api(`/orders/${order.id}`, { method: 'DELETE' });
    page?.selectedIds?.delete(order.id);
  }
  if (page?.kind === 'orders') {
    const fresh = await api('/orders');
    if (page?.selectedIds?.size === 0) page.selectMode = false;
    updateOrderList(fresh);
  }
}

function sheetRow(order) {
  const active = ACTIVE.includes(order.status);
  const running = order.status === 'running' && order.started_at;
  const demoUrl = order.demo && `${API_BASE}/orders/${order.id}/output?path=${encodeURIComponent(order.demo.path)}&inline=1&v=${order.demo.modified}#t=0.5`;
  const selectMode = Boolean(page?.selectMode);
  const canDelete = order.status !== 'running';
  const checked = selectMode && Boolean(page?.selectedIds?.has(order.id));

  const body = [
    selectMode ? h('input', {
      type: 'checkbox',
      class: 'sheet-check',
      checked,
      disabled: !canDelete,
      'aria-label': `Chọn ${order.title}`,
      onchange: (e) => {
        if (e.target.checked) page.selectedIds.add(order.id);
        else page.selectedIds.delete(order.id);
        updateOrderList(page.orders);
      },
    }) : null,
    h('span', { class: `thumb ${active ? 'is-active' : ''}` },
      demoUrl
        ? h('video', { src: demoUrl, preload: 'metadata', muted: true, playsInline: true, tabIndex: -1, 'aria-hidden': 'true' })
        : h('span', { class: 'thumb-empty' }, icon('film')),
      demoUrl && !active ? h('span', { class: 'thumb-play' }, icon('play')) : null),
    h('span', { class: 'sheet-main' },
      h('span', { class: 'sheet-title', title: order.title }, order.title),
      h('span', { class: 'sheet-meta' }, state.styles[order.style] ?? order.style,
        order.runner ? ` · ${RUNNER_NAMES[order.runner] ?? 'Agent'}` : null,
        order.started_at && order.finished_at ? h('span', { class: 'sheet-duration' }, ` · ${formatElapsed(sqliteTime(order.finished_at) - sqliteTime(order.started_at))}`) : null,
        order.client_name ? ` · Người tạo: ${order.client_name}` : null,
        running ? h('span', { class: 'elapsed', 'data-since': order.started_at }, ` · ${formatElapsed(Date.now() - sqliteTime(order.started_at))}`) : null),
      progressBar(order)),
    h('span', { class: 'sheet-side' },
      statusPill(order.status, statusLabel(order)),
      !selectMode ? h('span', { class: 'sheet-side-actions' },
        order.status === 'done' ? h('span', { class: 'sheet-cta' }, 'Xem kết quả ', h('span', { 'aria-hidden': 'true' }, '→')) : null,
        canDelete ? h('button', {
          type: 'button',
          class: 'sheet-del',
          'aria-label': `Xoá ${order.title}`,
          title: 'Xoá order',
          onclick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            deleteOrdersFromList([order]);
          },
        }, icon('trash')) : null) : null),
  ];

  if (selectMode) {
    return h('label', {
      class: `sheet-row is-select ${checked ? 'is-selected' : ''} ${!canDelete ? 'is-locked' : ''}`,
    }, ...body);
  }
  return h('a', { class: 'sheet-row', href: `#/orders/${order.id}` }, ...body);
}

const SHEET_FILTERS = [
  { key: 'all', label: 'Tất cả', match: () => true },
  { key: 'active', label: 'Đang chạy', match: (o) => ACTIVE.includes(o.status) },
  { key: 'done', label: 'Hoàn thành', match: (o) => o.status === 'done' },
  { key: 'failed', label: 'Có lỗi', match: (o) => o.status === 'failed' },
  { key: 'storyboard', label: 'Chờ duyệt kịch bản', match: (o) => o.status === 'storyboard', optional: true },
  { key: 'pending', label: 'Chưa chạy', match: (o) => o.status === 'pending', optional: true },
  { key: 'cancelled', label: 'Đã huỷ', match: (o) => o.status === 'cancelled', optional: true },
];

function filterOrders(orders) {
  const def = SHEET_FILTERS.find((f) => f.key === state.orderFilter) ?? SHEET_FILTERS[0];
  const q = state.orderSearch.trim().toLowerCase();
  return orders.filter((order) => {
    if (!def.match(order)) return false;
    if (!q) return true;
    const styleLabel = (state.styles[order.style] ?? order.style ?? '').toLowerCase();
    const clientLabel = (order.client_name ?? '').toLowerCase();
    return (
      order.title.toLowerCase().includes(q)
      || styleLabel.includes(q)
      || clientLabel.includes(q)
      || `#${order.id}`.includes(q)
    );
  });
}

function pageRange(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set([1, total, current - 1, current, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const out = [];
  for (const p of sorted) {
    if (out.length && p - out[out.length - 1] > 1) out.push('…');
    out.push(p);
  }
  return out;
}

function renderPagination(currentPage, totalPages, onPageChange, ariaLabel = 'Phân trang danh sách order') {
  if (totalPages <= 1) return null;
  return h('nav', { class: 'sheet-pagination', 'aria-label': ariaLabel },
    h('button', {
      type: 'button',
      class: 'page-btn',
      disabled: currentPage <= 1,
      'aria-label': 'Trang trước',
      onclick: () => onPageChange(currentPage - 1),
    }, '‹'),
    ...pageRange(currentPage, totalPages).map((item) => (item === '…'
      ? h('span', { class: 'page-dots', 'aria-hidden': 'true' }, '…')
      : h('button', {
          type: 'button',
          class: `page-btn ${item === currentPage ? 'on' : ''}`,
          'aria-current': item === currentPage ? 'page' : null,
          onclick: () => onPageChange(item),
        }, String(item)))),
    h('button', {
      type: 'button',
      class: 'page-btn',
      disabled: currentPage >= totalPages,
      'aria-label': 'Trang sau',
      onclick: () => onPageChange(currentPage + 1),
    }, '›'));
}

function renderSheet(orders, totalCount = orders.length, onResetFilter, pagination = null) {
  if (!totalCount) return h('p', { class: 'card empty' }, 'Chưa có order nào. Demo sẽ hiện ở đây sau khi bạn gửi order đầu tiên.');
  if (!orders.length) {
    return h('div', { class: 'card empty' },
      h('p', {}, 'Không có order nào khớp bộ lọc hiện tại.'),
      onResetFilter ? h('button', { type: 'button', class: 'small', onclick: onResetFilter }, 'Xem tất cả') : null);
  }
  return [
    h('div', { class: 'sheet-list' }, orders.map(sheetRow)),
    pagination,
  ];
}

// Browses the shared source library on the server; picked files are copied into the order, not uploaded.
// Admin controls for the source library folder, shared by the library dialog and Settings.
// The pick button opens a dialog on the server machine, so it is offered only to a browser on that machine.
function libraryFolderControls(err, onSaved, pickClass) {
  const save = async (nextPath) => {
    err.hidden = true;
    try {
      const res = await api('/settings/library', { method: 'PATCH', body: { path: nextPath } });
      state.library = Boolean(res.configured);
      showToast({ title: 'Đã lưu thư mục kho', body: res.sourceLibrary || 'Đã bỏ chọn thư mục kho.', tone: 'done' });
      await onSaved(res);
    } catch (e) {
      showError(err, e);
    }
  };
  const pickBtn = state.local ? h('button', {
    type: 'button',
    class: pickClass,
    onclick: async () => {
      pickBtn.disabled = true;
      err.hidden = true;
      try {
        const res = await api('/settings/pick-folder', { method: 'POST', body: {} });
        if (!res.cancelled && res.path) await save(res.path);
      } catch (e) {
        showError(err, e);
      } finally {
        pickBtn.disabled = false;
      }
    },
  }, icon('folder'), 'Chọn thư mục…') : null;
  return { save, pickBtn };
}

async function openLibrary(onPick) {
  const chosen = new Map();
  const error = errorBox();
  const crumbs = h('div', { class: 'library-crumbs small' });
  const list = h('div', { class: 'library-list' });
  const add = h('button', { type: 'button', class: 'primary', disabled: true }, 'Thêm file đã chọn');
  const sync = () => {
    add.disabled = !chosen.size;
    add.textContent = chosen.size ? `Thêm ${chosen.size} file` : 'Thêm file đã chọn';
  };

  let configOpen = false;
  const pathInput = h('input', {
    type: 'text',
    placeholder: IS_MAC ? '/Users/ten-ban/Movies/Kho-video' : 'D:\\Kho-video',
  });
  const configBar = h('div', { class: 'library-config', hidden: true });
  const changeBtn = state.isAdmin ? h('button', {
    type: 'button',
    class: 'ghost small',
    onclick: () => {
      configOpen = !configOpen;
      configBar.hidden = !configOpen;
      if (configOpen) pathInput.focus();
    },
  }, icon('folder'), 'Đổi thư mục kho') : null;

  if (state.isAdmin) {
    const { save, pickBtn } = libraryFolderControls(error, async () => {
      chosen.clear();
      sync();
      configOpen = false;
      configBar.hidden = true;
      await open('');
    }, 'primary small');
    const saveBtn = h('button', {
      type: 'button',
      class: 'ghost small',
      onclick: () => save(pathInput.value),
    }, 'Lưu');
    configBar.replaceChildren(
      h('div', { class: 'library-config-label' }, 'Thư mục kho source', h('span', { class: 'muted' }, ' · áp dụng ngay')),
      h('div', { class: 'row library-config-row' }, pathInput, pickBtn, saveBtn));
  }

  const open = async (dir) => {
    error.hidden = true;
    let data;
    try {
      data = await api(`/library?dir=${encodeURIComponent(dir)}`);
    } catch (err) {
      showError(error, err);
      return;
    }
    if (typeof data.path === 'string') pathInput.value = data.path;
    state.library = Boolean(data.configured);
    if (!data.configured) {
      crumbs.replaceChildren();
      if (state.isAdmin) {
        configOpen = true;
        configBar.hidden = false;
        if (changeBtn) changeBtn.replaceChildren(icon('folder'), 'Chọn thư mục kho');
      }
      list.replaceChildren(h('p', { class: 'muted small' }, state.isAdmin
        ? 'Chưa chọn thư mục kho source. Bấm "Chọn thư mục trên máy..." ở trên hoặc dán đường dẫn thư mục rồi bấm Lưu.'
        : 'Máy chủ chưa cấu hình thư mục kho source.'));
      return;
    }
    if (changeBtn) changeBtn.replaceChildren(icon('folder'), 'Đổi thư mục kho');
    const parts = data.dir ? data.dir.split('/') : [];
    crumbs.replaceChildren(
      h('button', { type: 'button', class: 'link-button', onclick: () => open('') }, 'Kho'),
      ...parts.flatMap((part, i) => [' / ', h('button', { type: 'button', class: 'link-button', onclick: () => open(parts.slice(0, i + 1).join('/')) }, part)]),
      data.path ? h('span', { class: 'muted library-path', title: data.path }, data.path) : null);
    const files = data.items.filter((item) => item.type !== 'dir');
    const boxes = new Map();
    // "Select all" covers the files of this folder only; picks made in other folders stay as they are.
    const all = h('input', {
      type: 'checkbox',
      onchange: (e) => {
        for (const item of files) {
          if (e.target.checked) chosen.set(item.path, item);
          else chosen.delete(item.path);
          boxes.get(item.path).checked = e.target.checked;
        }
        sync();
      },
    });
    const syncAll = () => {
      const count = files.filter((item) => chosen.has(item.path)).length;
      all.checked = count === files.length;
      all.indeterminate = count > 0 && count < files.length;
    };
    list.replaceChildren(
      ...(!data.items.length ? [h('p', { class: 'muted small' }, 'Thư mục này không có video hay file âm thanh.')] : []),
      ...(files.length > 1 ? [h('label', { class: 'library-item library-all' }, all, h('span', { class: 'file-name' }, `Chọn tất cả ${files.length} file trong thư mục này`))] : []),
      ...data.items.map((item) => {
        if (item.type === 'dir') {
          return h('button', { type: 'button', class: 'library-item library-dir', onclick: () => open(item.path) }, icon('folder'), h('span', { class: 'file-name' }, item.name));
        }
        const box = h('input', {
          type: 'checkbox',
          checked: chosen.has(item.path),
          onchange: (e) => {
            if (e.target.checked) chosen.set(item.path, item);
            else chosen.delete(item.path);
            syncAll();
            sync();
          },
        });
        boxes.set(item.path, box);
        return h('label', { class: 'library-item' },
          box,
          h('span', { class: 'file-name', title: item.name }, item.name),
          h('span', { class: 'muted small nowrap' }, formatSize(item.size)));
      }),
      ...(data.more ? [h('p', { class: 'muted small' }, 'Thư mục có quá nhiều mục, chỉ hiện 400 mục đầu. Hãy chia nhỏ thư mục trong kho.')] : []));
    syncAll();
  };
  add.onclick = () => {
    onPick([...chosen.values()].map((item) => ({ name: item.name, size: item.size, library: item.path })));
    dialog.close();
  };
  dialog.addEventListener('close', () => dialog.classList.remove('wide'), { once: true });
  dialog.classList.add('wide');
  dialog.replaceChildren(h('div', { class: 'stack library' },
    h('div', { class: 'storyboard-head' },
      h('h2', {}, 'Chọn từ kho source'),
      h('div', { class: 'row' },
        changeBtn,
        h('button', { type: 'button', class: 'ghost small tl-icon-button', 'aria-label': 'Đóng', onclick: () => dialog.close() }, icon('close')))),
    configBar,
    crumbs,
    error,
    list,
    h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => dialog.close() }, 'Huỷ'), add)));
  dialog.showModal();
  await open('');
}

function rollInput(label, hint, iconName) {
  const picked = [];
  const list = h('div', { class: 'roll-file-list' });
  const summary = h('div', { class: 'roll-file-summary' });
  const wrap = h('div', { class: 'roll-picked' }, summary, list);
  wrap.hidden = true;

  const renderPicked = () => {
    if (!picked.length) {
      wrap.hidden = true;
      list.replaceChildren();
      summary.replaceChildren();
      return;
    }
    wrap.hidden = false;
    const totalSize = picked.reduce((sum, f) => sum + (f.size || 0), 0);
    summary.replaceChildren(...[
      h('span', { class: 'muted small' }, `${picked.length} file • ${formatSize(totalSize)}`),
      picked.length > 1 ? h('button', {
        type: 'button',
        class: 'ghost small roll-clear-all',
        onclick: () => {
          picked.length = 0;
          renderPicked();
        },
      }, 'Bỏ tất cả') : null,
    ].filter(Boolean));

    list.replaceChildren(...picked.map((file, index) => h('div', { class: 'file-row' },
      h('span', { class: 'file-name', title: file.name }, file.name),
      h('span', { class: 'muted small nowrap' }, formatSize(file.size)),
      h('button', {
        type: 'button',
        class: 'ghost small',
        title: 'Bỏ file này',
        onclick: () => {
          picked.splice(index, 1);
          renderPicked();
        },
      }, 'Bỏ'))));
  };
  // Picking the same file twice (library dialog reopened, a file dragged in again) would add it to the order twice.
  const keyOf = (file) => file.library ? `lib:${file.library}` : file.local ? `local:${file.local}` : `${file.name}|${file.size}|${file.lastModified}`;
  const addFiles = (incoming) => {
    const seen = new Set(picked.map(keyOf));
    const files = incoming.filter((file) => !seen.has(keyOf(file)) && seen.add(keyOf(file)));
    picked.push(...files);
    renderPicked();
    if (files.length) section.dispatchEvent(new CustomEvent('source', { detail: files[0].name }));
  };

  let picking = false;
  const fileInput = h('input', {
    type: 'file',
    multiple: true,
    class: 'visually-hidden',
    // On the editor's own machine the system dialog gives real paths, so the footage is used where it lies.
    onclick: (e) => {
      if (!state.local) return;
      e.preventDefault();
      if (picking) return;
      picking = true;
      api('/local-files/pick', { method: 'POST', body: {} })
        .then(({ files }) => addFiles(files.map((f) => ({ name: f.name, size: f.size, local: f.path }))))
        .catch((err) => showToast({ title: err.message, body: 'Hãy kéo thả file vào ô này.', tone: 'failed' }))
        .finally(() => { picking = false; });
    },
    onchange: () => {
      addFiles([...fileInput.files]);
      fileInput.value = '';
    },
  });
  const drop = h('label', {
    class: 'dropzone',
    ondragover: (e) => {
      e.preventDefault();
      drop.classList.add('over');
    },
    ondragleave: () => drop.classList.remove('over'),
    ondrop: (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      addFiles([...e.dataTransfer.files]);
    },
  }, fileInput, icon('upload'), 'Kéo file hoặc bấm để chọn');
  const fromLibrary = (state.library || state.isAdmin) ? h('button', {
    type: 'button',
    class: 'ghost small roll-library',
    onclick: () => openLibrary(addFiles),
  }, icon('folder'), 'Chọn từ kho') : null;
  const section = h('section', { class: 'roll' },
    h('h3', {},
      h('span', { class: 'roll-label' },
        h('span', { class: `roll-chip roll-chip-${label[0].toLowerCase()}` }, icon(iconName)),
        label),
      h('span', { class: 'muted' }, hint)),
    drop,
    fromLibrary,
    wrap);

  return {
    section,
    picked,
    renderPicked,
  };
}

const BRIEF_MAX = 5000;
const ROLL_NAMES = { a: 'A-roll', b: 'B-roll', v: 'giọng đọc' };
// Hint text sits behind a "?" button: click "?" to toggle it, so the form stays short.
let helpSeq = 0;
function closeHelpTips(except = null) {
  for (const openWrap of document.querySelectorAll('.help-wrap.open')) {
    if (openWrap === except) continue;
    openWrap.classList.remove('open');
    openWrap.querySelector('.help-tip')?.setAttribute('aria-expanded', 'false');
  }
}
document.addEventListener('click', (e) => {
  if (!e.target.closest?.('.help-wrap')) closeHelpTips();
  if (!e.target.closest?.('.agent-select, .chat-select')) closeAgentSelects();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeHelpTips();
    closeAgentSelects();
  }
});
// Names and sizes of a dropped folder's first entries, enough for the server to tell it apart from a namesake.
async function folderFingerprint(dirEntry) {
  const batch = await new Promise((resolve, reject) => dirEntry.createReader().readEntries(resolve, reject));
  const sample = batch.filter((e) => !['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(e.name)).slice(0, 30);
  return Promise.all(sample.map(async (e, i) => {
    if (e.isDirectory || i >= 5) return { name: e.name, dir: e.isDirectory };
    const file = await new Promise((resolve, reject) => e.file(resolve, reject));
    return { name: e.name, dir: false, size: file.size };
  }));
}

function closeAgentSelects(except = null) {
  for (const openSelect of document.querySelectorAll('.agent-select.open, .chat-select.open')) {
    if (openSelect === except) continue;
    openSelect.classList.remove('open');
    openSelect.querySelector('.agent-select-btn, .chat-select-btn')?.setAttribute('aria-expanded', 'false');
  }
}
window.addEventListener('resize', () => closeHelpTips());
function positionHelpPop(btn, pop) {
  pop.style.left = '';
  pop.style.top = '';
  pop.style.transform = '';
  const pad = 12;
  const gap = 8;
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const btnRect = btn.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();

  // Default: appear to the right of the "?" button. Fall back below/above only if right space is clipped (e.g. mobile).
  if (popRect.right > window.innerWidth - pad) {
    pop.style.transform = 'none';
    pop.style.left = '0px';
    pop.style.top = '0px';
    const origin = pop.getBoundingClientRect();
    const spaceBelow = window.innerHeight - btnRect.bottom - pad - gap;
    const spaceAbove = btnRect.top - pad - gap;
    const openAbove = origin.height > spaceBelow && spaceAbove > spaceBelow;
    const targetLeft = Math.min(Math.max(pad, btnRect.left - 6), Math.max(pad, window.innerWidth - origin.width - pad));
    const targetTop = openAbove
      ? Math.max(pad, btnRect.top - origin.height - gap)
      : Math.min(btnRect.bottom + gap, Math.max(pad, window.innerHeight - origin.height - pad));
    pop.style.left = `${Math.round((targetLeft - origin.left) / zoom)}px`;
    pop.style.top = `${Math.round((targetTop - origin.top) / zoom)}px`;
    return;
  }

  let dy = 0;
  if (popRect.bottom > window.innerHeight - pad) dy = (window.innerHeight - pad) - popRect.bottom;
  else if (popRect.top < pad) dy = pad - popRect.top;
  if (dy !== 0) {
    pop.style.transform = `translateY(calc(-50% + ${Math.round(dy / zoom)}px))`;
  }
}
function renderHelpContent(pop, content) {
  if (typeof content === 'string') {
    pop.textContent = content;
    return;
  }
  const nodes = [];
  if (content?.lead) nodes.push(h('p', { class: 'help-lead' }, content.lead));
  if (content?.items?.length) {
    nodes.push(h('ul', { class: 'help-list' }, content.items.map((item) => h('li', {}, item))));
  }
  pop.replaceChildren(...nodes);
}
function helpTip(content) {
  const id = `help-pop-${++helpSeq}`;
  const pop = h('span', {
    class: 'help-pop',
    id,
    role: 'tooltip',
    // Keep clicks inside the tooltip from closing it via the document listener.
    onclick: (e) => { e.stopPropagation(); },
  });
  renderHelpContent(pop, content);
  const btn = h('button', {
    type: 'button',
    class: 'help-tip',
    'aria-label': 'Xem gợi ý',
    'aria-expanded': 'false',
    'aria-describedby': id,
    onclick: (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeHelpTips(wrap);
      const isOpen = wrap.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) positionHelpPop(btn, pop);
    },
  }, '?');
  const wrap = h('span', { class: 'help-wrap' }, btn, pop);
  return wrap;
}

const HEX_RE = /^#?[0-9A-Fa-f]{6}$/;
const toHex = (value) => {
  const v = String(value ?? '').trim();
  return HEX_RE.test(v) ? `#${v.replace('#', '').toUpperCase()}` : null;
};

// Text colour slots of the chosen style (declared in its SKILL.md) plus the shared saved colours.
function colorPicker(initial) {
  const picked = { ...initial };
  let slots = [];
  let active = null;
  let presets = [];
  let font = null;
  let wantedFont = null;
  const box = h('div', { class: 'color-picker' });
  const controls = h('div', { class: 'color-controls' });
  const preview = h('div', { class: 'color-preview', 'aria-hidden': 'true' });
  const color = (key) => picked[key] ?? slots.find((s) => s.key === key)?.default;
  const has = (key) => slots.some((s) => s.key === key);
  // A 9:16 mock frame: dark half on top, bright half below, so both kinds of footage show. Keys are the slot names skills use.
  const paint = () => {
    const c = (key, fallback) => (has(key) ? color(key) : fallback);
    const text = c('text', '#FFFFFF');
    const dark = c('dark', '#000000');
    const outline = has('dark') ? `-webkit-text-stroke: 2px ${dark}; paint-order: stroke fill;` : '';
    preview.style.fontFamily = font ? `"${font}", "Be Vietnam Pro", sans-serif` : '';
    preview.replaceChildren(
      h('div', { class: 'cp-top' },
        h('div', { class: 'cp-title', style: `color:${text};${outline}` }, 'TIÊU ĐỀ MẪU'),
        has('accent') ? h('div', { class: 'cp-bar', style: `background:${color('accent')};color:${text}` }, 'GIÁ CHỈ 199K') : null),
      h('div', { class: 'cp-bottom' },
        has('dark') ? h('div', { class: 'cp-title', style: `color:${dark}` }, 'CHỮ NỀN SÁNG') : null,
        has('sub_bg') ? h('div', { class: 'cp-sub', style: `background:${color('sub_bg')}66;color:${text}` }, 'Phụ đề mẫu trên video') : null,
        slots.filter((s) => !['text', 'dark', 'accent', 'sub_bg'].includes(s.key))
          .map((s) => h('div', { class: 'cp-chip', style: `color:${color(s.key)}` }, s.label))),
      h('span', { class: 'cp-note' }, 'Xem trước'));
  };
  const savePresets = async (next) => {
    presets = await api('/color-presets', { method: 'PUT', body: { colors: next } });
    render();
  };
  const row = (slot) => {
    const value = () => picked[slot.key] ?? slot.default;
    const swatch = h('input', { type: 'color', value: value().toLowerCase(), 'aria-label': slot.label });
    const hex = h('input', { class: 'color-hex', value: value(), maxLength: 7, spellcheck: false, 'aria-label': `Mã màu ${slot.label}` });
    const set = (v) => {
      const changed = v !== value();
      picked[slot.key] = v;
      if (changed) box.dispatchEvent(new Event('change', { bubbles: true }));
      swatch.value = v.toLowerCase();
      hex.value = v;
      hex.classList.remove('bad');
      paint();
    };
    swatch.addEventListener('input', () => set(swatch.value.toUpperCase()));
    hex.addEventListener('input', () => {
      const v = toHex(hex.value);
      if (v) { picked[slot.key] = v; swatch.value = v.toLowerCase(); paint(); }
      hex.classList.toggle('bad', !v);
    });
    hex.addEventListener('blur', () => set(value()));
    const el = h('div', { class: `color-row${active === slot.key ? ' on' : ''}`, onfocusin: () => {
      active = slot.key;
      for (const r of box.querySelectorAll('.color-row')) r.classList.toggle('on', r === el);
    } },
      h('span', { class: 'color-label' }, slot.label),
      swatch,
      hex,
      h('button', { type: 'button', class: 'ghost small', title: 'Copy mã màu', onclick: () => navigator.clipboard.writeText(value()) }, 'Copy'),
      h('button', { type: 'button', class: 'ghost small', title: 'Lưu vào màu hay dùng', onclick: () => savePresets([...presets, value()]).catch(() => {}) }, '★ Lưu'),
      h('button', { type: 'button', class: 'ghost small', title: `Về màu mặc định ${slot.default}`, onclick: () => set(slot.default) }, 'Mặc định'));
    el.applyColor = set;
    return el;
  };
  function render() {
    if (!slots.length) { box.replaceChildren(); return; }
    paint();
    if (!slots.some((s) => s.key === active)) active = slots[0].key;
    const rows = slots.map(row);
    const saved = presets.length
      ? h('div', { class: 'color-presets' },
          h('span', { class: 'muted small' }, 'Màu hay dùng (bấm để áp vào ô đang chọn):'),
          presets.map((c) => h('span', { class: 'preset' },
            h('button', { type: 'button', class: 'preset-swatch', style: `background:${c}`, title: c, 'aria-label': `Dùng màu ${c}`,
              onclick: () => rows[slots.findIndex((s) => s.key === active)].applyColor(c) }),
            h('button', { type: 'button', class: 'preset-del', title: `Xoá ${c}`, 'aria-label': `Xoá màu ${c}`,
              onclick: () => savePresets(presets.filter((x) => x !== c)).catch(() => {}) }, '×'))))
      : h('span', { class: 'muted small' }, 'Chưa có màu hay dùng: bấm ★ Lưu để lưu màu đang chọn.');
    controls.replaceChildren(...rows, saved);
    box.replaceChildren(controls, preview);
  }
  api('/color-presets').then((list) => { presets = list; render(); }).catch(() => {});
  box.setSlots = (nextSlots, fontFile) => {
    slots = nextSlots;
    font = null;
    const family = fontFile ? `preview-${fontFile.replace(/\W+/g, '-')}` : null;
    wantedFont = family;
    if (family) {
      const face = new FontFace(family, `url(${API_BASE}/preview-font/${encodeURIComponent(fontFile)})`);
      face.load().then(() => {
        document.fonts.add(face);
        if (wantedFont !== family) return;
        font = family;
        paint();
      }).catch(() => {});
    }
    render();
  };
  box.setStyle = (style) => box.setSlots(state.styleColors[style]?.slots ?? [], state.styleColors[style]?.font);
  // Only colours that differ from the skill default; the rest follow the skill.
  Object.defineProperty(box, 'value', {
    get: () => Object.fromEntries(slots.filter((s) => picked[s.key] && picked[s.key] !== s.default).map((s) => [s.key, picked[s.key]])),
  });
  return box;
}

// Style "learn": the CapCut projects on this machine, or sample videos, to learn the style from, and whether to keep it.
function learnPicker(initial, orderId) {
  const picked = new Set(initial?.projects ?? []);
  // Sample videos: files picked here are sent after the order is saved; `uploaded` are already on the server.
  let uploaded = [...(initial?.videos ?? [])];
  const pickedVideos = [];
  const videoList = h('div', { class: 'roll-file-list' });
  const videoErr = errorBox();
  const sampleName = (stored) => stored.replace(/^[0-9a-f]{8}-/, '');
  const renderVideos = () => {
    videoList.replaceChildren(
      ...uploaded.map((name) => h('div', { class: 'file-row' },
        h('span', { class: 'file-name', title: sampleName(name) }, sampleName(name)),
        h('span', { class: 'muted small nowrap' }, 'đã tải lên'),
        h('button', {
          type: 'button',
          class: 'ghost small',
          onclick: async (e) => {
            e.target.disabled = true;
            videoErr.hidden = true;
            try {
              await api(`/orders/${orderId}/style-samples/${encodeURIComponent(name)}`, { method: 'DELETE' });
              uploaded = uploaded.filter((n) => n !== name);
              renderVideos();
            } catch (err) {
              e.target.disabled = false;
              showError(videoErr, err);
            }
          },
        }, 'Bỏ'))),
      ...pickedVideos.map((file) => h('div', { class: 'file-row' },
        h('span', { class: 'file-name', title: file.name }, file.name),
        h('span', { class: 'muted small nowrap' }, formatSize(file.size)),
        h('button', {
          type: 'button',
          class: 'ghost small',
          onclick: () => { pickedVideos.splice(pickedVideos.indexOf(file), 1); renderVideos(); },
        }, 'Bỏ'))));
  };
  const addVideos = (files) => {
    pickedVideos.push(...[...files].filter((f) => /\.(mp4|mov|m4v|webm)$/i.test(f.name)));
    renderVideos();
  };
  const videoInput = h('input', {
    type: 'file',
    multiple: true,
    accept: 'video/*,.mp4,.mov,.m4v,.webm',
    class: 'visually-hidden',
    onchange: () => { addVideos(videoInput.files); videoInput.value = ''; },
  });
  const videoDrop = h('label', {
    class: 'dropzone',
    ondragover: (e) => { e.preventDefault(); videoDrop.classList.add('over'); },
    ondragleave: () => videoDrop.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); videoDrop.classList.remove('over'); addVideos(e.dataTransfer.files); },
  }, videoInput, icon('upload'), 'Kéo thả video mẫu (MP4, MOV…) vào đây, hoặc bấm để chọn');
  renderVideos();
  const sourceOf = () => sourceBox.querySelector('input:checked').value;
  const sourceBox = h('div', { class: 'learn-source', role: 'radiogroup', 'aria-label': 'Học style từ' },
    [['capcut', 'Project CapCut trên máy', 'folder'], ['video', 'Video mẫu (MP4)', 'film']].map(([value, text, ic]) =>
      h('label', { class: 'learn-source-opt' },
        h('input', {
          type: 'radio',
          name: 'learn-source',
          value,
          class: 'visually-hidden',
          checked: value === (initial && !initial.projects?.length && initial.videos ? 'video' : 'capcut'),
          onchange: () => showSource(),
        }),
        icon(ic),
        h('span', {}, text))));
  const list = h('div', { class: 'learn-projects', role: 'group', 'aria-label': 'Project CapCut mẫu' }, h('p', { class: 'learn-empty' }, 'Đang đọc danh sách project CapCut…'));
  const count = h('span', { class: 'learn-count' });
  const clearBtn = h('button', {
    type: 'button',
    class: 'ghost small learn-clear',
    hidden: true,
    onclick: () => {
      picked.clear();
      showCount();
      if (loaded) render();
    },
  }, 'Bỏ chọn');
  const filter = h('input', { type: 'search', class: 'learn-search', placeholder: 'Tìm theo tên project…', 'aria-label': 'Tìm project CapCut' });
  const searchWrap = h('div', { class: 'learn-search-wrap' }, icon('search'), filter);
  const save = h('input', { type: 'checkbox', checked: Boolean(initial?.save) });
  const label = h('input', { maxLength: 120, value: initial?.label ?? '', placeholder: 'Tên style, ví dụ: BLTK phụ đề nền đen' });
  const labelField = h('label', { class: 'field learn-save-label', hidden: !save.checked }, h('span', {}, 'Tên style khi lưu'), label);
  save.addEventListener('change', () => { labelField.hidden = !save.checked; });
  const showCount = () => {
    count.textContent = picked.size ? `Đã chọn ${picked.size}` : 'Chưa chọn project';
    count.classList.toggle('on', picked.size > 0);
    clearBtn.hidden = picked.size === 0;
  };
  let loaded = null;
  const render = () => {
    const q = filter.value.trim().toLowerCase();
    // Projects named "Order N - …" were exported by this system; learning from them only copies its own output.
    const rows = loaded.projects
      .map((p) => ({ ...p, own: /^Order \d+ - /.test(p.name) }))
      .filter((p) => !q || p.name.toLowerCase().includes(q))
      .sort((a, b) => a.own - b.own || b.modifiedMs - a.modifiedMs);
    list.replaceChildren(...(rows.length ? rows.map((p) => {
      const box = h('input', {
        type: 'checkbox',
        checked: picked.has(p.path),
        disabled: p.encrypted,
        onchange: (e) => { e.target.checked ? picked.add(p.path) : picked.delete(p.path); showCount(); },
      });
      const meta = [p.durationSeconds ? `${Math.round(p.durationSeconds)}s` : '', new Date(p.modifiedMs).toLocaleDateString('vi-VN')].filter(Boolean).join(' · ');
      return h('label', {
        class: `learn-project${p.own || p.encrypted ? ' dim' : ''}`,
        title: p.encrypted ? 'Project bị mã hoá, không thể học style' : p.name,
      },
        box,
        h('span', { class: 'learn-project-main' },
          h('span', { class: 'learn-project-name' }, p.name),
          p.encrypted ? h('span', { class: 'learn-tag is-warn' }, 'Bị mã hoá') : null,
          !p.encrypted && p.own ? h('span', { class: 'learn-tag' }, 'Do hệ thống xuất') : null),
        meta ? h('span', { class: 'learn-project-meta' }, meta) : null);
    }) : [h('p', { class: 'learn-empty' }, loaded.projects.length ? 'Không tìm thấy project phù hợp.' : 'Không tìm thấy project CapCut nào trên máy.')]));
  };
  filter.addEventListener('input', () => loaded && render());
  const capcutPart = h('div', { class: 'learn-pane' },
    h('div', { class: 'learn-toolbar' }, searchWrap, h('div', { class: 'learn-status' }, count, clearBtn)),
    list);
  const videoPart = h('div', { class: 'learn-pane' },
    h('p', { class: 'learn-note' }, 'Từ video mẫu, AI chỉ học được nhịp cắt và tông màu; font chữ, hiệu ứng và âm thanh sẽ được chọn gần giống nhất từ kho có sẵn. Nếu có project CapCut, nên dùng project để giữ đúng style hơn.'),
    videoErr,
    videoDrop,
    videoList);
  const saveBox = h('div', { class: 'learn-save' },
    h('label', { class: 'check-label learn-save-toggle' }, save, h('span', {}, 'Lưu style này để dùng cho các order sau')),
    labelField);
  const section = h('div', { class: 'field learn-picker', hidden: true },
    h('span', {}, 'Học style từ', helpTip('Chọn một hoặc nhiều mẫu cùng style. Càng nhiều mẫu, AI càng nhận diện chuẩn phần cố định của style và phần thay đổi theo nội dung.')),
    h('div', { class: 'learn-panel' },
      sourceBox,
      capcutPart,
      videoPart,
      saveBox));
  const showSource = () => {
    capcutPart.hidden = sourceOf() !== 'capcut';
    videoPart.hidden = sourceOf() !== 'video';
  };
  showSource();
  showCount();
  return {
    section,
    show(on) {
      section.hidden = !on;
      if (on && !loaded) {
        api('/capcut/projects').then((data) => { loaded = data; render(); }, (err) => {
          list.replaceChildren(h('p', { class: 'learn-empty' }, `Không đọc được project CapCut: ${err.message}`));
        });
      }
    },
    value: () => (sourceOf() === 'video'
      ? { source: 'video', save: save.checked, label: label.value }
      : { projects: [...picked], save: save.checked, label: label.value }),
    empty: () => (sourceOf() === 'video' ? !uploaded.length && !pickedVideos.length : !picked.size),
    // Sends the picked sample videos once the order exists; kept so a retry does not send them twice.
    async upload(id, onProgress) {
      orderId = id;
      if (sourceOf() !== 'video' || !pickedVideos.length) return;
      const form = new FormData();
      for (const file of pickedVideos) form.append('files', file);
      const saved = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API_BASE}/orders/${id}/style-samples`);
        xhr.setRequestHeader('x-app-request', '1');
        xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
        xhr.onload = () => {
          let data = {};
          try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON error body */ }
          if (xhr.status < 300) resolve(data);
          else reject(new Error(data.error || 'Tải video mẫu thất bại.'));
        };
        xhr.onerror = () => reject(new Error('Mất kết nối khi tải video mẫu.'));
        xhr.send(form);
      });
      uploaded = saved.style_learn?.videos ?? uploaded;
      pickedVideos.length = 0;
      renderVideos();
    },
  };
}

function orderForm(order, onDone) {
  const error = errorBox();
  const progressLabel = h('p', { class: 'muted small', hidden: true });
  const progress = h('progress', { max: 1, value: 0, hidden: true });
  const currentRunner = order?.runner ?? state.defaultRunner ?? 'claude';
  const promptId = `order-brief-${helpSeq + 1}`;
  const glossaryId = `order-glossary-${helpSeq + 1}`;
  const promptTitle = h('span', {},
    h('label', { for: promptId }, `Prompt cho ${runnerName()} (nên có)`),
    helpTip('Ghi ngắn gọn nội dung, người nói, thứ tự cảnh và đoạn cần giữ hoặc cắt.'));
  const submit = h('button', { class: 'primary btn-big', type: 'submit' }, order ? 'Lưu và chạy' : `Gửi cho ${runnerName()} edit`);
  const tileLabel = (text) => {
    const m = String(text).match(/^(.+?)\s*\((.+)\)$/);
    return m
      ? h('span', { class: 'tile-body' }, h('span', { class: 'tile-name' }, m[1]), h('span', { class: 'tile-sub' }, m[2]))
      : h('span', { class: 'tile-body' }, h('span', { class: 'tile-name' }, text));
  };
  const runnerEntries = Object.entries(Object.keys(state.runners).length ? state.runners : RUNNER_NAMES);
  const runnerSelect = (() => {
    let selected = runnerEntries.some(([v]) => v === currentRunner) ? currentRunner : (runnerEntries[0]?.[0] ?? 'claude');
    const labelText = (val) => runnerEntries.find(([v]) => v === val)?.[1] ?? val;
    const btnLabel = h('span', { class: 'agent-select-label' }, labelText(selected));
    const btn = h('button', {
      type: 'button',
      class: 'agent-select-btn',
      'aria-haspopup': 'listbox',
      'aria-expanded': 'false',
      'aria-label': 'Chọn Agent',
      onclick: (e) => {
        e.stopPropagation();
        closeAgentSelects(wrap);
        const isOpen = wrap.classList.toggle('open');
        btn.setAttribute('aria-expanded', String(isOpen));
      },
    }, btnLabel, icon('chevronDown'));
    const options = runnerEntries.map(([value, label]) => {
      const opt = h('button', {
        type: 'button',
        role: 'option',
        class: `agent-option ${value === selected ? 'on' : ''}`,
        'aria-selected': value === selected ? 'true' : 'false',
        onclick: () => {
          selected = value;
          btnLabel.textContent = label;
          for (const item of options) {
            const active = item === opt;
            item.classList.toggle('on', active);
            item.setAttribute('aria-selected', active ? 'true' : 'false');
          }
          closeAgentSelects();
          btn.focus();
        },
      }, tileLabel(label), icon('check'));
      return opt;
    });
    const menu = h('div', { class: 'agent-select-menu', role: 'listbox', 'aria-label': 'Chọn Agent' }, ...options);
    const wrap = h('div', { class: 'agent-select' }, btn, menu);
    Object.defineProperty(wrap, 'value', { get: () => selected });
    return wrap;
  })();
  const title = h('input', { name: 'title', value: order?.title ?? '', required: true, maxLength: 300, placeholder: 'Ví dụ: Video giới thiệu quán' });
  const prompt = h('textarea', {
    id: promptId,
    name: 'brief',
    rows: 3,
    maxLength: BRIEF_MAX,
    placeholder: 'Ví dụ: Video về quán phở, chị áo đỏ là chủ quán. Quay theo thứ tự tên file. Giữ đoạn nói về giá, cắt đoạn đi lấy đồ. Kết bằng lời mời ghé quán.',
  }, order?.brief ?? '');
  const glossary = h('textarea', {
    id: glossaryId,
    name: 'glossary',
    rows: 2,
    maxLength: 2000,
    placeholder: 'Ví dụ: BANLETAIKHO, bồn cầu VF-1862, Eco-X, 3.990.000đ, 123 Nguyễn Trãi',
  }, order?.glossary ?? '');
  const review = h('input', { type: 'checkbox', name: 'storyboard_review', checked: Boolean(order?.storyboard_review) });
  // Off by default: the video is edited and exported on the web; CapCut is only an extra copy to edit there.
  const capcutExport = h('input', { type: 'checkbox', name: 'capcut_export', checked: Boolean(order?.capcut_export), disabled: !state.capcut });
  const motionGraphics = h('input', { type: 'checkbox', name: 'motion_graphics', checked: Boolean(order?.motion_graphics) });
  const aRoll = rollInput('A-roll', 'cảnh người nói', 'video');
  const bRoll = rollInput('B-roll', 'cảnh chèn', 'film');
  const voice = rollInput('Giọng đọc', 'file ghi âm, tuỳ chọn', 'mic');
  aRoll.section.addEventListener('source', (e) => {
    if (!title.value.trim()) title.value = e.detail.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  });

  const styleKeys = Object.keys(state.styles);
  const currentStyle = styleKeys.includes(order?.style) ? order.style : (styleKeys.includes('auto') ? 'auto' : styleKeys[0] ?? 'auto');
  const styleHelp = helpTip(state.styleHints[currentStyle] ?? '');
  const colors = colorPicker(order?.text_colors ?? {});
  colors.setStyle(currentStyle);
  const learn = learnPicker(order?.style_learn, order?.id);
  learn.show(currentStyle === 'learn');
  const colorField = h('div', { class: 'field', hidden: !state.styleColors[currentStyle] },
    h('span', {}, 'Màu chữ', helpTip('Đổi màu chữ của style đã chọn. Dán mã màu dạng #RRGGBB vào ô mã, hoặc bấm ô màu để chọn. Màu hay dùng được lưu chung cho mọi tài khoản.')),
    colors);
  const styles = h('div', { class: 'style-tiles', role: 'radiogroup', 'aria-label': 'Style edit' },
    Object.entries(state.styles).map(([value, label]) => h('label', { class: 'style-tile' },
      h('input', {
        type: 'radio',
        name: 'style',
        value,
        class: 'visually-hidden',
        checked: value === currentStyle,
        onchange: () => {
          styleHelp.querySelector('.help-pop').textContent = state.styleHints[value] ?? '';
          colors.setStyle(value);
          colorField.hidden = !state.styleColors[value];
          learn.show(value === 'learn');
        },
      }),
      tileLabel(label))));

  // Already on the server, so a retry after a later failure must not send them twice.
  const drop = (input, done) => {
    input.picked.splice(0, input.picked.length, ...input.picked.filter((file) => !done.includes(file)));
    input.renderPicked();
  };
  const upload = async (saved, roll, input) => {
    if (!input.picked.length) return;
    progress.hidden = false;
    progressLabel.hidden = false;
    // A dropped file comes without its path: look for it on this machine, and copy only what is not found.
    const paths = new Map(input.picked.filter((file) => file.local).map((file) => [file, file.local]));
    const dropped = input.picked.filter((file) => file instanceof File);
    if (state.local && dropped.length) {
      progress.removeAttribute('value');
      progressLabel.textContent = `Đang tìm file gốc ${ROLL_NAMES[roll]} trên máy…`;
      const found = await api('/local-files/locate', { method: 'POST', body: { files: dropped.map((f) => ({ name: f.name, size: f.size, mtime: f.lastModified })) } })
        .catch(() => ({ paths: [] }));
      dropped.forEach((file, i) => found.paths[i] && paths.set(file, found.paths[i]));
    }
    const linked = [...paths.keys()];
    for (let i = 0; i < linked.length; i += 500) {
      const batch = linked.slice(i, i + 500);
      await api(`/orders/${saved.id}/links`, { method: 'POST', body: { roll, paths: batch.map((file) => paths.get(file)) } });
      drop(input, batch);
    }
    const files = input.picked.filter((file) => file instanceof File);
    const fromLibrary = input.picked.filter((file) => file.library);
    if (state.local && files.length) {
      showToast({
        title: `Phải chép ${files.length} file ${ROLL_NAMES[roll]} vào order`,
        body: 'Không tìm thấy file gốc trên máy. Lần sau bấm vào ô để chọn file thay vì kéo thả thì không phải chép.',
      });
    }
    // The server takes at most 50 files per request; progress counts bytes across all batches.
    const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
    let sent = 0;
    for (let i = 0; i < files.length; i += 50) {
      const batch = files.slice(i, i + 50);
      const size = batch.reduce((sum, file) => sum + file.size, 0);
      await uploadFiles(saved.id, roll, batch, (ratio) => {
        const overall = (sent + ratio * size) / total;
        progress.value = overall;
        progressLabel.textContent = `Đang tải ${ROLL_NAMES[roll]} lên: ${Math.round(overall * 100)}%`;
      });
      sent += size;
      drop(input, batch);
    }
    // The server takes at most 50 library files per request.
    for (let i = 0; i < fromLibrary.length; i += 50) {
      const batch = fromLibrary.slice(i, i + 50);
      progress.removeAttribute('value');
      progressLabel.textContent = `Đang lấy file ${ROLL_NAMES[roll]} từ kho: ${i + batch.length}/${fromLibrary.length}…`;
      await api(`/orders/${saved.id}/library`, { method: 'POST', body: { roll, paths: batch.map((file) => file.library) } });
      drop(input, batch);
    }
  };

  return h('form', {
    class: 'card order-form',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      const has = (input, roll) => input.picked.length > 0 || !!order?.files.some((file) => file.roll === roll);
      // Same rule as the server: a speaker on camera, or cover shots with a recorded voice.
      if (!has(aRoll, 'a') && !(has(bRoll, 'b') && has(voice, 'v'))) {
        showError(error, new Error('Cần A-roll, hoặc B-roll kèm file giọng đọc.'));
        return;
      }
      const style = styles.querySelector('input:checked').value;
      if (style === 'learn' && learn.empty()) {
        showError(error, new Error('Chọn ít nhất một project CapCut hoặc video mẫu để học style.'));
        return;
      }
      submit.disabled = true;
      // Closing the tab mid-upload throws away the batch in flight; ask first.
      const guard = (ev) => ev.preventDefault();
      window.addEventListener('beforeunload', guard);
      const body = {
        title: title.value,
        style,
        ...(style === 'learn' ? { learn: learn.value() } : {}),
        ...(runnerSelect ? { runner: runnerSelect.value } : {}),
        brief: prompt.value,
        ...(glossary ? { glossary: glossary.value, storyboard_review: review.checked } : {}),
        capcut_export: capcutExport.checked,
        motion_graphics: motionGraphics.checked,
        text_colors: colors.value,
      };
      try {
        const saved = await api(order ? `/orders/${order.id}` : '/orders', { method: order ? 'PATCH' : 'POST', body });
        // Kept before anything else can fail, so a retry updates this order instead of creating a duplicate.
        order = saved;
        await upload(saved, 'a', aRoll);
        await upload(saved, 'b', bRoll);
        await upload(saved, 'v', voice);
        if (style === 'learn') {
          await learn.upload(saved.id, (ratio) => {
            progress.hidden = false;
            progressLabel.hidden = false;
            progress.value = ratio;
            progressLabel.textContent = `Đang tải video mẫu lên: ${Math.round(ratio * 100)}%`;
          });
        }
        await api(`/orders/${saved.id}/approve`, { method: 'POST' });
        await onDone(saved);
      } catch (err) {
        if (order) submit.textContent = 'Thử lại';
        showError(error, err);
        submit.disabled = false;
        progress.hidden = true;
        progressLabel.hidden = true;
      } finally {
        window.removeEventListener('beforeunload', guard);
      }
    },
  },
  runnerSelect
    ? h('div', { class: 'title-agent-row' },
        h('label', { class: 'field' }, h('span', {}, 'Tên video'), title),
        h('div', { class: 'field' }, h('span', {}, 'Chọn Agent'), runnerSelect))
    : h('label', { class: 'field' }, h('span', {}, 'Tên video'), title),
  h('div', { class: 'rolls-grid' }, aRoll.section, bRoll.section, voice.section),
  h('div', { class: 'field' }, h('span', {}, 'Style edit', styleHelp), styles),
  learn.section,
  colorField,
  h('div', { class: 'field' },
    promptTitle,
    prompt),
  glossary ? h('div', { class: 'field' },
    h('span', {},
      h('label', { for: glossaryId }, 'Tên riêng, mã sản phẩm, giá (tuỳ chọn)'),
      helpTip('Nhập tên thương hiệu, mã sản phẩm, giá… (cách nhau bằng dấu phẩy) để AI nhận diện giọng nói và viết đúng chính tả.')),
    glossary) : null,
  h('div', { class: 'check-fields' },
    review ? h('div', { class: 'check-field' },
      h('label', { class: 'check-label' }, review, h('span', {}, 'Duyệt kịch bản trước khi dựng')),
      helpTip(`${runnerName()} sẽ lên kịch bản trước để bạn xem và duyệt, rồi mới dựng video.`)) : null,
    h('div', { class: 'check-field' },
      h('label', { class: 'check-label' }, capcutExport, h('span', {}, 'Xuất thêm project CapCut')),
      helpTip(state.capcut
        ? 'Ngoài video trên web, làm thêm một project CapCut để sửa tiếp trong CapCut. Hiệu ứng nào CapCut không có sẽ được đổi sang hiệu ứng gần nhất.'
        : 'Máy chủ chưa cài CapCut nên không xuất được project CapCut. Video vẫn được làm, sửa và xuất MP4 trên web như thường.')),
    h('div', { class: 'check-field' },
      h('label', { class: 'check-label' }, motionGraphics, h('span', {}, 'Cho phép AI tự tạo hoạt họa cho đoạn thiếu cảnh quay')),
      helpTip('Khi thiếu cảnh B-roll phù hợp (hoặc cần minh hoạ số liệu, so sánh), AI tự tạo clip motion graphics (kín màn hình hoặc nền trong suốt) bằng HyperFrames rồi chèn vào video. Đơn sẽ chạy lâu hơn một chút. Dù không tick, bạn vẫn luôn tự tạo được clip hoạt họa trong trình chỉnh sửa web.'))),
  error,
  progressLabel,
  progress,
  h('div', { class: 'row end' }, submit));
}

async function showOrders(prefetchedOrders = null) {
  const orders = prefetchedOrders ?? await api('/orders');
  const list = h('div', {});
  const count = h('span', { class: 'count' });
  const filters = h('div', { class: 'sheet-filters', role: 'tablist', 'aria-label': 'Lọc trạng thái order' });
  const clearSearch = h('button', {
    type: 'button',
    class: 'sheet-search-clear',
    'aria-label': 'Xoá tìm kiếm',
    title: 'Xoá tìm kiếm',
    hidden: !state.orderSearch,
    onclick: () => {
      state.orderSearch = '';
      state.orderPage = 1;
      searchInput.value = '';
      clearSearch.hidden = true;
      updateOrderList(page.orders);
      searchInput.focus();
    },
  }, icon('close'));
  const searchInput = h('input', {
    type: 'search',
    class: 'sheet-search',
    value: state.orderSearch,
    placeholder: 'Tìm tên video, style, client…',
    'aria-label': 'Tìm order',
    oninput: () => {
      state.orderSearch = searchInput.value;
      state.orderPage = 1;
      clearSearch.hidden = !state.orderSearch;
      updateOrderList(page.orders);
    },
  });
  const toolbar = h('div', { class: 'sheet-toolbar' },
    filters,
    h('div', { class: 'sheet-search-wrap' }, icon('search'), searchInput, clearSearch));
  const selectBtn = h('button', {
    type: 'button',
    class: 'ghost small sheet-select-btn',
    onclick: () => {
      page.selectMode = !page.selectMode;
      if (!page.selectMode) page.selectedIds.clear();
      updateOrderList(page.orders);
    },
  }, 'Chọn nhiều');
  const sessionsBtn = h('a', { class: 'button ghost small', href: '#/sessions', title: 'Theo dõi agent, hàng chờ, token' }, icon('task'), 'Quản lý phiên');
  const bulkBar = h('div', { class: 'sheet-bulk', hidden: true });

  page = { kind: 'orders', list, count, filters, toolbar, selectBtn, bulkBar, selectMode: false, selectedIds: new Set(), orders };
  shell(h('div', { class: 'home' },
    h('div', { class: 'home-col-form' },
      h('div', { class: 'home-head' }, h('h1', {}, 'Order mới')),
      orderForm(null, () => {
        state.orderPage = 1;
        return showOrders();
      })),
    h('div', { class: 'home-col-sheet' },
      h('div', { class: 'home-head' },
        h('h1', {}, 'Danh sách order'),
        count,
        h('div', { class: 'home-head-actions' }, selectBtn, sessionsBtn)),
      toolbar,
      bulkBar,
      list)), { title: 'Order video', navKey: 'edit' });
  updateOrderList(orders);
}

function updateOrderList(orders) {
  page.orders = orders;
  syncGlobalOrders(orders);

  const counts = Object.fromEntries(SHEET_FILTERS.map((f) => [f.key, orders.filter(f.match).length]));
  if (!SHEET_FILTERS.some((f) => f.key === state.orderFilter)) state.orderFilter = 'all';
  const visibleFilters = SHEET_FILTERS.filter((f) => !f.optional || counts[f.key] > 0 || state.orderFilter === f.key);

  page.toolbar.hidden = orders.length === 0;
  const filterKey = JSON.stringify([visibleFilters.map((f) => [f.key, counts[f.key]]), state.orderFilter]);
  patch(page.filters, filterKey, () => visibleFilters.map((f) => {
    const active = state.orderFilter === f.key;
    return h('button', {
      type: 'button',
      role: 'tab',
      'aria-selected': active ? 'true' : 'false',
      class: `filter-pill ${active ? 'on' : ''}`,
      onclick: () => {
        state.orderFilter = f.key;
        state.orderPage = 1;
        updateOrderList(page.orders);
      },
    }, f.label, h('span', { class: 'filter-pill-count' }, String(counts[f.key])));
  }));

  const filtered = filterOrders(orders);
  const deletable = filtered.filter((o) => o.status !== 'running');
  if (page.selectedIds) {
    const validIds = new Set(orders.filter((o) => o.status !== 'running').map((o) => o.id));
    for (const id of page.selectedIds) if (!validIds.has(id)) page.selectedIds.delete(id);
  }
  if (page.selectBtn) {
    page.selectBtn.hidden = !deletable.length && !page.selectMode;
    page.selectBtn.textContent = page.selectMode ? 'Huỷ chọn' : 'Chọn nhiều';
  }
  if (page.bulkBar) {
    page.bulkBar.hidden = !page.selectMode;
    if (page.selectMode) {
      const selectedTargets = filtered.filter((o) => page.selectedIds.has(o.id) && o.status !== 'running');
      const allSelected = deletable.length > 0 && selectedTargets.length === deletable.length;
      patch(page.bulkBar, `${selectedTargets.length}|${deletable.length}`, () => [
        h('button', {
          type: 'button',
          class: 'small',
          disabled: !deletable.length,
          onclick: () => {
            if (allSelected) deletable.forEach((o) => page.selectedIds.delete(o.id));
            else deletable.forEach((o) => page.selectedIds.add(o.id));
            updateOrderList(page.orders);
          },
        }, allSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả'),
        h('span', { class: 'muted small' }, `Đã chọn ${selectedTargets.length} order`),
        h('button', {
          type: 'button',
          class: 'danger small',
          disabled: !selectedTargets.length,
          onclick: () => deleteOrdersFromList(selectedTargets),
        }, `Xoá (${selectedTargets.length})`),
      ]);
    }
  }

  const isFiltered = state.orderFilter !== 'all' || state.orderSearch.trim() !== '';
  page.count.textContent = orders.length
    ? (isFiltered ? `${filtered.length}/${orders.length}` : String(orders.length))
    : '';

  const resetFilter = () => {
    state.orderFilter = 'all';
    state.orderSearch = '';
    state.orderPage = 1;
    const input = page.toolbar.querySelector('.sheet-search');
    const clear = page.toolbar.querySelector('.sheet-search-clear');
    if (input) input.value = '';
    if (clear) clear.hidden = true;
    updateOrderList(page.orders);
  };
  const totalPages = Math.max(1, Math.ceil(filtered.length / ORDER_PAGE_SIZE));
  if (state.orderPage > totalPages) state.orderPage = totalPages;
  if (state.orderPage < 1) state.orderPage = 1;
  const start = (state.orderPage - 1) * ORDER_PAGE_SIZE;
  const paged = filtered.slice(start, start + ORDER_PAGE_SIZE);
  const pagination = renderPagination(state.orderPage, totalPages, (nextPage) => {
    state.orderPage = nextPage;
    updateOrderList(page.orders);
  });
  const selectedKey = page.selectMode ? [...page.selectedIds].sort((a, b) => a - b) : [];
  patch(
    page.list,
    JSON.stringify([paged, state.orderPage, totalPages, state.orderFilter, state.orderSearch, Boolean(page.selectMode), selectedKey]),
    () => renderSheet(paged, orders.length, resetFilter, pagination),
  );
}

async function showOrderEdit(id) {
  const order = await api(`/orders/${id}`);
  if (order.status !== 'pending') {
    location.hash = `#/orders/${order.id}`;
    return;
  }
  page = { kind: 'form' };
  shell([
    h('a', { class: 'back', href: `#/orders/${order.id}` }, icon('back'), 'Quay lại'),
    h('div', { class: 'home-head' }, h('h1', {}, 'Sửa order')),
    orderForm(order, (saved) => {
      location.hash = `#/orders/${saved.id}`;
    }),
  ], { title: `Sửa: ${order.title}`, navKey: 'edit' });
}

// Order page

const bannerOf = (order) => {
  const ai = runnerName(order.runner);
  return ({
    pending: ['Chưa chạy', `Bấm Chạy để ${ai} bắt đầu edit.`],
    queued: ['Đang xếp hàng', `${ai} sẽ làm ngay khi xong order trước.`],
    running: [`${ai} đang làm`, `Có thể đóng trang này, ${ai} vẫn làm tiếp khi máy và server còn bật.`],
    failed: ['Lần chạy này gặp lỗi', `Bấm Thử lại để chạy lại lượt vừa lỗi, hoặc nhắn ${ai} nếu muốn đổi yêu cầu.`],
    cancelled: ['Order đã huỷ', `Bạn có thể nhắn ${ai} để làm tiếp, hoặc làm lại từ đầu.`],
    storyboard: ['Kịch bản dựng đang chờ bạn duyệt', `Bấm "Duyệt kịch bản" ở trên: duyệt để ${ai} dựng video, hoặc góp ý để ${ai} sửa kịch bản.`],
  })[order.status];
};

function act(label, handler, cls) {
  return h('button', {
    class: cls,
    type: 'button',
    onclick: async () => {
      page.error.hidden = true;
      try {
        await handler();
      } catch (err) {
        showError(page.error, err);
      }
    },
  }, label);
}

async function reloadOrder() {
  const current = page;
  const order = await api(`/orders/${current.id}`);
  if (page === current) updateOrder(order);
}

function renderBanner(order) {
  if (order.status === 'done') return order.started_at ? zaloContact() : null;
  const id = order.id;
  const run = (action) => async () => {
    await api(`/orders/${id}${action}`, { method: 'POST' });
    await reloadOrder();
  };
  const [title, text] = bannerOf(order);
  const canCancel = ACTIVE.includes(order.status) || order.status === 'storyboard';
  return h('div', { class: `banner banner-${order.status}` },
    h('div', { class: 'banner-text' },
      h('strong', {}, title,
        order.status === 'running' && order.started_at ? h('span', { class: 'elapsed', 'data-since': order.started_at }, ` · ${formatElapsed(Date.now() - sqliteTime(order.started_at))}`) : null),
      order.status === 'running' && order.progress_label ? h('p', { class: 'banner-step' }, order.progress_label) : null,
      h('p', { class: order.status === 'running' ? 'muted small' : null }, text),
      order.error ? h('p', { class: 'error prose' }, order.error) : null,
      progressBar(order)),
    order.status === 'pending' ? h('div', { class: 'row' },
      h('a', { class: 'button', href: `#/orders/${id}/edit` }, 'Sửa'),
      act('Chạy', run('/approve'), 'primary')) : null,
    order.status === 'failed' ? act('Thử lại', run('/retry'), 'primary') : null,
    order.started_at ? zaloContact() : null,
    canCancel ? act('Huỷ', async () => {
      if (await ask('Huỷ lần chạy này? Phần đang làm dở sẽ dừng lại.', 'Huỷ lần chạy', true)) await run('/cancel')();
    }) : null);
}

const CAPCUT_NOTES = {
  waiting: (name) => ['Project CapCut đã xong, đang đợi bạn đóng CapCut', `Đóng hẳn CapCut, trong vòng 30 giây project "${name}" sẽ tự được cài vào.`],
  conflict: (name) => ['Bản mới của project CapCut chưa được cài', `Project "${name}" đã được mở hoặc sửa trong CapCut, nên bản mới chưa ghi đè để không mất phần bạn đã sửa.`],
  missing: (name, ai = 'Agent') => ['Chưa có project CapCut', `${ai} chưa xuất được project. Hãy gửi feedback để yêu cầu xuất lại.`],
};

function renderCapcut(order) {
  const note = CAPCUT_NOTES[order.capcut_status];
  if (!note) return null;
  const [title, text] = note(order.capcut_name ?? order.title ?? 'video', runnerName(order.runner));
  const overwrite = async () => {
    if (!await ask('Thay project trong CapCut bằng bản mới? Bản đang có được sao lưu trong thư mục order, nhưng phần sửa tay sẽ không còn trong project.', 'Ghi đè', true)) return;
    await api(`/orders/${order.id}/capcut/overwrite`, { method: 'POST' });
    await reloadOrder();
  };
  return h('div', { class: `banner banner-capcut-${order.capcut_status}` },
    h('div', { class: 'banner-text' }, h('strong', {}, title), h('p', {}, text)),
    order.capcut_status === 'conflict'
      ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'small danger-outline', onclick: overwrite }, 'Ghi đè bằng bản mới'))
      : null);
}

function renderDemo(order) {
  const videos = order.outputs.filter((file) => file.isVideo);
  const urlOf = (file) => `${API_BASE}/orders/${order.id}/output?path=${encodeURIComponent(file.path)}`;

  const ai = runnerName(order.runner);
  const showOutputsList = videos.length > 1 || order.outputs.some((file) => !file.isVideo);
  return [
    !videos.length ? h('div', { class: `placeholder ${ACTIVE.includes(order.status) ? 'is-active' : ''}` }, icon('film'), h('span', {},
      order.status === 'done'
        ? `${ai} không tạo video demo trong thư mục sản phẩm.`
        : ACTIVE.includes(order.status) || order.status === 'pending' ? `Demo sẽ hiện ở đây khi ${ai} làm xong.` : 'Lần chạy này chưa có demo.')) : null,
    showOutputsList ? h('div', { class: 'outputs' }, order.outputs.map((file) => h('div', { class: 'file-row' },
      h('span', { class: 'file-name' }, file.path),
      h('span', { class: 'muted small nowrap' }, formatSize(file.size)),
      file.isVideo && videos.length > 1 ? h('button', {
        type: 'button',
        class: 'ghost small',
        onclick: () => page.timeline.select(file),
      }, 'Xem') : null,
      h('a', { class: 'button small', href: urlOf(file) }, 'Tải về')))) : null,
  ];
}

// The toolbar's main group, Chỉnh sửa then Xuất MP4 last. The export overwrites output/demo.mp4, so the demo player shows and downloads it.
function renderExportActions(order) {
  const r = order.render;
  if (!r?.available || ACTIVE.includes(order.status)) return [];
  const job = r.job;
  const start = act(job?.waiting ? 'Đang chờ tới lượt' : job?.active ? `Đang xuất ${job.progress ?? 0}%` : 'Xuất MP4', async () => {
    await api(`/orders/${order.id}/render`, { method: 'POST' });
    await reloadOrder();
  }, r.final && !r.final.stale ? 'small' : 'primary small');
  start.disabled = Boolean(job?.active);
  if (job?.waiting) start.title = job.waiting;
  if (r.final?.stale && !job?.active) start.title = 'Đã sửa sau khi dựng video: bấm để dựng lại video theo bản sửa.';
  return [
    h('a', { class: 'button small', href: `/editor.html#${order.id}`, title: 'Sửa chữ, cắt ghép, hiệu ứng, âm thanh ngay trên web' }, 'Chỉnh sửa'),
    job?.status === 'failed' ? h('span', { class: 'error small', title: job.error ?? '' }, 'Xuất MP4 lỗi') : null,
    job?.active ? act('Huỷ xuất', async () => {
      await api(`/orders/${order.id}/render/cancel`, { method: 'POST' });
      await reloadOrder();
    }, 'small') : null,
    start,
  ];
}

const formatWhen = (value) => {
  if (!value) return '';
  const iso = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
};

// Earlier demos kept before each run; any of them can be watched or put back.
function openVersions(order) {
  const versions = order.versions ?? [];
  const canRestore = FINISHED.includes(order.status);
  const fileUrl = (v, rel, inline) => `${API_BASE}/orders/${order.id}/versions/${v.n}/file?path=${encodeURIComponent(rel)}${inline ? '&inline=1' : ''}`;
  const watch = (v) => {
    const rel = v.videos[0];
    dialog.replaceChildren(h('div', { class: 'stack version-view' },
      h('div', { class: 'storyboard-head' },
        h('h2', {}, `Bản ${v.n}`),
        h('button', { type: 'button', class: 'ghost small tl-icon-button', 'aria-label': 'Đóng', onclick: () => dialog.close() }, icon('close'))),
      h('p', { class: 'muted small' }, `${formatWhen(v.created_at)} · ${v.label}`),
      h('video', { src: fileUrl(v, rel, true), controls: true, playsinline: true, class: 'version-video' }),
      h('div', { class: 'row end' }, h('a', { class: 'button small', href: fileUrl(v, rel, false) }, 'Tải về'))));
    dialog.addEventListener('close', () => dialog.replaceChildren(), { once: true });
    dialog.showModal();
  };
  const restore = (v) => act('Quay về bản này', async () => {
    if (!await ask(`Quay về bản ${v.n}? Video demo và project CapCut sẽ trở lại như bản đó. Bản đang có được lưu lại thành một bản mới nên vẫn quay lại được.`, 'Quay về')) return;
    list.close(); // so a failed restore shows its error on the page, not behind the list
    await api(`/orders/${order.id}/versions/${v.n}/restore`, { method: 'POST' });
    await reloadOrder();
  }, 'small');
  // Its own dialog, so the confirm and the video player can open on top of the list.
  const list = h('dialog', { class: 'wide' }, h('div', { class: 'stack versions' },
    h('div', { class: 'storyboard-head' },
      h('h2', {}, `Các bản trước (${versions.length})`),
      h('button', { type: 'button', class: 'ghost small tl-icon-button', 'aria-label': 'Đóng', onclick: () => list.close() }, icon('close'))),
    h('p', { class: 'muted small' }, canRestore
      ? 'Mỗi lần chạy lại hoặc sửa, bản đang có được lưu ở đây. Quay về một bản rồi gửi feedback thì sẽ sửa tiếp từ bản đó.'
      : 'Quay về bản cũ được khi order không chạy.'),
    h('div', { class: 'stack' }, versions.map((v) => h('div', { class: 'file-row version-row' },
      h('span', { class: 'file-name', title: v.label }, h('strong', {}, `Bản ${v.n}`), ` · ${formatWhen(v.created_at)} · ${v.label}`),
      v.videos.length ? h('button', { type: 'button', class: 'ghost small', onclick: () => watch(v) }, 'Xem') : null,
      canRestore ? restore(v) : null)))));
  list.addEventListener('close', () => list.remove(), { once: true });
  document.body.append(list);
  list.showModal();
}

const BEAT_ROLES = { hook: 'Hook', problem: 'Vấn đề', solution: 'Giải pháp', proof: 'Bằng chứng', detail: 'Chi tiết', offer: 'Ưu đãi', cta: 'Kêu gọi', other: 'Khác' };

function openStoryboard(order) {
  const board = order.storyboard;
  const waiting = order.status === 'storyboard';
  const ai = runnerName(order.runner);
  const check = board.check ?? {};
  const thumbUrl = (beat, alt) => `${API_BASE}/orders/${order.id}/storyboard/${beat}${alt ? `?alt=${alt}` : ''}`;
  // Beat number -> chosen alternative; sent with the approval and written into storyboard.json by the server.
  const swaps = {};
  const altPicker = (beat, i) => {
    if (!waiting || !beat.shots?.length || !beat.alts?.length) return null;
    const buttons = beat.alts.map((alt, k) => h('button', {
      type: 'button',
      class: 'beat-alt',
      'aria-pressed': 'false',
      title: `B-roll #${alt.clip} (${alt.s}–${alt.e}s): ${alt.why ?? ''}`,
      onclick: () => {
        const on = swaps[i + 1] !== k + 1;
        if (on) swaps[i + 1] = k + 1;
        else delete swaps[i + 1];
        for (const [j, other] of buttons.entries()) other.setAttribute('aria-pressed', String(on && j === k));
      },
    },
    alt.thumb ? h('img', { src: thumbUrl(i + 1, k + 1), alt: `Cảnh dự phòng ${k + 1}`, loading: 'lazy' }) : h('span', { class: 'beat-thumb-empty' }),
    h('span', { class: 'small' }, `#${alt.clip}: ${alt.why ?? ''}`)));
    return h('div', { class: 'beat-alts' },
      h('span', { class: 'small muted' }, 'Bấm để đổi sang cảnh dự phòng:'),
      h('div', { class: 'beat-alt-row' }, buttons));
  };
  const row = (label, ...content) => h('div', { class: 'beat-row' }, h('span', { class: 'beat-label' }, label), h('div', { class: 'beat-val' }, ...content));
  const beats = board.beats.map((beat, i) => h('li', { class: 'beat', id: `beat-${i + 1}` },
    beat.thumb ? h('img', { src: thumbUrl(i + 1), alt: `Nhịp ${i + 1}`, loading: 'lazy' }) : h('div', { class: 'beat-thumb-empty' }),
    h('div', { class: 'beat-body' },
      h('div', { class: 'beat-head' },
        h('span', { class: 'beat-num' }, String(i + 1)),
        h('strong', {}, BEAT_ROLES[beat.role] ?? beat.role ?? ''),
        h('span', { class: 'beat-time' }, `${Number(beat.s).toFixed(1)}s – ${Number(beat.e).toFixed(1)}s · ${(beat.e - beat.s).toFixed(1)}s`)),
      beat.line ? h('p', { class: 'beat-line' }, `“${beat.line}”`) : null,
      beat.intent ? h('p', { class: 'beat-intent' }, beat.intent) : null,
      beat.on_screen?.length ? row('Chữ hiện', beat.on_screen.map((t) => h('span', { class: 'chip' }, t))) : null,
      (beat.shots ?? []).length
        ? row('Cảnh quay', h('ul', { class: 'beat-shots' }, beat.shots.map((shot) => h('li', {},
          h('span', { class: 'chip chip-clip' }, `#${shot.clip}`),
          h('span', { class: 'shot-time' }, `${shot.s}–${shot.e}s`),
          shot.why ? h('span', { class: 'shot-why' }, shot.why) : null))))
        : row('Cảnh quay', h('span', { class: 'muted' }, 'Người nói (A-roll)')),
      altPicker(beat, i))));
  const total = Math.max(...board.beats.map((b) => Number(b.e) || 0), 0.1);

  const note = h('textarea', { rows: 2, 'aria-label': 'Góp ý kịch bản', placeholder: 'Góp ý để sửa kịch bản, hoặc ghi chú thêm khi duyệt…' });
  const error = errorBox();
  const send = (approve) => async () => {
    error.hidden = true;
    if (!approve && !note.value.trim() && !Object.keys(swaps).length) {
      showError(error, new Error('Hãy viết góp ý trước khi gửi.'));
      return;
    }
    try {
      await api(`/orders/${order.id}/storyboard`, { method: 'POST', body: { approve, text: note.value, swaps } });
      dialog.close();
      await reloadOrder();
    } catch (err) {
      showError(error, err);
    }
  };

  dialog.addEventListener('close', () => dialog.classList.remove('wide'), { once: true });
  dialog.classList.add('wide');
  dialog.replaceChildren(h('div', { class: 'storyboard' },
    h('div', { class: 'storyboard-head' },
      h('h2', {}, `Kịch bản dựng (${board.beats.length} nhịp)`),
      h('button', { type: 'button', class: 'ghost small tl-icon-button', 'aria-label': 'Đóng', onclick: () => dialog.close() }, icon('close'))),
    h('div', { class: 'sb-summary' },
      board.message ? h('p', {}, h('strong', {}, 'Thông điệp: '), board.message) : null,
      board.audience ? h('p', { class: 'muted small' }, h('strong', {}, 'Người xem: '), board.audience) : null,
      h('p', { class: 'muted small' }, `Tổng ${total.toFixed(1)}s · ${board.beats.length} nhịp`)),
    (check.errors ?? []).length ? h('p', { class: 'error small' }, `Kiểm tra còn lỗi: ${check.errors.join(' · ')}`) : null,
    (check.warnings ?? []).length ? h('p', { class: 'muted small' }, `Lưu ý: ${check.warnings.join(' · ')}`) : null,
    h('ol', { class: 'beats' }, beats),
    waiting ? h('div', { class: 'stack sb-footer' },
      note,
      error,
      h('div', { class: 'row end' },
        h('button', { type: 'button', onclick: send(false) }, 'Gửi góp ý'),
        h('button', { type: 'button', class: 'primary', onclick: send(true) }, `Duyệt và để ${ai} dựng`))) : null));
  dialog.showModal();
}

function renderThread(order) {
  const ai = runnerName(order.runner);
  const bubble = (role, label, raw) => {
    const tidy = (value) => value.replace(/\n\s*\n(\s*\n)+/g, '\n\n').trim();
    const cut = role === 'claude' ? raw.indexOf(REPORT_SEPARATOR) : -1;
    const text = tidy(cut < 0 ? raw : raw.slice(0, cut));
    const tech = cut < 0 ? '' : tidy(raw.slice(cut + REPORT_SEPARATOR.length));
    // Reports from before the standard have no separator, so long ones are clamped instead.
    // shortcut: a length/line count stands in for measuring the rendered height.
    const long = role === 'claude' && cut < 0 && (text.length > 360 || text.split('\n').length > 5);
    const body = h('p', { class: `prose ${long ? 'is-clamped' : ''}` }, richText(text));
    const more = long ? h('button', {
      type: 'button',
      class: 'link-button small',
      onclick: () => {
        more.textContent = body.classList.toggle('is-clamped') ? 'Xem thêm' : 'Thu gọn';
      },
    }, 'Xem thêm') : null;
    const details = tech ? h('details', { class: 'message-tech' },
      h('summary', {}, 'Chi tiết kỹ thuật'),
      h('p', { class: 'prose small' }, richText(tech))) : null;
    return h('div', { class: `message ${role}` }, h('div', { class: 'muted small' }, label), body, more, details);
  };
  return [
    order.brief ? bubble('user', 'Yêu cầu ban đầu', order.brief) : null,
    order.result_text ? bubble('claude', ai, order.result_text) : null,
    order.messages.map((m) => bubble(m.role, { user: 'Bạn', system: 'Hệ thống' }[m.role] ?? ai, m.text)),
    !order.brief && !order.result_text && !order.messages.length && !ACTIVE.includes(order.status)
      ? h('p', { class: 'muted' }, 'Chưa có góp ý nào.') : null,
    ACTIVE.includes(order.status) ? h('div', { class: 'message claude typing' },
      h('div', { class: 'muted small' }, ai),
      h('p', {}, order.status === 'queued' ? 'Đang chờ đến lượt…'
        : order.progress_label ? `${order.progress_label}…` : 'Đang làm, trả lời sẽ hiện ở đây…')) : null,
  ];
}

function renderComposer(order) {
  if (!FINISHED.includes(order.status) || !order.started_at) return null;
  const error = errorBox();
  const badge = h('span', { class: 'send-count', hidden: true });
  const send = h('button', { class: 'primary send', type: 'submit', 'aria-label': 'Gửi góp ý', title: 'Gửi góp ý (Enter)' }, icon('send'), badge);
  const PLACEHOLDER = 'Ví dụ: đoạn đầu cắt nhanh hơn, phụ đề to hơn…';
  // Marks change without rebuilding the composer, so updateOrder calls this after every reload.
  page.syncComposer = () => {
    const count = page.timeline.markCount();
    badge.hidden = !count;
    badge.textContent = String(count);
    input.placeholder = count ? `Góp ý thêm (không bắt buộc), sẽ gửi kèm ${count} mark` : PLACEHOLDER;
    send.title = count ? `Gửi góp ý kèm ${count} mark (Enter)` : 'Gửi góp ý (Enter)';
  };
  const input = h('textarea', {
    rows: 1,
    'aria-label': 'Góp ý',
    oninput: () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
    },
    onkeydown: (e) => {
      // Phones have no Shift key, so Enter stays a new line there.
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
        e.preventDefault();
        form.requestSubmit();
      }
    },
  });
  const form = h('form', {
    class: 'composer',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      const markPath = page.timeline.markPath();
      if (!markPath && !input.value.trim()) {
        showError(error, new Error('Hãy ghi góp ý hoặc đánh dấu trên timeline trước khi gửi.'));
        return;
      }
      send.disabled = true;
      try {
        if (markPath) {
          page.timeline.sent();
          await api(`/orders/${order.id}/marks/send`, { method: 'POST', body: { path: markPath, text: input.value } });
        } else {
          await api(`/orders/${order.id}/messages`, { method: 'POST', body: { text: input.value } });
        }
        await reloadOrder();
      } catch (err) {
        showError(error, err);
        send.disabled = false;
      }
    },
  },
  error,
  h('div', { class: 'composer-row' }, input, send));
  page.syncComposer();
  return form;
}

function renderDenials(order) {
  if (!order.denials.length) return null;
  const ai = runnerName(order.runner);
  return h('details', { class: 'card fold warn' },
    h('summary', {}, `${ai} bị chặn ${order.denials.length} lệnh`),
    h('p', { class: 'muted small' }, `Các lệnh này không nằm trong danh sách được phép nên không chạy. ${ai} có thể đã tự làm cách khác.`),
    h('pre', {}, order.denials.map((d) => `${d.tool}: ${d.input}`).join('\n')));
}

// Three groups: risky and rare on the left, viewing in the middle, the main work on the right with Xuất MP4 last.
function renderOrderActions(order) {
  const id = order.id;
  const waiting = order.status === 'storyboard';
  const group = (...items) => (items.some(Boolean) ? h('div', { class: 'row' }, ...items) : null);
  return [
    group(
      FINISHED.includes(order.status) || waiting ? act('Làm lại từ đầu', async () => {
        const warning = order.messages.length ? ' Cuộc trò chuyện sửa sẽ bị xoá.' : '';
        if (!await ask(`Quay về bước chờ duyệt để chạy lại theo yêu cầu ban đầu?${warning}`, 'Làm lại')) return;
        await api(`/orders/${id}/reopen`, { method: 'POST' });
        await reloadOrder();
      }, 'small') : null,
      order.status !== 'running' ? act('Xoá order', async () => {
        if (!await ask(`Xoá order "${order.title}"? File upload và sản phẩm trong app sẽ bị xoá.`, 'Xoá order', true)) return;
        await api(`/orders/${id}`, { method: 'DELETE' });
        location.hash = '#/orders';
      }, 'danger-outline small') : null),
    group(
      order.storyboard ? act(waiting ? 'Duyệt kịch bản' : `Xem kịch bản (${order.storyboard.beats.length} nhịp)`,
        () => openStoryboard(page.order), waiting ? 'primary small' : 'small') : null,
      order.versions?.length ? act(`Các bản trước (${order.versions.length})`, () => openVersions(page.order), 'small') : null,
      state.capcut && !order.capcut_export && order.render?.available && !ACTIVE.includes(order.status) ? act('Xuất project CapCut', async () => {
        const done = await api(`/orders/${id}/capcut/export`, { method: 'POST' });
        const name = done.capcut_name ?? done.title ?? 'video';
        showToast(done.capcut_status === 'waiting'
          ? { title: 'Đã xuất project CapCut', body: `Đóng hẳn CapCut để project "${name}" được cài vào.`, tone: 'done' }
          : { title: 'Đã xuất project CapCut', body: `Mở CapCut để sửa tiếp project "${name}".`, tone: 'done' });
        await reloadOrder();
      }, 'small') : null),
    group(...renderExportActions(order)),
  ];
}

function zaloContact() {
  if (!state.zalo) return null;
  return h('div', { class: 'contact' },
    h('a', { class: 'button zalo-button', href: state.zalo, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), 'Liên hệ qua Zalo'),
    h('p', { class: 'small muted' }, 'Muốn sửa chi tiết, đúng ý hơn? Nhắn kèm tên video khi liên hệ.'));
}

// Timeline

const FRAME_SECONDS = 1 / 30;

const formatTime = (seconds) => {
  const tenths = Math.floor(Math.max(0, seconds) * 10);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`;
};

const markLabel = (mark) => (mark.end_seconds === null
  ? formatTime(mark.start_seconds)
  : `${formatTime(mark.start_seconds)} đến ${formatTime(mark.end_seconds)}`);

function createTimeline(orderId) {
  let order = null;
  let file = null;
  let duration = 0;
  let draft = null;
  let stripRun = 0;
  let stripKey = '';
  let newestPath = null;
  let selectedId = null;
  let editingId = null;
  let stopAt = null;

  const video = h('video', { playsInline: true, preload: 'metadata' });
  const vpPlayIcon = h('span', { class: 'vp-icon' }, icon('play'));
  const vpVolIcon = h('span', { class: 'vp-icon' }, icon('volume'));
  const vpFsIcon = h('span', { class: 'vp-icon' }, icon('fullscreen'));
  const vpTime = h('span', { class: 'vp-time' }, '0:00 / 0:00');
  const vpSpeed = h('button', { type: 'button', class: 'vp-btn vp-speed', title: 'Tốc độ phát' }, '1x');
  const vpDownload = h('a', { class: 'vp-btn vp-download', href: '#', download: '', 'aria-label': 'Tải về video', title: 'Tải về video' }, icon('download'));
  const vpSeekBuf = h('div', { class: 'vp-seek-buf' });
  const vpSeekFill = h('div', { class: 'vp-seek-fill' });
  const vpSeekThumb = h('div', { class: 'vp-seek-thumb' });
  const vpSeekTip = h('div', { class: 'vp-seek-tip', hidden: true });
  const vpVolFill = h('div', { class: 'vp-vol-fill' });
  const vpVolThumb = h('div', { class: 'vp-vol-thumb' });
  const vpVolTrack = h('div', { class: 'vp-vol-track' }, vpVolFill, vpVolThumb);
  let vpVolDragging = false;
  const setVolFromY = (clientY) => {
    const rect = vpVolTrack.getBoundingClientRect();
    const v = Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
    video.volume = v;
    video.muted = v === 0;
  };
  const vpVolSlider = h('div', {
    class: 'vp-vol',
    role: 'slider',
    tabIndex: 0,
    'aria-label': 'Âm lượng',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '100',
    onpointerdown: (e) => {
      e.stopPropagation();
      vpVolSlider.setPointerCapture(e.pointerId);
      vpVolDragging = true;
      setVolFromY(e.clientY);
    },
    onpointermove: (e) => {
      if (vpVolDragging) setVolFromY(e.clientY);
    },
    onpointerup: () => { vpVolDragging = false; },
    onpointercancel: () => { vpVolDragging = false; },
  }, vpVolTrack);
  let vpIdleTimer = null;
  let vpDragging = false;
  const fileLabel = h('span', { class: 'muted small tl-file', hidden: true });
  const clock = h('span', { class: 'tl-clock' }, '0:00.0');
  const playIcon = h('span', { class: 'tl-play-icon' }, icon('play'));
  const strip = h('div', { class: 'tl-strip' });
  const ruler = h('div', { class: 'tl-ruler' });
  const marksLayer = h('div', { class: 'tl-marks' });
  const selection = h('div', { class: 'tl-selection', hidden: true });
  const playhead = h('div', { class: 'tl-playhead' });
  const hoverTime = h('div', { class: 'tl-hover', hidden: true });
  const listSlot = h('div', {});
  const draftError = errorBox();
  const draftLabel = h('strong', {});
  const draftEnd = h('button', { type: 'button', class: 'ghost small', onclick: () => setDraftEnd() }, 'Đặt điểm cuối ở đây');
  const draftInput = h('textarea', {
    rows: 2,
    'aria-label': 'Nội dung mark',
    placeholder: 'Đoạn này cần sửa gì…',
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
        e.preventDefault();
        saveDraft();
      }
      if (e.key === 'Escape') closeDraft();
    },
  });
  const draftBox = h('div', { class: 'tl-draft', hidden: true },
    h('div', { class: 'tl-draft-head' }, draftLabel, draftEnd),
    draftInput,
    draftError,
    h('div', { class: 'row end' },
      h('button', { type: 'button', class: 'small', onclick: () => closeDraft() }, 'Thôi'),
      h('button', { type: 'button', class: 'primary small', onclick: () => saveDraft() }, 'Lưu mark')));

  const place = (el, start, end) => {
    el.style.left = `${(start / duration) * 100}%`;
    if (end !== undefined) el.style.width = `${((end - start) / duration) * 100}%`;
  };

  const shortTime = (s) => formatTime(s).replace(/\.\d$/, '');

  function updateSeekUi(time) {
    const pct = duration ? Math.max(0, Math.min(100, (time / duration) * 100)) : 0;
    vpSeekFill.style.width = `${pct}%`;
    vpSeekThumb.style.left = `${pct}%`;
    vpTime.textContent = `${shortTime(time)} / ${shortTime(duration)}`;
    vpSeek.setAttribute('aria-valuenow', String(Math.round(time)));
    vpSeek.setAttribute('aria-valuetext', shortTime(time));
  }

  function updateBuffer() {
    if (!duration || !video.buffered.length) {
      vpSeekBuf.style.width = '0%';
      return;
    }
    const end = video.buffered.end(video.buffered.length - 1);
    vpSeekBuf.style.width = `${Math.max(0, Math.min(100, (end / duration) * 100))}%`;
  }

  function showTime() {
    const time = video.currentTime || 0;
    if (stopAt !== null && time >= stopAt) {
      stopAt = null;
      video.pause();
    }
    clock.textContent = `${formatTime(time)} / ${formatTime(duration)}`;
    if (duration) place(playhead, Math.min(time, duration));
    track.setAttribute('aria-valuenow', String(Math.round(time)));
    track.setAttribute('aria-valuetext', formatTime(time));
    if (!vpDragging) updateSeekUi(time);
  }

  function seek(seconds) {
    stopAt = null;
    video.currentTime = Math.max(0, Math.min(duration, seconds));
    showTime();
  }

  function togglePlay() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  function followPlayback() {
    showTime();
    if (!video.paused && video.isConnected) requestAnimationFrame(followPlayback);
  }

  function renderDraft() {
    draftLabel.textContent = `Mark tại ${markLabel({ start_seconds: draft.start, end_seconds: draft.end })}`;
    draftEnd.hidden = draft.end !== null;
  }

  function openDraft(start, end = null) {
    video.pause();
    draft = { start, end };
    draftError.hidden = true;
    draftBox.hidden = false;
    renderDraft();
    draftInput.focus();
  }

  function closeDraft() {
    draft = null;
    draftInput.value = '';
    draftBox.hidden = true;
    selection.hidden = true;
  }

  function setDraftEnd() {
    const time = video.currentTime;
    if (time <= draft.start) {
      showError(draftError, new Error('Hãy tua đến sau điểm đầu rồi bấm lại.'));
      return;
    }
    draftError.hidden = true;
    draft.end = time;
    selection.hidden = false;
    place(selection, draft.start, draft.end);
    renderDraft();
    draftInput.focus();
  }

  async function saveDraft() {
    if (!draft) return;
    if (!draftInput.value.trim()) {
      showError(draftError, new Error('Hãy ghi nội dung cần sửa.'));
      return;
    }
    try {
      const { id } = await api(`/orders/${orderId}/marks`, {
        method: 'POST',
        body: { path: file.path, start: draft.start, end: draft.end, text: draftInput.value },
      });
      selectedId = id;
      closeDraft();
      await reloadOrder();
    } catch (err) {
      showError(draftError, err);
    }
  }

  const fileMarks = () => order.marks.filter((mark) => mark.path === file.path);

  function selectMark(mark, play = false) {
    selectedId = mark.id;
    seek(mark.start_seconds);
    if (play) {
      stopAt = mark.end_seconds;
      video.play().catch(() => {});
    } else {
      video.pause();
    }
    paintMarks();
    paintList();
  }

  async function saveMark(mark, body) {
    try {
      await api(`/orders/${orderId}/marks/${mark.id}`, { method: 'PATCH', body });
      await reloadOrder();
      return true;
    } catch (err) {
      showError(page.error, err);
      return false;
    }
  }

  // Dragging the selected mark's edge retimes it; the change is saved when the pointer lets go.
  function dragEdge(e, mark, edge, el) {
    e.stopPropagation();
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    let start = mark.start_seconds;
    let end = mark.end_seconds;
    let moved = false;
    const move = (ev) => {
      moved = true;
      const time = timeAt(ev.clientX);
      if (edge === 'start') start = end === null ? time : Math.min(time, end - 0.1);
      else end = Math.max(time, start + 0.1);
      place(el, start, end ?? undefined);
      seek(edge === 'start' ? start : end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', () => {
      handle.removeEventListener('pointermove', move);
      if (moved) saveMark(mark, edge === 'start' ? { start } : { end });
    }, { once: true });
  }

  function renderTrackMarks() {
    return fileMarks().map((mark, index) => {
      const selected = mark.id === selectedId;
      const isRange = mark.end_seconds !== null;
      const el = h('button', {
        type: 'button',
        class: `${isRange ? 'tl-mark tl-mark-range' : 'tl-mark'} ${selected ? 'is-selected' : ''}`,
        title: `${markLabel(mark)}: ${mark.text}`,
        'aria-label': `Mark ${index + 1}, ${markLabel(mark)}: ${mark.text}`,
        onpointerdown: (e) => {
          e.stopPropagation();
          if (selected && !isRange) dragEdge(e, mark, 'start', el);
        },
        onclick: () => selectMark(mark),
      }, h('span', { class: 'tl-flag' }, String(index + 1)),
      selected && isRange ? [
        h('span', { class: 'tl-handle tl-handle-start', onpointerdown: (e) => dragEdge(e, mark, 'start', el) }),
        h('span', { class: 'tl-handle tl-handle-end', onpointerdown: (e) => dragEdge(e, mark, 'end', el) }),
      ] : null);
      place(el, mark.start_seconds, mark.end_seconds ?? undefined);
      return el;
    });
  }

  function iconButton(name, label, handler) {
    return h('button', { type: 'button', class: 'ghost small tl-icon-button', 'aria-label': label, title: label, onclick: handler }, icon(name));
  }

  function renderMarkRow(mark, index) {
    const editing = mark.id === editingId;
    const box = editing ? h('textarea', {
      rows: 2,
      value: mark.text,
      'aria-label': 'Sửa nội dung mark',
      onkeydown: (e) => {
        if (e.key === 'Escape') cancel();
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
          e.preventDefault();
          save();
        }
      },
    }) : null;
    const cancel = () => {
      editingId = null;
      paintList();
    };
    const save = async () => {
      if (await saveMark(mark, { text: box.value })) cancel();
    };
    return h('li', { class: mark.id === selectedId ? 'is-selected' : '' },
      h('button', { type: 'button', class: 'tl-number', 'aria-label': `Chọn mark ${index + 1}`, onclick: () => selectMark(mark) }, String(index + 1)),
      h('button', { type: 'button', class: 'tl-time', onclick: () => selectMark(mark) }, markLabel(mark)),
      editing
        ? h('div', { class: 'tl-item' }, box, h('div', { class: 'row end tl-edit-actions' },
          h('button', { type: 'button', class: 'small', onclick: cancel }, 'Thôi'),
          h('button', { type: 'button', class: 'primary small', onclick: save }, 'Lưu')))
        : h('p', { class: 'tl-item prose' }, mark.text),
      editing ? null : h('div', { class: 'tl-row-actions' },
        iconButton('play', 'Phát đoạn này', () => selectMark(mark, true)),
        iconButton('pencil', 'Sửa nội dung', () => {
          editingId = mark.id;
          paintList();
          listSlot.querySelector('textarea')?.focus();
        }),
        iconButton('close', 'Xoá mark', async () => {
          try {
            await api(`/orders/${orderId}/marks/${mark.id}`, { method: 'DELETE' });
            await reloadOrder();
          } catch (err) {
            showError(page.error, err);
          }
        })));
  }

  function renderMarkList() {
    const marks = fileMarks();
    if (!marks.length) return null;
    const canSend = FINISHED.includes(order.status) && order.started_at;
    return [
      h('ol', { class: 'tl-list' }, marks.map(renderMarkRow)),
      h('p', { class: 'muted small tl-footer' }, canSend
        ? `${marks.length} mark sẽ được gửi cùng góp ý bên dưới. Gửi xong, ${EDITOR} sửa trực tiếp và bản trước sẽ bị ghi đè.`
        : `${EDITOR} đang làm, hãy gửi khi lần chạy này xong.`),
    ];
  }

  function renderRuler() {
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800].find((s) => duration / s <= 8) ?? 3600;
    const ticks = [];
    for (let t = 0; t < duration; t += step) {
      const tick = h('span', {}, formatTime(t).replace(/\.\d$/, ''));
      place(tick, t);
      ticks.push(tick);
    }
    ruler.replaceChildren(...ticks);
  }

  function paintMarks() {
    if (!file || !duration) return;
    const key = JSON.stringify([fileMarks(), duration, selectedId]);
    patch(marksLayer, key, renderTrackMarks);
  }

  function paintList() {
    if (!file) return;
    patch(listSlot, JSON.stringify([fileMarks(), order.status, Boolean(order.started_at), selectedId, editingId]), renderMarkList);
  }

  const seekProbe = (probe, time) => new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      probe.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 5000);
    probe.addEventListener('seeked', done);
    probe.currentTime = time;
  });

  // Frames come from a second, hidden player so building the strip never moves the one being watched.
  async function buildStrip() {
    const width = strip.clientWidth;
    if (!width || !duration || !file) return;
    const url = inlineUrl(orderId, file);
    if (stripKey === url) return;
    stripKey = url;
    const run = ++stripRun;
    const height = 60;
    const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
    const count = Math.min(40, Math.max(4, Math.round(width / (height * aspect))));
    const canvases = Array.from({ length: count }, () => h('canvas', { width: Math.round(height * aspect * 2), height: height * 2 }));
    strip.replaceChildren(...canvases);

    const probe = document.createElement('video');
    probe.muted = true;
    probe.preload = 'auto';
    probe.src = url;
    await new Promise((resolve) => {
      probe.addEventListener('loadeddata', resolve, { once: true });
      probe.addEventListener('error', resolve, { once: true });
    });
    for (let i = 0; i < count && run === stripRun && !probe.error; i += 1) {
      await seekProbe(probe, ((i + 0.5) / count) * duration);
      if (run === stripRun && probe.readyState >= 2) canvases[i].getContext('2d').drawImage(probe, 0, 0, canvases[i].width, canvases[i].height);
    }
    probe.removeAttribute('src');
    probe.load();
  }

  function selectFile(next) {
    if (!next) return;
    const url = inlineUrl(orderId, next);
    const changed = url !== video.getAttribute('src');
    file = next;
    fileLabel.textContent = next.path;
    vpDownload.href = `${API_BASE}/orders/${orderId}/output?path=${encodeURIComponent(next.path)}`;
    vpDownload.download = next.path.split('/').pop() || 'video.mp4';
    vpDownload.title = `Tải về ${next.path} (${formatSize(next.size)})`;
    if (changed) {
      closeDraft();
      duration = 0;
      vpSeekBuf.style.width = '0%';
      updateSeekUi(0);
      video.src = url;
    }
    paintMarks();
    paintList();
  }

  const timeAt = (clientX) => {
    const rect = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration;
  };

  let dragStart = null;
  const track = h('div', {
    class: 'tl-track',
    role: 'slider',
    tabIndex: 0,
    'aria-label': 'Timeline',
    'aria-valuemin': '0',
    onpointerdown: (e) => {
      if (!duration) return;
      track.setPointerCapture(e.pointerId);
      dragStart = { x: e.clientX, time: timeAt(e.clientX), moved: false };
      seek(dragStart.time);
    },
    onpointermove: (e) => {
      if (e.pointerType === 'mouse' && duration) {
        hoverTime.hidden = false;
        hoverTime.textContent = formatTime(timeAt(e.clientX));
        place(hoverTime, timeAt(e.clientX));
      }
      if (!dragStart) return;
      if (Math.abs(e.clientX - dragStart.x) > 5) dragStart.moved = true;
      const time = timeAt(e.clientX);
      seek(time);
      if (dragStart.moved) {
        selection.hidden = false;
        place(selection, Math.min(dragStart.time, time), Math.max(dragStart.time, time));
      }
    },
    onpointerup: (e) => {
      if (!dragStart) return;
      const { moved, time: from } = dragStart;
      dragStart = null;
      const to = timeAt(e.clientX);
      if (!moved) {
        selectedId = null;
        paintMarks();
        paintList();
      }
      if (moved && Math.abs(to - from) > 0.05) openDraft(Math.min(from, to), Math.max(from, to));
      else if (!draft || draft.end === null) selection.hidden = true;
    },
    onpointercancel: () => {
      dragStart = null;
      selection.hidden = true;
    },
    onpointerleave: () => {
      hoverTime.hidden = true;
    },
  }, ruler, hoverTime, h('div', { class: 'tl-lane' }, strip, selection, marksLayer, playhead));

  const vpSeekTimeAt = (clientX) => {
    const rect = vpSeek.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration;
  };
  const vpSeek = h('div', {
    class: 'vp-seek',
    role: 'slider',
    tabIndex: 0,
    'aria-label': 'Tua video',
    'aria-valuemin': '0',
    'aria-valuemax': '0',
    'aria-valuenow': '0',
    onpointerdown: (e) => {
      if (!duration) return;
      e.stopPropagation();
      vpSeek.setPointerCapture(e.pointerId);
      vpDragging = true;
      vpSeek.classList.add('is-dragging');
      const t = vpSeekTimeAt(e.clientX);
      updateSeekUi(t);
      seek(t);
    },
    onpointermove: (e) => {
      if (!duration) return;
      const t = vpSeekTimeAt(e.clientX);
      if (e.pointerType === 'mouse' || vpDragging) {
        vpSeekTip.hidden = false;
        vpSeekTip.textContent = shortTime(t);
        vpSeekTip.style.left = `${(t / duration) * 100}%`;
      }
      if (!vpDragging) return;
      updateSeekUi(t);
      seek(t);
    },
    onpointerup: () => {
      if (!vpDragging) return;
      vpDragging = false;
      vpSeek.classList.remove('is-dragging');
    },
    onpointercancel: () => {
      vpDragging = false;
      vpSeek.classList.remove('is-dragging');
    },
    onpointerleave: () => {
      vpSeekTip.hidden = true;
    },
  }, vpSeekTip, h('div', { class: 'vp-seek-track' }, vpSeekBuf, vpSeekFill, vpSeekThumb));

  const SPEEDS = [1, 1.25, 1.5, 2, 0.75];
  vpSpeed.onclick = () => {
    const idx = SPEEDS.indexOf(video.playbackRate);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    video.playbackRate = next;
  };

  const toggleMute = () => {
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 1;
    } else {
      video.muted = true;
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
    else stage.requestFullscreen?.().catch(() => {});
  };

  const wakeControls = () => {
    stage.classList.remove('is-idle');
    clearTimeout(vpIdleTimer);
    if (!video.paused) {
      vpIdleTimer = setTimeout(() => {
        if (!video.paused && !vpDragging) stage.classList.add('is-idle');
      }, 2200);
    }
  };

  const vpCenterPlay = h('button', {
    type: 'button',
    class: 'vp-center-play',
    'aria-label': 'Phát video',
    onclick: togglePlay,
  }, icon('play'));

  const vpOverlay = h('div', {
    class: 'vp-overlay',
    onclick: (e) => e.stopPropagation(),
  },
  vpSeek,
  h('div', { class: 'vp-bar' },
    h('button', { type: 'button', class: 'vp-btn vp-play', 'aria-label': 'Phát hoặc dừng', title: 'Phát / Dừng (Space)', onclick: togglePlay }, vpPlayIcon),
    vpTime,
    h('div', { class: 'vp-spacer' }),
    vpSpeed,
    h('div', { class: 'vp-vol-wrap' },
      h('button', { type: 'button', class: 'vp-btn vp-mute', 'aria-label': 'Tắt hoặc bật tiếng', title: 'Âm lượng', onclick: toggleMute }, vpVolIcon),
      h('div', { class: 'vp-vol-pop' }, vpVolSlider)),
    vpDownload,
    h('button', { type: 'button', class: 'vp-btn vp-fs', 'aria-label': 'Toàn màn hình', title: 'Toàn màn hình (F)', onclick: toggleFullscreen }, vpFsIcon)));

  video.addEventListener('click', () => { togglePlay(); wakeControls(); });
  video.addEventListener('dblclick', toggleFullscreen);
  video.addEventListener('loadedmetadata', () => {
    duration = video.duration;
    track.setAttribute('aria-valuemax', String(Math.round(duration)));
    vpSeek.setAttribute('aria-valuemax', String(Math.round(duration)));
    renderRuler();
    paintMarks();
    showTime();
    updateBuffer();
    buildStrip();
  });
  video.addEventListener('progress', updateBuffer);
  video.addEventListener('play', () => {
    playIcon.replaceChildren(icon('pause'));
    vpPlayIcon.replaceChildren(icon('pause'));
    stage.classList.remove('is-paused');
    wakeControls();
    followPlayback();
  });
  video.addEventListener('pause', () => {
    playIcon.replaceChildren(icon('play'));
    vpPlayIcon.replaceChildren(icon('play'));
    stage.classList.add('is-paused');
    stage.classList.remove('is-idle');
    clearTimeout(vpIdleTimer);
    showTime();
  });
  video.addEventListener('ratechange', () => {
    vpSpeed.textContent = `${video.playbackRate}x`;
  });
  const syncVolumeUi = () => {
    const muted = video.muted || video.volume === 0;
    const pct = muted ? 0 : Math.round(video.volume * 100);
    vpVolIcon.replaceChildren(icon(muted ? 'volumeMute' : 'volume'));
    vpVolFill.style.height = `${pct}%`;
    vpVolThumb.style.bottom = `${pct}%`;
    vpVolSlider.setAttribute('aria-valuenow', String(pct));
  };
  syncVolumeUi();
  video.addEventListener('volumechange', syncVolumeUi);
  video.addEventListener('seeked', showTime);
  video.addEventListener('timeupdate', showTime);

  const stage = h('div', {
    class: 'tl-stage vp-player is-paused',
    hidden: true,
    onpointermove: wakeControls,
    onpointerdown: wakeControls,
    onmouseleave: () => {
      if (!video.paused && !vpDragging) stage.classList.add('is-idle');
    },
  }, video, vpCenterPlay, vpOverlay);

  stage.addEventListener('fullscreenchange', () => {
    vpFsIcon.replaceChildren(icon(document.fullscreenElement === stage ? 'fullscreenExit' : 'fullscreen'));
  });
  const panel = h('div', { class: 'tl-panel', hidden: true },
    h('div', { class: 'tl-controls' },
      h('button', { type: 'button', class: 'small tl-icon', 'aria-label': 'Phát hoặc dừng', onclick: togglePlay }, playIcon),
      h('button', { type: 'button', class: 'small', title: 'Phím ,', onclick: () => { video.pause(); seek(video.currentTime - FRAME_SECONDS); } }, '−1 khung'),
      h('button', { type: 'button', class: 'small', title: 'Phím .', onclick: () => { video.pause(); seek(video.currentTime + FRAME_SECONDS); } }, '+1 khung'),
      clock,
      fileLabel,
      h('div', { class: 'tl-controls-end' },
        h('div', { class: 'tl-help-wrap' },
          h('button', { type: 'button', class: 'ghost small tl-help', 'aria-label': 'Hướng dẫn dùng timeline' }, '?'),
          h('div', { class: 'tl-help-pop', role: 'tooltip' }, 'Kéo trên dải để chọn một đoạn · Bấm một mark rồi kéo hai đầu để đổi thời gian · Phím , và . đi từng khung hình')),
        h('button', { type: 'button', class: 'primary small tl-add', onclick: () => openDraft(video.currentTime) }, icon('flag'), 'Đánh dấu (M)'))),
    track,
    draftBox,
    listSlot);

  return {
    stage,
    panel,
    select: selectFile,
    // The file whose marks go out with the next message, or null when it has none.
    markPath: () => (file && fileMarks().length ? file.path : null),
    markCount: () => (file ? fileMarks().length : 0),
    sent() {
      video.pause();
      selectedId = null;
    },
    update(next) {
      order = next;
      const videos = next.outputs.filter((output) => output.isVideo);
      const showing = Boolean(videos.length || file);
      stage.hidden = !showing;
      panel.hidden = !showing;
      if (!videos.length) return;
      fileLabel.hidden = videos.length < 2;
      // A run in progress may be rewriting these files, so the player stays on what it has until the run ends.
      if (ACTIVE.includes(next.status) && file) {
        paintMarks();
        paintList();
        return;
      }
      const newest = videos[0];
      const target = newest.path !== newestPath ? newest : videos.find((v) => v.path === file?.path) ?? newest;
      newestPath = newest.path;
      selectFile(target);
    },
    onKey(e) {
      if (stage.hidden || dialog.open) return;
      const tag = e.target.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'm' || e.key === 'M') openDraft(video.currentTime);
      else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
      else if (e.key === ',') { video.pause(); seek(video.currentTime - FRAME_SECONDS); }
      else if (e.key === '.') { video.pause(); seek(video.currentTime + FRAME_SECONDS); }
      else if (e.key === ' ' && !['BUTTON', 'VIDEO', 'A'].includes(tag)) togglePlay();
      else if (e.key === 'ArrowLeft' && tag !== 'VIDEO') seek(video.currentTime - 1);
      else if (e.key === 'ArrowRight' && tag !== 'VIDEO') seek(video.currentTime + 1);
      else return;
      e.preventDefault();
    },
  };
}

document.addEventListener('keydown', (e) => page?.timeline?.onKey(e));

const inlineUrl = (orderId, file) => `${API_BASE}/orders/${orderId}/output?path=${encodeURIComponent(file.path)}&inline=1&v=${file.modified}`;

async function showOrder(id) {
  const order = await api(`/orders/${id}`);
  const slot = (cls) => h('div', { class: cls });
  const current = {
    kind: 'order',
    id: order.id,
    order,
    error: errorBox(),
    banner: slot(''),
    capcut: slot(''),
    demo: slot('demo'),
    thread: slot('thread'),
    chatStatus: slot('chat-status'),
    composer: slot(''),
    denials: slot('stack'),
    actions: slot('order-toolbar'),
    timeline: createTimeline(order.id),
  };
  page = current;
  shell([
    current.banner,
    current.capcut,
    current.error,
    h('div', { class: 'order-grid' },
      h('div', { class: 'order-left' },
        h('div', { class: 'demo-wrap' }, current.timeline.stage, current.demo)),
      h('div', { class: 'order-right' },
        h('section', { class: 'card chat' },
          h('div', { class: 'chat-head' },
            h('h2', {}, `Trao đổi với ${runnerName(order.runner)}`),
            current.chatStatus),
          current.thread,
          current.timeline.panel,
          current.composer))),
    current.denials,
  ], {
    title: order.title,
    navKey: 'edit',
    back: { href: '#/orders', label: 'Danh sách order' },
    subnavExtra: current.actions,
  });
  updateOrder(order);
}

function updateOrder(order) {
  page.order = order;
  trackSingleOrderTransition(order);
  const idx = state.orders.findIndex((o) => o.id === order.id);
  if (idx >= 0) state.orders[idx] = { ...state.orders[idx], ...order };
  else state.orders.unshift(order);
  syncGlobalOrders(state.orders);
  page.timeline.update(order);
  patch(page.chatStatus, `${order.status}|${order.progress_label ?? ''}`, () => statusPill(order.status, statusLabel(order)));
  patch(page.banner, `${order.status}|${order.runner ?? ''}|${order.error}|${order.started_at}|${order.progress}|${order.progress_label}`, () => renderBanner(order));
  patch(page.capcut, `${order.capcut_status}|${order.capcut_name}`, () => renderCapcut(order));
  // The player lives in the timeline, so rebuilding this list never interrupts it.
  patch(page.demo, JSON.stringify([order.outputs.map((file) => [file.path, file.size, file.isVideo]), order.status]), () => renderDemo(order));

  const threadKey = JSON.stringify([order.status, order.progress_label, order.brief, order.result_text, order.messages]);
  if (page.thread.dataset.key !== threadKey) {
    patch(page.thread, threadKey, () => renderThread(order));
    page.thread.scrollTop = page.thread.scrollHeight;
  }

  patch(page.composer, `${FINISHED.includes(order.status) && Boolean(order.started_at)}|${order.messages.length}`, () => renderComposer(order));
  if (page.composer.firstChild) page.syncComposer?.();
  patch(page.denials, JSON.stringify(order.denials), () => renderDenials(order));
  patch(page.actions, JSON.stringify([order.status, order.messages.length, order.capcut_status, order.capcut_export, order.style, order.storyboard?.beats.length, order.versions?.length, order.render]), () => renderOrderActions(order));
}

// Skills

async function refreshStyleCache() {
  [state.styles, state.styleHints, state.styleColors] = await Promise.all([api('/styles'), api('/style-hints'), api('/style-colors')]);
}

// The form keeps its own state, so the list around it can be redrawn while someone is typing.
function renderSkillEditor(detail, { layouts, fonts }, onSaved, onDiscard) {
  const errBox = errorBox();
  const input = (value, props = {}) => h('input', { value: value ?? '', ...props });
  const set = detail.settings ?? {};
  const adminLabel = input(detail.adminLabel, { required: true, maxLength: 120 });
  const hint = h('textarea', { rows: 2, maxLength: 500 }, detail.hint ?? '');
  const promptNote = h('textarea', { rows: 2, maxLength: 2000 }, detail.promptNote ?? '');
  const allowWebImages = h('input', { type: 'checkbox', checked: detail.allowWebImages });
  const layout = h('select', {}, layouts.map((l) => h('option', { value: l.id, selected: l.id === detail.layout }, l.label)));
  const fontList = set.font && !fonts.includes(set.font) ? [set.font, ...fonts] : fonts;
  const font = h('select', {}, h('option', { value: '' }, 'Mặc định của bố cục'), fontList.map((f) => h('option', { value: f, selected: f === set.font }, f.replace(/\.\w+$/, ''))));
  const maxShot = input(set.max_shot, { inputMode: 'decimal', placeholder: '2.6' });
  const textAnim = input(set.text_anim, { maxLength: 60, placeholder: 'Mờ dần (Fade In)' });
  const textAnimDur = input(set.text_anim_dur, { inputMode: 'decimal', placeholder: 'Theo hiệu ứng' });
  const transitionSfx = h('select', {}, ['', 'SWIPE', 'KASHA', 'FIRE_WHOOSH'].map((v) => h('option', { value: v, selected: v === (set.transition_sfx ?? '') }, v || 'Mặc định (Swipe)')));
  const bannedSfx = input(set.banned_sfx, { maxLength: 300, placeholder: 'boxing, bonk, cartoon' });
  const cover = h('input', { type: 'checkbox', checked: String(set.cover).toLowerCase() !== 'false' });
  const body = h('textarea', { rows: 24, class: 'code-editor', maxLength: 90_000 }, detail.body ?? '');
  const saveBtn = h('button', { type: 'submit', class: 'primary' }, 'Lưu thay đổi');
  const discardBtn = h('button', { type: 'button', onclick: onDiscard }, 'Bỏ thay đổi');
  const saveState = h('span', { class: 'skill-save-state', role: 'status' });
  const setUnsaved = (unsaved) => {
    form.unsaved = unsaved;
    saveBtn.disabled = discardBtn.disabled = !unsaved;
    saveState.textContent = unsaved ? 'Có thay đổi chưa lưu' : 'Chưa có thay đổi nào';
    saveState.classList.toggle('is-unsaved', unsaved);
  };
  const section = (title, note, ...children) => h('section', { class: 'card skill-section' },
    h('h2', {}, title), h('p', { class: 'muted small' }, note), children);
  const field = (label, control, note) => h('label', { class: 'field' }, h('span', {}, label), control, note ? h('span', { class: 'muted small' }, note) : null);

  // Each layout has its own colour slots; colours already chosen stay when the layout changes back and forth.
  const own = Object.fromEntries((detail.colors ?? []).map((c) => [c.key, c]));
  const colors = colorPicker(Object.fromEntries(Object.values(own).map((c) => [c.key, c.default])));
  const slots = () => ((detail.learnedLayout ? detail.colors : layouts.find((l) => l.id === layout.value)?.colors) ?? [])
    .map((c) => ({ ...c, label: own[c.key]?.label ?? c.label }));
  const editorialOnly = h('div', { class: 'skill-editor-grid' },
    field('Một cảnh dài nhất (giây)', maxShot),
    field('Hiệu ứng chữ hiện', textAnim, 'Tên hiệu ứng trong CapCut, ví dụ Mini Zoom.'),
    field('Hiệu ứng chữ dài (giây)', textAnimDur),
    field('Tiếng chuyển cảnh', transitionSfx),
    field('Âm thanh cấm dùng', bannedSfx, 'Một phần tên file, cách nhau bằng dấu phẩy.'),
    h('label', { class: 'check-row' }, cover, h('span', {}, 'Mở bằng bìa tĩnh')));
  const fontField = field('Font chữ', font);
  const colorField = h('div', { class: 'field' }, h('span', {}, 'Màu chữ'), colors);
  const syncLayout = () => {
    const free = !detail.learnedLayout;
    editorialOnly.hidden = !free || layout.value !== 'editorial';
    fontField.hidden = !free || layout.value === 'glass';
    colorField.hidden = !slots().length;
    colors.setSlots(slots(), free ? !fontField.hidden && font.value : detail.previewFont);
  };
  layout.addEventListener('change', syncLayout);
  font.addEventListener('change', syncLayout);
  if (!detail.common) syncLayout();

  const form = h('form', {
    class: 'skill-editor',
    oninput: () => setUnsaved(true),
    onchange: () => setUnsaved(true),
    onsubmit: async (e) => {
      e.preventDefault();
      errBox.hidden = true;
      saveBtn.disabled = true;
      try {
        await api(`/skills/${encodeURIComponent(detail.id)}`, {
          method: 'PATCH',
          body: detail.common ? { rev: detail.rev, skillMd: body.value } : {
            rev: detail.rev,
            adminLabel: adminLabel.value,
            hint: hint.value,
            promptNote: promptNote.value,
            allowWebImages: allowWebImages.checked,
            skillMd: body.value,
            colors: slots().map((c) => ({ ...c, default: colors.value[c.key] ?? c.default })),
            ...(detail.learnedLayout ? {} : {
              settings: {
                layout: layout.value,
                font: font.value,
                max_shot: maxShot.value,
                text_anim: textAnim.value,
                text_anim_dur: textAnimDur.value,
                transition_sfx: transitionSfx.value,
                banned_sfx: bannedSfx.value,
                cover: cover.checked ? '' : 'false',
              },
            }),
          },
        });
        setUnsaved(false);
        await onSaved();
      } catch (err) {
        showError(errBox, err);
        errBox.scrollIntoView({ block: 'center' });
        saveBtn.disabled = false;
      }
    },
  },
  errBox,
  detail.common ? null : [
    section('Nhận diện', 'AI đọc phần này để nhận ra khách và tự chọn đúng skill.',
      field('Tên skill', adminLabel),
      field('Khách nào, video nào thì dùng', hint),
      h('label', { class: 'check-row' }, allowWebImages, h('span', {}, 'Cho phép tìm ảnh, video, sticker trên internet')),
      h('p', { class: 'muted small' }, 'AI chỉ tìm ảnh và video khi bạn yêu cầu trong order, góp ý sửa hoặc tin nhắn.')),
    section('Chữ và màu', 'Màu mặc định của skill. Khi gửi order vẫn đổi riêng được.',
      h('div', { class: 'skill-editor-grid' },
        detail.learnedLayout
          ? field('Bố cục', input('Học từ mẫu', { disabled: true }))
          : field('Bố cục', layout),
        fontField),
      colorField,
      h('details', { class: 'skill-adv' },
        h('summary', {}, 'Thông số nâng cao'),
        editorialOnly,
        field('Lưu ý thêm cho AI', promptNote))),
  ],
  section(detail.common ? 'Quy tắc cho mọi khách' : 'Phong cách edit', 'Viết bằng lời thường. Mục "Thói quen đã học" nên để ở cuối, trợ lý AI ghi thêm vào đó khi bạn đồng ý.',
    h('label', { class: 'field' }, h('span', { class: 'visually-hidden' }, 'Nội dung'), body)),
  h('div', { class: 'skill-save-bar' }, saveState, discardBtn, saveBtn));
  setUnsaved(false);
  return form;
}

// Versions of a skill: pick one, see what differs from the current text, put it back.
async function openSkillHistory(skill, onRestored) {
  const url = `/skills/${encodeURIComponent(skill.id)}`;
  const [versions, now] = await Promise.all([api(`${url}/history`), api(url)]);
  const errBox = errorBox();
  const view = h('div', { class: 'skill-version' });
  const list = h('div', { class: 'skill-version-list' });
  const currentLines = new Set(now.skillMd.split('\n').map((l) => l.trim()));
  // A deletion repeats the file it deleted.
  const items = versions.filter((v) => !v.deleted);

  const open = async (v, i) => {
    errBox.hidden = true;
    try {
      const { skillMd } = await api(`${url}/history/${encodeURIComponent(v.file)}`);
      [...list.children].forEach((el, n) => el.setAttribute('aria-pressed', String(n === i)));
      const same = skillMd === now.skillMd;
      view.replaceChildren(
        h('div', { class: 'row' },
          h('span', { class: 'muted small' }, same ? 'Đây là bản đang dùng.' : 'Dòng tô màu là dòng khác bản đang dùng.'),
          same ? null : h('button', {
            type: 'button',
            class: 'primary small',
            onclick: async (e) => {
              e.target.disabled = true;
              try {
                await api(`${url}/restore`, { method: 'POST', body: { file: v.file } });
                dialog.close();
                await onRestored();
              } catch (err) {
                showError(errBox, err);
                e.target.disabled = false;
              }
            },
          }, 'Dùng lại bản này')),
        h('pre', {}, skillMd.split('\n').map((line) => h('span', { class: line.trim() && !currentLines.has(line.trim()) ? 'changed' : '' }, `${line}\n`))));
    } catch (err) {
      showError(errBox, err);
    }
  };
  list.replaceChildren(...items.map((v, i) => h('button', { type: 'button', class: 'ghost small', onclick: () => open(v, i) },
    formatWhen(v.at), h('br'), h('span', { class: 'muted' }, v.by || 'Bản gốc hoặc sửa ngoài web'))));
  dialog.replaceChildren(h('div', {},
    h('div', { class: 'row skill-history-head' },
      h('h2', {}, `Lịch sử: ${skill.adminLabel}`),
      h('button', { type: 'button', class: 'small', onclick: () => dialog.close() }, 'Đóng')),
    errBox,
    h('div', { class: 'skill-history' }, list, view)));
  dialog.classList.add('wide');
  dialog.addEventListener('close', () => dialog.classList.remove('wide'), { once: true });
  dialog.showModal();
  if (items.length) await open(items[0], 0);
}

function downloadText(name, content) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function postLearnForm(fields, file, onProgress) {
  if (!file) return api('/skills/learn', { method: 'POST', body: fields });
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null && value !== '') form.append(key, value);
    }
    form.append('video', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/skills/learn`);
    xhr.setRequestHeader('x-app-request', '1');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON error body */ }
      if (xhr.status < 300) resolve(data);
      else reject(new Error(data.error || 'Học skill thất bại.'));
    };
    xhr.onerror = () => reject(new Error('Mất kết nối khi upload video mẫu.'));
    xhr.send(form);
  });
}

function sampleVideoInput() {
  let pickedFile = null;
  const list = h('div', { class: 'roll-file-list' });
  const wrap = h('div', { class: 'roll-picked' }, list);
  wrap.hidden = true;

  const renderPicked = () => {
    if (!pickedFile) {
      wrap.hidden = true;
      list.replaceChildren();
      return;
    }
    wrap.hidden = false;
    list.replaceChildren(h('div', { class: 'file-row' },
      h('span', { class: 'file-name', title: pickedFile.name }, pickedFile.name),
      h('span', { class: 'muted small nowrap' }, formatSize(pickedFile.size)),
      h('button', {
        type: 'button',
        class: 'ghost small',
        title: 'Bỏ file này',
        onclick: () => {
          pickedFile = null;
          renderPicked();
        },
      }, 'Bỏ')));
  };

  const setFile = (files) => {
    const first = [...files].find(Boolean);
    if (!first) return;
    pickedFile = first;
    renderPicked();
  };

  const fileInput = h('input', {
    type: 'file',
    accept: 'video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi',
    class: 'visually-hidden',
    onchange: () => {
      setFile(fileInput.files);
      fileInput.value = '';
    },
  });
  const drop = h('label', {
    class: 'dropzone',
    ondragover: (e) => {
      e.preventDefault();
      drop.classList.add('over');
    },
    ondragleave: () => drop.classList.remove('over'),
    ondrop: (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      setFile(e.dataTransfer.files);
    },
  }, fileInput, icon('upload'), 'Kéo video mẫu hoặc bấm để chọn');

  const pathInput = h('input', { placeholder: '/Users/.../mau.mp4 hoặc D:\\Video\\thanh-pham-mau.mp4' });
  const section = h('section', { class: 'roll' },
    h('h3', {},
      'Video thành phẩm mẫu',
      h('span', { class: 'muted' }, 'kèm project: giúp AI nhìn bố cục chữ & màu; không có project: học style từ chính video này')),
    drop,
    wrap,
    h('details', { class: 'path-fold' },
      h('summary', {}, 'Hoặc dán đường dẫn trên máy'),
      pathInput));

  return {
    section,
    file: () => pickedFile,
    path: () => pathInput.value.trim(),
    clear: () => {
      pickedFile = null;
      pathInput.value = '';
      renderPicked();
    },
  };
}

function renderLearnCard(projectsData, onLearned, onClose) {
  const errBox = errorBox();
  const okBox = h('p', { class: 'ok-msg', hidden: true });
  const uploadProgress = h('progress', { max: 1, value: 0, hidden: true });
  const projects = projectsData.projects ?? [];
  const projectSelect = h('select', {},
    h('option', { value: '' }, projects.length ? '-- Chọn project CapCut trên máy --' : '-- Không tìm thấy project trong thư mục CapCut --'),
    projects.map((p) => h('option', { value: p.path, disabled: p.encrypted },
      `${p.name} (${p.durationSeconds}s${p.width ? `, ${p.width}x${p.height}` : ''})${p.encrypted ? ' [Đã mã hoá]' : ''}`)));
  const projectDir = h('input', {
    placeholder: 'Dán đường dẫn thư mục project CapCut (để trống nếu chỉ có video mẫu)',
  });
  const skillId = h('input', { placeholder: 'Ví dụ: editshopabc (để trống sẽ tự tạo từ tên)' });
  const label = h('input', { placeholder: 'Ví dụ: Shop ABC (review nhanh)' });
  const hint = h('input', { placeholder: 'Mô tả ngắn hiện dưới nút chọn style' });
  const sampleVideo = sampleVideoInput();
  const fixedRules = h('textarea', { rows: 2, placeholder: 'Ví dụ: Giữ nguyên font SVN-Product Sans, logo góc trên, màu nhấn vàng.' });
  const notes = h('textarea', { rows: 2, placeholder: 'Ví dụ: Mở đầu bằng câu hỏi sốc, B-roll phủ kín đoạn giữa, nhịp cắt nhanh.' });
  const mode = h('select', {},
    h('option', { value: 'ai' }, 'Trích xuất + nhờ Agent viết chuẩn SKILL.md'),
    h('option', { value: 'extract' }, 'Trích xuất nhanh thông số & template CapCut (không gọi Agent)'));

  projectSelect.addEventListener('change', () => {
    if (!projectSelect.value) return;
    projectDir.value = projectSelect.value;
    const picked = projects.find((p) => p.path === projectSelect.value);
    if (picked && !label.value.trim()) label.value = picked.name;
  });

  const submitBtn = h('button', { type: 'submit', class: 'primary' }, 'Học style');

  return h('section', { class: 'card learn-card', hidden: true },
    h('h2', {}, 'Học Skill mới từ dự án CapCut hoặc video mẫu'),
    h('p', { class: 'muted small' }, 'Có project CapCut thì học chính xác font, chữ, hiệu ứng, âm thanh. Chỉ có video MP4 thì đo được nhịp cắt và màu; font, chữ, hiệu ứng là AI nhìn ảnh rồi chọn gần nhất trong kho dùng chung.'),
    h('p', { class: 'muted small' }, projectsData.draftsDir
      ? `Thư mục CapCut đang đọc: ${projectsData.draftsDir}`
      : 'Chưa tự động phát hiện thư mục CapCut Drafts trên máy, anh có thể dán trực tiếp đường dẫn thư mục project bên dưới.'),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        errBox.hidden = true;
        okBox.hidden = true;
        const pickedFile = sampleVideo.file();
        if (!projectDir.value.trim() && !pickedFile && !sampleVideo.path()) {
          showError(errBox, new Error('Chọn project CapCut hoặc đưa video mẫu (MP4).'));
          return;
        }
        submitBtn.disabled = true;
        uploadProgress.hidden = !pickedFile;
        uploadProgress.value = 0;
        try {
          const res = await postLearnForm({
            projectDir: projectDir.value,
            skillId: skillId.value,
            label: label.value,
            hint: hint.value,
            videoPath: sampleVideo.path(),
            fixedRules: fixedRules.value,
            notes: notes.value,
            mode: mode.value,
          }, pickedFile, (ratio) => { uploadProgress.value = ratio; });
          okBox.textContent = res.job
            ? `Đã trích xuất skill "${res.skill.id}" và đang cho ${runnerName(res.job.runner)} hoàn thiện SKILL.md ở nền.`
            : `Đã trích xuất xong skill "${res.skill.id}" (đang ở trạng thái Tắt để anh kiểm tra trước khi bật).`;
          okBox.hidden = false;
          projectDir.value = '';
          skillId.value = '';
          label.value = '';
          hint.value = '';
          sampleVideo.clear();
          fixedRules.value = '';
          notes.value = '';
          projectSelect.value = '';
          await onLearned(res.skill.id);
        } catch (err) {
          showError(errBox, err);
        } finally {
          uploadProgress.hidden = true;
          submitBtn.disabled = false;
        }
      },
    },
    errBox,
    okBox,
    projects.length ? h('label', { class: 'field' }, h('span', {}, 'Chọn nhanh project CapCut'), projectSelect) : null,
    h('div', { class: 'skill-editor-grid' },
      h('label', { class: 'field' }, h('span', {}, 'Đường dẫn project CapCut'), projectDir),
      h('label', { class: 'field' }, h('span', {}, 'Tên hiển thị'), label)),
    h('label', { class: 'field' }, h('span', {}, 'Cách học'), mode),
    sampleVideo.section,
    uploadProgress,
    h('details', { class: 'skill-adv' },
      h('summary', {}, 'Tuỳ chọn nâng cao (mã skill, mô tả ngắn, quy tắc cố định…)'),
      h('div', { class: 'skill-editor-grid' },
        h('label', { class: 'field' }, h('span', {}, 'Mã skill (ID)'), skillId),
        h('label', { class: 'field' }, h('span', {}, 'Mô tả ngắn'), hint)),
      h('div', { class: 'skill-editor-grid' },
        h('label', { class: 'field' }, h('span', {}, 'Điểm cố định (Fixed)'), fixedRules),
        h('label', { class: 'field' }, h('span', {}, 'Ghi chú phong cách (Free)'), notes))),
    h('div', { class: 'row end' }, h('button', { type: 'button', onclick: onClose }, 'Đóng'), submitBtn)));
}

// Left: every skill, searchable. Right: the chosen one, ready to edit, or the form that makes a new one.
async function showSkills() {
  const [first, projectsData] = await Promise.all([api('/skills'), api('/capcut/projects')]);
  let data = first;
  let editor = null; // { id, detail, el }: the skill on the right
  let wanted = null; // the last skill clicked, so a slower answer for an earlier click is dropped
  const listSlot = h('div', { class: 'skill-list' });
  const jobsSlot = h('div', {});
  const headSlot = h('div', {});
  const formSlot = h('div', {});
  const detailSlot = h('div', {}, headSlot, formSlot);
  const count = h('span', { class: 'count' });
  const errBox = errorBox();
  const skillUrl = (id) => `/skills/${encodeURIComponent(id)}`;
  const infoOf = (id) => [data.common, ...data.skills].find((s) => s.id === id);

  const run = async (fn) => {
    errBox.hidden = true;
    try {
      await fn();
    } catch (err) {
      showError(errBox, err);
      errBox.scrollIntoView({ block: 'center' });
    }
  };
  const canLeave = async () => !editor?.el.unsaved || ask('Phần đang sửa chưa được lưu. Bỏ thay đổi này?', 'Bỏ thay đổi');
  const mount = (detail) => {
    const { id } = detail;
    editor = {
      id,
      detail,
      el: renderSkillEditor(detail, data, async () => {
        await reload();
        showToast({ title: 'Đã lưu skill', body: infoOf(id)?.adminLabel ?? '' });
      }, () => run(async () => { if (await canLeave()) mount(await api(skillUrl(id))); })),
    };
    formSlot.replaceChildren(editor.el);
    render();
  };
  // Opens without asking: callers have dealt with unsaved text.
  const open = async (id) => {
    wanted = id;
    const detail = await api(skillUrl(id));
    if (wanted !== id || page?.kind !== 'skills') return;
    showPane(detailSlot);
    mount(detail);
  };
  const select = (id) => run(async () => {
    if (editor?.id !== id) {
      if (!await canLeave()) return;
      await open(id);
    }
    showPane(detailSlot);
    // Narrow screens have the list above the skill.
    if (matchMedia('(max-width: 1080px)').matches) detailSlot.scrollIntoView({ block: 'start' });
  });
  // Text being typed is never replaced; saving it over a newer version is refused by the server.
  async function reload() {
    const [next] = await Promise.all([api('/skills'), refreshStyleCache()]);
    if (page?.kind !== 'skills') return;
    data = next;
    render();
    const current = editor;
    if (!current || current.el.unsaved) return;
    if (!infoOf(current.id)) {
      await open(data.common.id);
      return;
    }
    const detail = await api(skillUrl(current.id));
    if (editor === current && !current.el.unsaved && detail.rev !== current.detail.rev) mount(detail);
  }
  const add = (body) => run(async () => {
    if (!await canLeave()) return;
    const made = await api('/skills', { method: 'POST', body });
    if (editor) editor.el.unsaved = false;
    search.value = '';
    await reload();
    await open(made.id);
    window.scrollTo(0, 0);
  });

  const button = (iconName, label, onclick, cls = '') => h('button', { type: 'button', class: `small ${cls}`, onclick }, icon(iconName), label);
  const plain = (value) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();

  const listItem = (skill) => h('button', {
    type: 'button',
    class: `skill-item${skill.common || skill.enabled ? '' : ' is-off'}`,
    'data-id': skill.id,
    'aria-current': editor?.id === skill.id ? 'true' : null,
    onclick: () => select(skill.id),
  },
  h('span', { class: 'skill-item-name' }, skill.adminLabel),
  h('span', { class: 'skill-item-hint' }, skill.common ? 'Luôn áp dụng cho mọi khách' : skill.hint || 'Chưa có mô tả'),
  skill.colors?.length ? h('span', { class: 'skill-dots', 'aria-hidden': 'true' },
    skill.colors.map((c) => h('i', { style: `background:${c.default}` }))) : null);

  function renderList() {
    const { skills, common, deleted } = data;
    const words = plain(search.value).split(/\s+/).filter(Boolean);
    const shown = skills.filter((s) => words.every((w) => plain(`${s.adminLabel} ${s.hint} ${s.id}`).includes(w)));
    const group = (title, items) => (items.length ? [h('h3', {}, `${title} (${items.length})`), items.map(listItem)] : []);
    const deletedOpen = listSlot.querySelector('details')?.open ?? false;
    const focused = listSlot.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    listSlot.replaceChildren(...[
      words.length ? [] : listItem(common),
      group('Đang bật', shown.filter((s) => s.enabled)),
      group('Đang tắt', shown.filter((s) => !s.enabled)),
      words.length && !shown.length ? h('p', { class: 'muted small skill-none' }, 'Không có skill nào khớp.') : [],
      !words.length && deleted.length ? h('details', { class: 'skill-adv', open: deletedOpen },
        h('summary', {}, `Đã xoá (${deleted.length})`),
        deleted.map((s) => h('div', { class: 'file-row' },
          h('span', { class: 'file-name' }, s.adminLabel, h('span', { class: 'muted small' }, ` · ${s.by ? `${s.by} xoá ` : ''}${formatWhen(s.at)}`)),
          button('undo', 'Khôi phục', () => run(async () => {
            if (!await canLeave()) return;
            await api(`${skillUrl(s.id)}/restore`, { method: 'POST', body: { file: s.file } });
            if (editor) editor.el.unsaved = false;
            await reload();
            await open(s.id);
          }))))) : [],
    ].flat(Infinity));
    if (focused) [...listSlot.children].find((el) => el.dataset.id === focused)?.focus({ preventScroll: true });
  }

  function renderHead() {
    const skill = editor && infoOf(editor.id);
    if (!skill) return;
    patch(headSlot, JSON.stringify([skill.id, skill.adminLabel, skill.enabled, skill.edited, skill.learnedFrom]), () => h('div', { class: 'card skill-head' },
      h('div', { class: 'skill-head-top' },
        h('div', { class: 'skill-head-title' },
          h('h1', {}, skill.adminLabel),
          h('span', { class: 'muted small' },
            skill.edited?.by ? `Sửa gần nhất: ${skill.edited.by}, ${formatWhen(skill.edited.at)}` : 'Bản gốc, chưa ai sửa trên web',
            skill.learnedFrom ? ` · Học từ: ${skill.learnedFrom}` : '')),
        skill.common ? null : h('label', { class: 'skill-switch', title: 'Bật: hiện trên form order và AI được tự chọn' },
          h('span', {}, skill.enabled ? 'Đang bật' : 'Đang tắt'),
          h('input', {
            type: 'checkbox',
            role: 'switch',
            'aria-label': 'Bật skill',
            checked: skill.enabled,
            onchange: async (e) => {
              const { checked } = e.target;
              const target = editor;
              e.target.disabled = true;
              await run(async () => {
                const saved = await api(skillUrl(target.id), { method: 'PATCH', body: { enabled: checked, rev: target.detail.rev } });
                // The form stays based on the version it now sits on, so text being typed can still be saved.
                target.detail.rev = saved.rev;
                await reload();
              });
              e.target.disabled = false;
              e.target.checked = infoOf(target.id)?.enabled ?? false;
            },
          }))),
      h('div', { class: 'row' },
        button('refresh', 'Lịch sử', () => run(async () => {
          if (!await canLeave()) return;
          await openSkillHistory(skill, async () => {
            if (editor) editor.el.unsaved = false;
            await reload();
          });
        })),
        skill.common ? null : button('copy', 'Nhân bản', () => add({ from: skill.id })),
        button('download', 'Tải file .md', () => run(async () => downloadText(`${skill.id}.md`, (await api(skillUrl(skill.id))).skillMd))),
        skill.common ? null : button('trash', 'Xoá', () => run(async () => {
          if (!await ask(`Xoá skill "${skill.adminLabel}"? Bạn có thể khôi phục ở cuối danh sách skill.`, 'Xoá skill', true)) return;
          await api(skillUrl(skill.id), { method: 'DELETE' });
          if (editor) editor.el.unsaved = false;
          await reload();
        }), 'danger skill-delete'))));
  }

  function render() {
    const { skills, jobs } = data;
    count.textContent = `${skills.length} skill (${skills.filter((s) => s.enabled).length} đang bật)`;
    patch(jobsSlot, JSON.stringify(jobs), () => (jobs.length ? h('div', { class: 'card skill-jobs' },
      h('h3', { style: 'margin-top:0' }, 'Tiến trình AI viết skill'),
      jobs.slice(0, 5).map((job) => h('div', { class: 'file-row' },
        h('span', { class: 'file-name' }, `${job.skillId} (${runnerName(job.runner)})`, job.error ? ` — ${job.error}` : ''),
        statusPill(job.status, RUN_STATUS[job.status] ?? job.status)))) : null));
    renderList();
    renderHead();
  }

  const search = h('input', { type: 'search', class: 'sheet-search', placeholder: 'Tìm skill…', 'aria-label': 'Tìm skill', oninput: () => renderList() });

  page = { kind: 'skills', reload, running: () => data.jobs.some((j) => j.status === 'running'), hash: '#/skills', unsaved: () => Boolean(editor?.el.unsaved) };

  // New skill
  const newLabel = h('input', { required: true, maxLength: 120, placeholder: 'Ví dụ: Shop Hoa Mai' });
  const newHint = h('input', { required: true, maxLength: 500, placeholder: 'Ví dụ: Shop hoa tươi Hoa Mai, video giới thiệu bó hoa, người dẫn chị Mai' });
  const newCard = h('form', {
    class: 'card',
    hidden: true,
    onsubmit: async (e) => {
      e.preventDefault();
      await add({ label: newLabel.value, hint: newHint.value });
      if (newCard.hidden) newCard.reset();
    },
  },
  h('h2', {}, 'Tạo skill mới'),
  h('p', { class: 'muted small' }, 'Skill mới ở trạng thái tắt, viết xong phong cách thì bật lên.'),
  h('label', { class: 'field' }, h('span', {}, 'Tên skill'), newLabel),
  h('label', { class: 'field' }, h('span', {}, 'Khách nào, video nào thì dùng'), newHint),
  h('div', { class: 'row end' },
    h('button', { type: 'button', onclick: () => showPane(detailSlot) }, 'Đóng'),
    h('button', { type: 'submit', class: 'primary' }, 'Tạo skill')));

  const fileInput = h('input', {
    type: 'file',
    accept: '.md,text/markdown',
    class: 'visually-hidden',
    tabIndex: -1,
    onchange: async () => {
      const file = fileInput.files[0];
      fileInput.value = '';
      if (file) await add({ skillMd: await file.text() });
    },
  });
  const learnCard = renderLearnCard(projectsData, reload, () => showPane(detailSlot));
  function showPane(pane) {
    for (const el of [detailSlot, newCard, learnCard]) el.hidden = el !== pane;
  }
  const openPane = (pane) => () => {
    showPane(pane);
    pane.scrollIntoView({ block: 'nearest' });
    pane.querySelector('input, select')?.focus({ preventScroll: true });
  };

  shell(h('div', { class: 'skills-wrap' },
    h('div', { class: 'session-page-bar' },
      h('p', { class: 'muted small' }, 'Mỗi skill là phong cách edit của một khách hoặc một loại video. Order và trợ lý AI cùng làm theo các skill này.'),
      h('div', { class: 'row' }, count,
        button('upload', 'Nhập file .md', () => fileInput.click()),
        fileInput,
        button('film', 'Học từ mẫu', openPane(learnCard)),
        button('plus', 'Tạo skill', openPane(newCard), 'primary'))),
    errBox,
    jobsSlot,
    h('div', { class: 'skills-layout' },
      h('aside', { class: 'card skill-side' },
        h('div', { class: 'sheet-search-wrap' }, icon('search'), search),
        listSlot),
      h('div', { class: 'skill-main' }, newCard, learnCard, detailSlot))), { title: 'Skill', navKey: 'skills' });
  render();
  await run(() => open((data.skills.find((s) => s.enabled) ?? data.skills[0] ?? data.common).id));
}

// Sessions

const RUN_KIND = { first: 'Lượt đầu', revision: 'Sửa' };
const RUN_STATUS = { running: 'Đang chạy', done: 'Xong', failed: 'Có lỗi', cancelled: 'Đã dừng' };

const formatTokens = (tokens) => {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M token`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k token`;
  return `${tokens} token`;
};

const sumRuns = (runs, field) => runs.reduce((total, run) => total + (run[field] ?? 0), 0);

const runMs = (run) => (run.finished_at ? sqliteTime(run.finished_at) - sqliteTime(run.started_at) : 0);

// Token and run time side by side; the run time sums finished runs only.
function usageText(runs) {
  const tokens = sumRuns(runs, 'tokens');
  const ms = runs.reduce((total, run) => total + runMs(run), 0);
  return [tokens ? formatTokens(tokens) : null, ms ? `chạy ${formatElapsed(ms)}` : null].filter(Boolean).join(' · ');
}

// One fold per card: run history first, the CLI resume command (advanced) last.
function renderDetails(item) {
  if (!item.runs.length && !item.resume_command) return null;
  return h('details', { class: 'session-fold', 'data-fold': `details-${item.id}` },
    h('summary', {}, item.runs.length ? `Xem chi tiết ${item.runs.length} lượt chạy` : 'Xem chi tiết'),
    item.runs.length ? h('ul', { class: 'run-list' }, item.runs.map((run) => h('li', {},
      h('div', { class: 'run-head' },
        h('strong', {}, RUN_KIND[run.kind] ?? run.kind),
        h('span', { class: `run-status run-${run.status}` }, RUN_STATUS[run.status] ?? run.status),
        h('span', { class: 'muted small' }, usageText([run]))),
      run.request ? h('p', { class: 'muted small prose' }, run.request) : null))) : null,
    renderResume(item));
}

function renderResume(item) {
  if (!item.resume_command) return null;
  const copy = h('button', {
    type: 'button',
    class: 'small',
    onclick: async () => {
      input.select();
      try {
        await navigator.clipboard.writeText(item.resume_command);
        copy.textContent = 'Đã chép';
      } catch {
        copy.textContent = 'Hãy chép thủ công';
      }
    },
  }, 'Chép lệnh');
  const input = h('input', { readOnly: true, value: item.resume_command, 'aria-label': 'Lệnh mở session', spellcheck: false });
  const ai = runnerName(item.runner);
  return h('div', { class: 'session-resume' },
    h('strong', { class: 'small' }, 'Nâng cao: mở tiếp trong CLI'),
    h('p', { class: 'muted small' }, `Dán lệnh vào PowerShell để tự nói chuyện tiếp với ${ai}. Đừng gửi feedback trên web trong lúc đang mở.`),
    h('div', { class: 'resume-row' }, input, copy));
}

function sessionCard(item, error) {
  const ai = runnerName(item.runner);
  const stop = async () => {
    const question = item.status === 'running'
      ? `Dừng ${ai} ở "${item.title}"? Phần đang làm dở sẽ dừng lại, session vẫn được giữ để tiếp tục.`
      : `Bỏ "${item.title}" khỏi hàng chờ?`;
    if (!await ask(question, item.status === 'running' ? `Dừng ${ai}` : 'Bỏ khỏi hàng chờ', true)) return;
    error.hidden = true;
    try {
      await api(`/orders/${item.id}/cancel`, { method: 'POST' });
      await reloadSessions();
    } catch (err) {
      showError(error, err);
    }
  };
  const running = item.status === 'running';
  const queued = item.status === 'queued';
  const meta = [
    item.client_name ? `Người tạo: ${item.client_name}` : null,
    queued ? `Vị trí ${item.queue_position} trong hàng chờ` : null,
    item.runs.length ? `${item.runs.length} lượt` : null,
    usageText(item.runs) || null,
  ].filter(Boolean).join(' · ');
  const capcut = CAPCUT_NOTES[item.capcut_status]?.(item.capcut_name)[0];

  return h('article', { class: 'card session-card' },
    h('div', { class: 'session-head' },
      h('div', { class: 'session-title' },
        h('a', { href: `#/orders/${item.id}`, title: item.session_id ? `Session ${item.session_id}` : '' }, item.title),
        meta ? h('span', { class: 'muted small' }, meta) : null),
      statusPill(item.status, statusLabel(item)),
      h('div', { class: 'session-actions' },
        running ? h('button', { type: 'button', class: 'small danger-outline', onclick: stop }, 'Dừng') : null,
        queued ? h('button', { type: 'button', class: 'small', onclick: stop }, 'Bỏ khỏi hàng chờ') : null,
        h('a', { class: 'button small', href: `#/orders/${item.id}` }, 'Xem order'))),
    running ? h('div', { class: 'session-live' },
      progressBar(item),
      h('p', { class: 'small' }, item.progress_label ? `Bước hiện tại: ${item.progress_label}` : 'Đang chạy',
        item.started_at ? h('span', { class: 'elapsed', 'data-since': item.started_at }, ` · ${formatElapsed(Date.now() - sqliteTime(item.started_at))}`) : null),
      item.activity ? h('p', { class: 'muted small session-activity', title: item.activity }, item.activity) : null) : null,
    capcut ? h('p', { class: 'small session-note' }, capcut) : null,
    renderDetails(item));
}

function groupSessions(items) {
  return [
    ['Đang chạy', items.filter((item) => item.status === 'running')],
    ['Hàng chờ', items.filter((item) => item.status === 'queued').sort((a, b) => a.queue_position - b.queue_position)],
    ['Đã kết thúc', items.filter((item) => !ACTIVE.includes(item.status))],
  ];
}

function renderSessions(items, error, pagination = null) {
  if (!items.length) return h('p', { class: 'card empty' }, 'Chưa có session nào. Session xuất hiện khi Agent bắt đầu làm một order.');
  const groups = groupSessions(items);
  return [
    groups.map(([title, list]) => (list.length ? h('section', { class: 'session-group' },
      h('h2', {}, title, h('span', { class: 'count' }, String(list.length))),
      list.map((item) => sessionCard(item, error))) : null)),
    pagination,
  ];
}

function updateSessions(items) {
  page.items = items;
  const ordered = groupSessions(items).flatMap(([, list]) => list);
  const totalPages = Math.max(1, Math.ceil(ordered.length / SESSION_PAGE_SIZE));
  if (state.sessionPage > totalPages) state.sessionPage = totalPages;
  if (state.sessionPage < 1) state.sessionPage = 1;
  const start = (state.sessionPage - 1) * SESSION_PAGE_SIZE;
  const paged = ordered.slice(start, start + SESSION_PAGE_SIZE);
  const pagination = renderPagination(state.sessionPage, totalPages, (nextPage) => {
    state.sessionPage = nextPage;
    updateSessions(page.items);
  }, 'Phân trang danh sách session');
  const open = new Set([...page.list.querySelectorAll('details[open]')].map((el) => el.dataset.fold));
  patch(
    page.list,
    JSON.stringify([paged, state.sessionPage, totalPages]),
    () => renderSessions(paged, page.error, pagination),
  );
  for (const el of page.list.querySelectorAll('details')) el.open = open.has(el.dataset.fold);
  const running = items.filter((item) => item.status === 'running').length;
  const queued = items.filter((item) => item.status === 'queued').length;
  const runs = items.flatMap((item) => item.runs);
  const totalTokens = sumRuns(runs, 'tokens');
  page.summary.replaceChildren(...[
    h('span', { class: 'count' }, `${running} đang chạy`),
    h('span', { class: 'count' }, `${queued} chờ`),
    totalTokens ? h('span', { class: 'count' }, `Tổng ${formatTokens(totalTokens)}`) : null,
  ].filter(Boolean));
}

async function reloadSessions() {
  const current = page;
  const items = await api('/sessions');
  if (page === current) updateSessions(items);
}

async function showSessions() {
  const items = await api('/sessions');
  const list = h('div', {});
  const summary = h('div', { class: 'session-summary' });
  const error = errorBox();
  page = { kind: 'sessions', list, summary, error, items };
  shell(h('div', { class: 'sessions-wrap' },
    h('div', { class: 'session-page-bar' },
      h('p', { class: 'muted small' }, 'Mỗi order là một phiên làm việc. Agent làm lần lượt từng order, các order khác chờ trong hàng.'),
      summary),
    error,
    list), { title: 'Quản lý phiên', navKey: 'edit', back: { href: '#/orders', label: 'Order video' } });
  updateSessions(items);
}

async function showTheme() {
  const settings = await api('/settings').catch(() => ({ isAdmin: Boolean(state.isAdmin), local: Boolean(state.local), sourceLibrary: '', sourceLibraryValid: false, usingDefaultPassword: false }));
  const cards = [];
  const head = (title, desc) => h('div', { class: 'settings-head' }, h('h2', {}, title), desc ? h('p', { class: 'muted small' }, desc) : null);

  if (settings.isAdmin) {
    // 1. Source library folder card
    const libErr = errorBox();
    const libInput = h('input', {
      type: 'text',
      value: settings.sourceLibrary || '',
      placeholder: IS_MAC ? '/Users/ten-ban/Movies/Kho-video' : 'D:\\Kho-video',
    });
    const libStatus = h('div');
    const updateLibStatus = (p, valid) => {
      libStatus.className = `settings-status ${p && valid ? 'ok' : 'warn'}`;
      libStatus.textContent = p
        ? (valid ? `Đang dùng: ${p}` : `Thư mục không tồn tại: ${p}`)
        : 'Chưa chọn thư mục kho. Có thể chọn ở đây hoặc lúc bấm "Chọn từ kho" khi tạo order.';
    };
    updateLibStatus(settings.sourceLibrary, settings.sourceLibraryValid);

    const { save: saveLib, pickBtn: pickLibBtn } = libraryFolderControls(libErr, (res) => {
      libInput.value = res.sourceLibrary;
      updateLibStatus(res.sourceLibrary, res.configured);
    }, 'primary');

    cards.push(h('section', { class: 'card settings-card' },
      head('Thư mục kho source', 'Video/ảnh cho nút "Chọn từ kho" khi tạo order và trong trình chỉnh sửa. Đổi xong áp dụng ngay.'),
      libErr,
      h('div', { class: 'row library-config-row' },
        libInput,
        pickLibBtn,
        h('button', { type: 'button', class: 'ghost', onclick: () => saveLib(libInput.value) }, 'Lưu'),
        h('button', { type: 'button', class: 'ghost', onclick: () => saveLib('') }, 'Bỏ chọn')),
      libStatus));

    // 2. Admin password card
    const pwErr = errorBox();
    const curPw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const newPw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 4, maxlength: 128, required: true });
    const confirmPw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 4, maxlength: 128, required: true });
    const defaultNote = h('div', { class: 'settings-status warn', hidden: !settings.usingDefaultPassword },
      'Đang dùng mật khẩu mặc định (123456). Dùng trên máy cá nhân thì không cần đổi; nếu mở web cho người khác truy cập từ xa hãy đổi sang mật khẩu riêng.');

    cards.push(h('form', {
      class: 'card settings-card',
      onsubmit: async (e) => {
        e.preventDefault();
        pwErr.hidden = true;
        if (newPw.value !== confirmPw.value) {
          showError(pwErr, new Error('Mật khẩu mới nhập lại chưa khớp.'));
          return;
        }
        try {
          await api('/settings/password', {
            method: 'POST',
            body: { currentPassword: curPw.value, newPassword: newPw.value },
          });
          curPw.value = '';
          newPw.value = '';
          confirmPw.value = '';
          defaultNote.hidden = true;
          showToast({ title: 'Đã đổi mật khẩu', body: 'Mật khẩu mới có hiệu lực ngay từ lần đăng nhập tới.', tone: 'done' });
        } catch (err) {
          showError(pwErr, err);
        }
      },
    },
    head('Đổi mật khẩu Admin', 'Mật khẩu mới dùng từ lần đăng nhập tới.'),
    defaultNote,
    pwErr,
    h('div', { class: 'settings-pw-grid' },
      h('label', { class: 'field' }, h('span', {}, 'Mật khẩu hiện tại'), curPw),
      h('label', { class: 'field' }, h('span', {}, 'Mật khẩu mới (tối thiểu 4 ký tự)'), newPw),
      h('label', { class: 'field' }, h('span', {}, 'Nhập lại mật khẩu mới'), confirmPw)),
    h('div', { class: 'row end' }, h('button', { type: 'submit', class: 'primary' }, 'Đổi mật khẩu'))));
  }

  // 3. System check card: what this machine lacks to run orders, with the fix for each.
  const sysList = h('div', { class: 'syscheck' }, h('p', { class: 'muted small' }, 'Đang kiểm tra...'));
  const sysBtn = h('button', { type: 'button', class: 'ghost' }, 'Kiểm tra lại');
  const SYS_MARK = { ok: '✓', warn: '!', error: '✕', info: 'i' };
  const runSysCheck = async () => {
    sysBtn.disabled = true;
    sysList.replaceChildren(h('p', { class: 'muted small' }, 'Đang kiểm tra (có thể mất vài giây)...'));
    try {
      const rows = await api('/system-check');
      const bad = rows.filter((r) => r.status === 'error').length;
      const warn = rows.filter((r) => r.status === 'warn').length;
      sysList.replaceChildren(
        h('div', { class: `settings-status ${bad ? 'err' : warn ? 'warn' : 'ok'}` },
          bad ? `Có ${bad} lỗi cần sửa thì order mới chạy được.` : warn ? `Chạy được, có ${warn} điểm nên sửa.` : 'Máy đã sẵn sàng.'),
        ...rows.map((r) => h('div', { class: `syscheck-row ${r.status}` },
          h('span', { class: 'syscheck-mark', 'aria-hidden': 'true' }, SYS_MARK[r.status] ?? ''),
          h('div', {},
            h('strong', {}, r.label),
            h('div', { class: 'small' }, r.detail),
            r.fix && r.status !== 'ok' ? h('div', { class: 'small muted' }, `Cách sửa: ${r.fix}`) : null))));
    } catch (err) {
      const box = errorBox();
      showError(box, err);
      sysList.replaceChildren(box);
    } finally {
      sysBtn.disabled = false;
    }
  };
  sysBtn.onclick = runSysCheck;
  cards.push(h('section', { class: 'card settings-card' },
    head('Kiểm tra hệ thống', 'Máy này còn thiếu gì để chạy order và xuất video, kèm cách sửa.'),
    sysList,
    h('div', { class: 'row end' }, sysBtn)));

  // 4. Theme palette card
  const themeCard = h('section', { class: 'card settings-card' });
  const renderGrid = () => {
    const active = currentTheme();
    themeCard.replaceChildren(
      head('Màu giao diện', 'Bấm một ô màu là áp ngay cho toàn bộ web.'),
      h('div', { class: 'bo-mau' }, THEMES.map((t) => {
        const isOn = t.key === active;
        return h('button', {
          type: 'button',
          class: `o-mau ${isOn ? 'on' : ''}`,
          'aria-pressed': isOn ? 'true' : 'false',
          onclick: () => {
            applyTheme(t.key);
            renderGrid();
          },
        },
        h('span', { class: 'hai-o' },
          h('span', { style: `background:${t.light}` }),
          h('span', { style: `background:${t.dark}` }),
          isOn ? h('span', { class: 'dau-chon', 'aria-hidden': 'true' }, icon('check')) : null),
        h('span', { class: 'ten' }, `${t.name}${isOn ? ' - hiện tại' : ''}`));
      })));
  };
  cards.push(themeCard);

  page = { kind: 'theme' };
  shell(h('div', { class: 'settings-page' }, ...cards), { title: 'Cài đặt', navKey: 'theme' });
  renderGrid();
  runSysCheck();
}

// Free-form AI Chat & CapCut Project Assistant

const CHAT_QUICK_PROJECT = [
  {
    title: 'Xem lại timeline',
    prompt: 'Đọc project CapCut này, tóm tắt thời lượng, các track, danh sách chữ và kiểm tra xem có đoạn nào bị lỗi hoặc chồng không.',
  },
  {
    title: 'Rà chính tả phụ đề',
    prompt: 'Kiểm tra toàn bộ chữ và phụ đề trong project, liệt kê lỗi chính tả hoặc ngắt dòng chưa gọn rồi sửa giúp.',
  },
  {
    title: 'Đồng bộ font chữ',
    prompt: 'Liệt kê các font, cỡ chữ và màu đang dùng trong project này để thống nhất lại.',
  },
  {
    title: 'Chèn SFX chuyển cảnh',
    prompt: 'Xem các điểm cắt chính trong project và chèn SFX phù hợp từ kho dùng chung.',
  },
];

const CHAT_QUICK_FREE = [
  {
    title: 'Viết mở đầu 3 giây',
    prompt: 'Gợi ý giúp 5 câu mở đầu 3 giây cho video ngắn 9:16 (hỏi thêm nếu cần chủ đề).',
  },
  {
    title: 'Rút gọn lời thoại',
    prompt: 'Rút gọn đoạn lời thoại voice-off sao cho gọn, tự nhiên và đọc vừa khoảng 20–30 giây. Tôi sẽ gửi nội dung ngay sau đây.',
  },
  {
    title: 'Chia nhịp cắt B-roll',
    prompt: 'Gợi ý cách chia nhịp cắt A-roll / B-roll và đặt tiêu đề cho video bán hàng ngắn.',
  },
  {
    title: 'Tách phụ đề theo dòng',
    prompt: 'Tách lời thoại thành các dòng phụ đề ngắn (3–5 từ/dòng) và đánh dấu từ nên nhấn trên video dọc 9:16. Tôi sẽ gửi lời thoại ngay sau đây.',
  },
];

function parseRunnerLabel(label) {
  const m = String(label ?? '').match(/^(.+?)\s*\((.+)\)$/);
  return m ? { name: m[1].trim(), sub: m[2].trim() } : { name: String(label ?? ''), sub: '' };
}

function formatProjectListMeta(project) {
  const parts = [];
  if (project.durationSeconds) parts.push(`${Math.round(project.durationSeconds)}s`);
  if (project.modifiedMs) parts.push(new Date(project.modifiedMs).toLocaleDateString('vi-VN'));
  return parts.join(' · ');
}

async function showChat(requestedId = null) {
  const [chatsRes, capcutRes] = await Promise.all([
    api('/chats'),
    api('/capcut/projects').catch(() => ({ draftsDir: null, projects: [] })),
  ]);

  let threads = chatsRes.threads ?? [];
  let projects = capcutRes.projects ?? [];
  let activeThread = null;
  let draftProjectPath = '';
  let draftRunner = state.defaultRunner || 'claude';
  let sending = false;
  let refreshingProjects = false;
  let railQuery = '';
  let streamSource = null;
  let streamThreadId = null;
  let liveText = '';
  let liveStatus = '';
  let liveSteps = [];
  let liveBodyEl = null;
  let liveLabelEl = null;
  let liveStepsEl = null;
  let renamingId = null;
  let pendingFiles = []; // { file, previewUrl } | { folder, path }: folders are only pointed at, never uploaded

  const initialId = requestedId ?? threads[0]?.id ?? null;
  if (initialId) {
    activeThread = await api(`/chats/${initialId}`).catch(() => null);
    liveText = activeThread?.live_text ?? '';
    liveStatus = activeThread?.status_label ?? '';
    liveSteps = activeThread?.live_steps ?? [];
  }

  const railCount = h('span', { class: 'count' });
  const railSearchInput = h('input', {
    type: 'search',
    class: 'chat-rail-search',
    placeholder: 'Tìm cuộc trò chuyện…',
    'aria-label': 'Tìm cuộc trò chuyện',
    oninput: () => {
      railQuery = railSearchInput.value.trim().toLowerCase();
      railSearchClear.hidden = !railSearchInput.value;
      renderRail();
    },
  });
  const railSearchClear = h('button', {
    type: 'button',
    class: 'chat-rail-search-clear',
    hidden: true,
    'aria-label': 'Xoá tìm kiếm',
    onclick: () => {
      railSearchInput.value = '';
      railQuery = '';
      railSearchClear.hidden = true;
      renderRail();
      railSearchInput.focus();
    },
  }, icon('close'));
  const railSearchWrap = h('div', { class: 'chat-rail-search-wrap', hidden: true },
    icon('search'),
    railSearchInput,
    railSearchClear);
  const railList = h('div', { class: 'chat-thread-list' });
  const barSlot = h('div', { class: 'chat-bar' });
  const alertSlot = h('div', { class: 'chat-alert-slot' });
  const msgSlot = h('div', { class: 'chat-messages' });
  const pendingSlot = h('div', { class: 'chat-pending-files', hidden: true });
  let editing = false;
  const editBar = h('div', { class: 'chat-edit-bar', hidden: true },
    icon('pencil'),
    h('span', {}, 'Đang sửa tin nhắn cuối. Gửi lại để cập nhật câu trả lời.'),
    h('button', { type: 'button', class: 'ghost small', onclick: () => setEditing(false) }, 'Huỷ'));
  const errBox = errorBox();
  const fileInput = h('input', {
    type: 'file',
    multiple: true,
    class: 'visually-hidden',
    onchange: () => {
      addPendingFiles([...fileInput.files]);
      fileInput.value = '';
    },
  });
  const pickFolder = async () => {
    try {
      const res = await api('/chats/pick-folder', { method: 'POST', body: {} });
      if (!res.cancelled && res.path) addPendingFolder(res.path);
    } catch (err) {
      showToast({ title: 'Không mở được hộp chọn thư mục', body: err?.message || String(err), tone: 'failed' });
    }
  };
  const attachOpt = (ico, label, onclick) => h('button', {
    type: 'button',
    role: 'menuitem',
    class: 'chat-select-opt',
    onclick: () => { closeAgentSelects(); onclick(); },
  }, icon(ico), h('span', { class: 'tile-body' }, h('span', { class: 'tile-name' }, label)));
  const attachBtn = h('button', {
    type: 'button',
    class: 'ghost small chat-attach-btn',
    title: 'Đính kèm file, thư mục hoặc kéo thả / dán ảnh (Ctrl+V)',
    'aria-label': 'Đính kèm file hoặc thư mục',
    'aria-haspopup': 'menu',
    onclick: () => {
      const open = !attachWrap.classList.contains('open');
      closeAgentSelects();
      attachWrap.classList.toggle('open', open);
    },
  }, icon('paperclip'), h('span', {}, 'Đính kèm'));
  const attachWrap = h('div', { class: 'chat-select chat-attach-select' },
    attachBtn,
    h('div', { class: 'chat-select-menu chat-attach-menu', role: 'menu' },
      attachOpt('paperclip', 'File (ảnh, kịch bản, audio, video)', () => fileInput.click()),
      attachOpt('folder', 'Thư mục', pickFolder)));
  const textarea = h('textarea', {
    class: 'chat-input',
    rows: 2,
    placeholder: 'Nhập yêu cầu…',
  });
  let inputHistory = [];
  try { inputHistory = JSON.parse(localStorage.getItem('chatInputHistory') || '[]'); } catch {}
  if (!Array.isArray(inputHistory)) inputHistory = [];
  let historyPos = inputHistory.length;
  let historyDraft = '';
  const sendBtn = h('button', { type: 'submit', class: 'primary chat-send-btn' }, icon('send'), h('span', {}, 'Gửi'));
  const stopBtn = h('button', { type: 'button', class: 'danger-outline small chat-stop-btn', hidden: true }, icon('close'), 'Dừng');

  const scrollBottom = () => {
    requestAnimationFrame(() => {
      msgSlot.scrollTop = msgSlot.scrollHeight;
    });
  };

  const autoResize = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
  };
  textarea.addEventListener('input', autoResize);

  const renderPendingFiles = () => {
    pendingSlot.hidden = !pendingFiles.length;
    if (!pendingFiles.length) {
      pendingSlot.replaceChildren();
      return;
    }
    pendingSlot.replaceChildren(...pendingFiles.map((entry, idx) => {
      const name = entry.folder ?? entry.file.name;
      const sizeText = entry.path ? 'thư mục' : formatSize(entry.file.size);
      return h('div', { class: 'chat-file-chip' },
      entry.previewUrl ? h('img', { class: 'chat-file-thumb', src: entry.previewUrl, alt: name }) : icon(entry.folder ? 'folder' : 'paperclip'),
      h('span', { class: 'chat-file-name', title: entry.path ?? name }, name),
      h('span', { class: 'chat-file-size' }, sizeText),
      h('button', {
        type: 'button',
        class: 'ghost small chat-file-remove',
        'aria-label': `Gỡ ${name}`,
        onclick: () => {
          if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
          pendingFiles.splice(idx, 1);
          renderPendingFiles();
        },
      }, icon('close')));
    }));
  };

  const clearPendingFiles = () => {
    for (const entry of pendingFiles) {
      if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    }
    pendingFiles = [];
    renderPendingFiles();
  };

  const pendingFull = () => {
    if (pendingFiles.length < 10) return false;
    showToast({ title: 'Tối đa 10 mục mỗi tin nhắn', body: 'Hãy gửi trước rồi đính kèm tiếp.', tone: 'failed' });
    return true;
  };

  const addPendingFiles = (files) => {
    const incoming = [...files].filter((f) => f && f.size > 0);
    if (!incoming.length) return;
    for (const file of incoming) {
      if (pendingFull()) break;
      const isImg = (file.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name);
      pendingFiles.push({ file, previewUrl: isImg ? URL.createObjectURL(file) : null });
    }
    renderPendingFiles();
  };

  const addPendingFolder = (folderPath) => {
    if (pendingFiles.some((e) => e.path === folderPath) || pendingFull()) return;
    pendingFiles.push({ folder: folderPath.split(/[\\/]/).filter(Boolean).at(-1) || folderPath, path: folderPath });
    renderPendingFiles();
  };

  // The browser gives a dropped folder's name and contents but not its path, so the server looks it up on disk.
  const locateDroppedFolder = async (entry) => {
    try {
      const { matches } = await api('/chats/locate-folder', { method: 'POST', body: { name: entry.name, children: await folderFingerprint(entry) } });
      if (matches.length === 1) return addPendingFolder(matches[0]);
      showToast({
        title: matches.length ? `Có nhiều thư mục tên "${entry.name}"` : `Không tự tìm thấy thư mục "${entry.name}"`,
        body: 'Hãy chỉ đúng thư mục trong hộp thoại vừa mở.',
        tone: 'failed',
      });
      await pickFolder();
    } catch (err) {
      showToast({ title: `Không tìm được thư mục "${entry.name}"`, body: err?.message || String(err), tone: 'failed' });
    }
  };

  const closeStream = () => {
    if (streamSource) {
      streamSource.close();
      streamSource = null;
      streamThreadId = null;
    }
  };

  const buildStepsBox = (steps, running = false, open = false) => h('details', { class: `chat-steps ${running ? 'is-running' : ''}`, open },
    h('summary', { class: 'chat-steps-summary' },
      h('span', { class: 'chat-steps-count' }, running ? `Đã qua ${steps.length} bước` : `Đã thực hiện ${steps.length} bước`),
      icon('chevronDown')),
    h('ol', { class: 'chat-steps-list' }, ...steps.map((step) => h('li', {}, icon('check'), h('span', {}, step)))));

  const updateLiveSteps = () => {
    if (!liveStepsEl) return;
    liveStepsEl.hidden = !liveSteps.length;
    if (!liveSteps.length) {
      liveStepsEl.replaceChildren();
      return;
    }
    const prevOpen = Boolean(liveStepsEl.querySelector('details')?.open);
    liveStepsEl.replaceChildren(buildStepsBox(liveSteps, true, prevOpen));
  };

  const updateLiveBubble = () => {
    const wasNearBottom = msgSlot.scrollHeight - msgSlot.scrollTop - msgSlot.clientHeight < 140;
    if (liveLabelEl) liveLabelEl.textContent = liveStatus || 'Đang xử lý…';
    if (liveBodyEl) {
      liveBodyEl.hidden = !liveText;
      if (liveText) {
        const nodes = renderMarkdown(liveText, { threadId: activeThread?.id });
        liveBodyEl.replaceChildren(...nodes, h('span', { class: 'chat-cursor', 'aria-hidden': 'true' }));
      }
    }
    if (wasNearBottom) scrollBottom();
  };

  const ensureStream = () => {
    const id = activeThread?.id;
    const isRunning = activeThread?.status === 'running';
    if (!id || !isRunning || page !== chatPage) {
      closeStream();
      return;
    }
    if (streamSource && streamThreadId === id) return;
    closeStream();
    streamThreadId = id;
    const es = new EventSource(`${API_BASE}/chats/${id}/stream`);
    streamSource = es;

    es.addEventListener('state', (e) => {
      if (page !== chatPage || activeThread?.id !== id) return;
      const d = JSON.parse(e.data);
      liveStatus = d.status_label || '';
      liveText = d.live_text || '';
      if (Array.isArray(d.steps)) {
        liveSteps = d.steps;
        updateLiveSteps();
      }
      updateLiveBubble();
    });
    es.addEventListener('status', (e) => {
      if (page !== chatPage || activeThread?.id !== id) return;
      const d = JSON.parse(e.data);
      liveStatus = d.status_label || '';
      updateLiveBubble();
    });
    es.addEventListener('steps', (e) => {
      if (page !== chatPage || activeThread?.id !== id) return;
      const d = JSON.parse(e.data);
      if (Array.isArray(d.steps)) {
        liveSteps = d.steps;
        updateLiveSteps();
      }
    });
    es.addEventListener('delta', (e) => {
      if (page !== chatPage || activeThread?.id !== id) return;
      const d = JSON.parse(e.data);
      if (d.delta) {
        liveText += d.delta;
        updateLiveBubble();
      }
    });
    es.addEventListener('replace', (e) => {
      if (page !== chatPage || activeThread?.id !== id) return;
      const d = JSON.parse(e.data);
      liveText = d.live_text || '';
      updateLiveBubble();
    });
    es.addEventListener('done', async (e) => {
      closeStream();
      if (page !== chatPage || activeThread?.id !== id) return;
      const d = JSON.parse(e.data || '{}');
      liveText = '';
      liveStatus = '';
      liveSteps = [];
      await sync(true);
      if (!d.cancelled) playDoneChime(d.status === 'error');
    });
    es.onerror = () => {
      // Browser EventSource reconnects automatically unless closed; if thread finished, sync will close it.
    };
  };

  const renderRail = () => {
    railCount.textContent = threads.length ? String(threads.length) : '';
    railSearchWrap.hidden = threads.length < 4 && !railQuery;

    if (!threads.length) {
      railList.replaceChildren(h('div', { class: 'chat-rail-empty' },
        h('div', { class: 'chat-rail-empty-ico', 'aria-hidden': 'true' }, icon('chat')),
        h('p', { class: 'chat-rail-empty-title' }, 'Chưa có cuộc trò chuyện'),
        h('p', { class: 'muted small' }, 'Chọn project CapCut bên phải hoặc nhắn trực tiếp để bắt đầu.')));
      return;
    }

    const visible = railQuery
      ? threads.filter((t) => `${t.title || ''} ${t.project_name || ''}`.toLowerCase().includes(railQuery))
      : threads;

    if (!visible.length) {
      railList.replaceChildren(h('div', { class: 'chat-rail-empty' },
        h('p', { class: 'muted small' }, 'Không tìm thấy cuộc trò chuyện phù hợp.')));
      return;
    }

    const commitRename = async (t, rawNext) => {
      renamingId = null;
      const next = String(rawNext ?? '').trim();
      if (!next || next === t.title) {
        renderRail();
        return;
      }
      try {
        const updated = await api(`/chats/${t.id}`, { method: 'PATCH', body: { title: next } });
        if (activeThread?.id === t.id) {
          activeThread = updated;
          chatPage.activeThread = updated;
        }
        await refreshThreads();
      } catch (err) {
        showToast({ title: 'Không đổi được tên', body: err.message, tone: 'failed' });
      }
      renderRail();
    };

    const togglePin = async (t) => {
      const nextPinned = !t.pinned;
      try {
        const updated = await api(`/chats/${t.id}`, { method: 'PATCH', body: { pinned: nextPinned } });
        if (activeThread?.id === t.id) {
          activeThread = updated;
          chatPage.activeThread = updated;
        }
        await refreshThreads();
        renderRail();
      } catch (err) {
        showToast({ title: 'Không cập nhật được', body: err.message, tone: 'failed' });
      }
    };

    railList.replaceChildren(...visible.map((t) => {
      const isOn = activeThread?.id === t.id;
      const hasProj = Boolean(t.project_name);
      const isPinned = Boolean(t.pinned);
      const isRenaming = renamingId === t.id;

      let titleNode;
      if (isRenaming) {
        let finished = false;
        const input = h('input', {
          type: 'text',
          class: 'chat-thread-rename',
          value: t.title,
          maxLength: 120,
          'aria-label': 'Đổi tên cuộc trò chuyện',
          onclick: (e) => e.stopPropagation(),
          onkeydown: (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              finished = true;
              commitRename(t, input.value);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              finished = true;
              renamingId = null;
              renderRail();
            }
          },
          onblur: () => {
            if (!finished) {
              finished = true;
              commitRename(t, input.value);
            }
          },
        });
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        titleNode = input;
      } else {
        titleNode = h('span', {
          class: 'chat-thread-title',
          title: `${t.title} (nhấp đúp để đổi tên)`,
          ondblclick: (e) => {
            e.stopPropagation();
            renamingId = t.id;
            renderRail();
          },
        }, t.title);
      }

      const item = h('div', {
        class: `chat-thread-item ${isOn ? 'is-selected' : ''} ${isPinned ? 'is-pinned' : ''}`,
        onclick: () => {
          if (renamingId === t.id) return;
          openThread(t.id);
        },
      },
        h('span', { class: `chat-thread-ico ${hasProj ? 'is-project' : ''}`, 'aria-hidden': 'true' },
          icon(hasProj ? 'folder' : 'chat')),
        h('div', { class: 'chat-thread-main' },
          h('div', { class: 'chat-thread-title-row' },
            t.status === 'running' ? h('span', { class: 'chat-live-dot', title: 'Đang xử lý' }) : null,
            isPinned ? h('span', { class: 'chat-pin-mark', title: 'Đã ghim' }, icon('pin')) : null,
            titleNode),
          h('div', { class: 'chat-thread-meta' },
            hasProj
              ? h('span', { class: 'chat-proj-tag', title: t.project_name }, h('span', {}, t.project_name))
              : h('span', { class: 'chat-free-tag' }, 'Chat tự do'),
            h('span', { class: 'chat-thread-time' }, formatWhen(t.updated_at)))),
        !isRenaming ? h('div', { class: 'chat-thread-actions' },
          h('button', {
            type: 'button',
            class: `ghost small chat-thread-act ${isPinned ? 'is-active' : ''}`,
            title: isPinned ? 'Bỏ ghim' : 'Ghim lên đầu',
            'aria-label': isPinned ? 'Bỏ ghim cuộc trò chuyện' : 'Ghim cuộc trò chuyện',
            onclick: (e) => {
              e.stopPropagation();
              togglePin(t);
            },
          }, icon('pin')),
          h('button', {
            type: 'button',
            class: 'ghost small chat-thread-act',
            title: 'Đổi tên',
            'aria-label': 'Đổi tên cuộc trò chuyện',
            onclick: (e) => {
              e.stopPropagation();
              renamingId = t.id;
              renderRail();
            },
          }, icon('pencil')),
          h('button', {
            type: 'button',
            class: 'ghost small chat-thread-del',
            title: 'Xoá cuộc trò chuyện',
            'aria-label': 'Xoá cuộc trò chuyện',
            onclick: async (e) => {
              e.stopPropagation();
              if (!(await ask(`Xoá cuộc trò chuyện "${t.title}"? Các bản sao lưu của cuộc trò chuyện này cũng sẽ bị xoá. Log hỗ trợ được giữ thêm 30 ngày trên máy này.`, 'Xoá', true))) return;
              try {
                await api(`/chats/${t.id}`, { method: 'DELETE' });
                threads = threads.filter((x) => x.id !== t.id);
                chatPage.threads = threads;
                if (activeThread?.id === t.id) {
                  closeStream();
                  liveText = '';
                  liveStatus = '';
                  liveSteps = [];
                  activeThread = threads[0] ? await api(`/chats/${threads[0].id}`).catch(() => null) : null;
                  chatPage.activeThread = activeThread;
                  history.replaceState(null, '', activeThread ? `#/chat/${activeThread.id}` : '#/chat');
                }
                renderAll();
              } catch (err) {
                showToast({ title: 'Không xoá được', body: err.message, tone: 'failed' });
              }
            },
          }, icon('trash'))) : null);
      return item;
    }));
  };

  const selectProject = async (val) => {
    const nextPath = val || null;
    const currentPath = activeThread ? (activeThread.project_path ?? null) : (draftProjectPath || null);
    if (nextPath === currentPath) return;
    errBox.hidden = true;
    if (!activeThread) {
      draftProjectPath = nextPath ?? '';
      renderAll();
      return;
    }
    try {
      activeThread = await api(`/chats/${activeThread.id}`, {
        method: 'PATCH',
        body: { projectPath: nextPath },
      });
      chatPage.activeThread = activeThread;
      await refreshThreads();
      renderAll();
      showToast({
        title: nextPath ? 'Đã gắn project CapCut' : 'Đã chuyển sang Chat tự do',
        body: activeThread.project_name || 'Không gắn với project CapCut nào.',
        tone: 'done',
      });
    } catch (err) {
      showError(errBox, err);
      renderBar();
    }
  };

  const selectRunner = async (next) => {
    const currentRunner = activeThread ? (activeThread.runner || state.defaultRunner || 'claude') : draftRunner;
    if (next === currentRunner) return;
    errBox.hidden = true;
    if (!activeThread) {
      draftRunner = next;
      renderBar();
      return;
    }
    try {
      activeThread = await api(`/chats/${activeThread.id}`, {
        method: 'PATCH',
        body: { runner: next },
      });
      chatPage.activeThread = activeThread;
      renderBar();
      const label = RUNNER_NAMES[next] ?? next;
      showToast({
        title: `Đã chuyển sang ${label}`,
        body: activeThread.messages?.length
          ? 'Lượt tiếp theo vẫn giữ mạch hội thoại hiện tại.'
          : 'Đã sẵn sàng.',
        tone: 'done',
      });
    } catch (err) {
      showError(errBox, err);
    }
  };

  const reloadProjects = async () => {
    if (refreshingProjects) return;
    refreshingProjects = true;
    renderBar();
    try {
      const res = await api('/capcut/projects').catch(() => ({ projects: [] }));
      projects = res.projects ?? [];
      if (activeThread) {
        activeThread = await api(`/chats/${activeThread.id}`).catch(() => activeThread);
        chatPage.activeThread = activeThread;
      }
      showToast({ title: 'Đã cập nhật', body: `Tìm thấy ${projects.length} project CapCut.`, tone: 'done' });
    } finally {
      refreshingProjects = false;
      renderAll();
    }
  };

  const renderBar = () => {
    const currentProjectPath = activeThread ? (activeThread.project_path ?? '') : draftProjectPath;
    const currentRunner = activeThread ? (activeThread.runner || state.defaultRunner || 'claude') : draftRunner;
    const isRunning = activeThread?.status === 'running';
    const runnerEntries = Object.entries(Object.keys(state.runners).length ? state.runners : RUNNER_NAMES);
    const currentProjectObj = projects.find((p) => p.path === currentProjectPath);
    const currentProjectLabel = currentProjectPath
      ? (activeThread?.project_name || currentProjectObj?.name || currentProjectPath)
      : '';

    const barKey = JSON.stringify({
      id: activeThread?.id ?? 'new',
      proj: currentProjectPath,
      projLabel: currentProjectLabel,
      runner: currentRunner,
      running: isRunning,
      refreshing: refreshingProjects,
      capcutDrafts: Boolean(chatsRes.capcutDrafts),
      runners: runnerEntries.map(([k]) => k).join(','),
      projects: projects.map((p) => `${p.path}:${p.modifiedMs || 0}:${p.encrypted ? 1 : 0}`).join('|'),
    });

    patch(barSlot, barKey, () => {
      // Custom searchable CapCut Project Picker
      const projectPicker = (() => {
        const isAttached = Boolean(currentProjectPath);
        const btn = h('button', {
          type: 'button',
          class: `chat-select-btn is-project ${isAttached ? 'is-attached' : ''}`,
          disabled: isRunning,
          'aria-haspopup': 'listbox',
          'aria-expanded': 'false',
          'aria-label': 'Chọn project CapCut',
          onclick: (e) => {
            e.stopPropagation();
            if (isRunning) return;
            closeAgentSelects(wrap);
            const isOpen = wrap.classList.toggle('open');
            btn.setAttribute('aria-expanded', String(isOpen));
            if (isOpen && searchInput) {
              searchInput.value = '';
              renderProjectOptions('');
              requestAnimationFrame(() => searchInput.focus());
            }
          },
        },
          h('span', { class: `chat-select-ico ${isAttached ? 'is-accent' : ''}`, 'aria-hidden': 'true' },
            icon(isAttached ? 'folder' : 'chat')),
          h('span', { class: 'chat-select-text' },
            h('span', { class: 'chat-select-name' }, isAttached ? currentProjectLabel : 'Chat tự do'),
            !isAttached ? h('span', { class: 'chat-select-sub' }, 'Không gắn project') : null),
          icon('chevronDown'));

        const searchInput = projects.length > 0 ? h('input', {
          type: 'search',
          class: 'chat-menu-search',
          placeholder: 'Tìm project CapCut…',
          'aria-label': 'Tìm project CapCut',
          onclick: (e) => e.stopPropagation(),
          oninput: () => renderProjectOptions(searchInput.value.trim().toLowerCase()),
        }) : null;

        const listEl = h('div', { class: 'chat-select-list', role: 'listbox', 'aria-label': 'Danh sách project CapCut' });

        const sortedProjects = [...projects]
          .sort((a, b) => Number(Boolean(a.encrypted)) - Number(Boolean(b.encrypted)) || (b.modifiedMs || 0) - (a.modifiedMs || 0));

        const renderProjectOptions = (query = '') => {
          const items = [];
          if (!query || 'chat tự do không gắn project'.includes(query)) {
            const active = !currentProjectPath;
            items.push(h('button', {
              type: 'button',
              role: 'option',
              class: `chat-select-opt ${active ? 'on' : ''}`,
              'aria-selected': String(active),
              onclick: () => {
                closeAgentSelects();
                selectProject('');
              },
            },
              h('span', { class: 'chat-opt-ico', 'aria-hidden': 'true' }, icon('chat')),
              h('span', { class: 'tile-body' },
                h('span', { class: 'tile-name' }, 'Chat tự do'),
                h('span', { class: 'tile-sub' }, 'Hỏi đáp, lên kịch bản · không đụng file CapCut')),
              icon('check')));
          }

          const filtered = query
            ? sortedProjects.filter((p) => p.name.toLowerCase().includes(query))
            : sortedProjects;

          const hasExternal = Boolean(currentProjectPath && !projects.some((p) => p.path === currentProjectPath));

          if (filtered.length || hasExternal) {
            items.push(h('div', { class: 'chat-menu-section' },
              h('span', {}, 'Project CapCut trên máy'),
              h('span', { class: 'chat-menu-count' }, String(filtered.length + (hasExternal ? 1 : 0)))));
          }

          if (hasExternal && (!query || currentProjectLabel.toLowerCase().includes(query))) {
            items.push(h('button', {
              type: 'button',
              role: 'option',
              class: 'chat-select-opt on',
              'aria-selected': 'true',
              onclick: () => closeAgentSelects(),
            },
              h('span', { class: 'chat-opt-ico is-project', 'aria-hidden': 'true' }, icon('folder')),
              h('span', { class: 'tile-body' },
                h('span', { class: 'tile-name' }, currentProjectLabel),
                h('span', { class: 'tile-sub' }, 'Thư mục không có trong danh sách hiện tại')),
              icon('check')));
          }

          for (const p of filtered) {
            const active = currentProjectPath === p.path;
            const meta = formatProjectListMeta(p);
            items.push(h('button', {
              type: 'button',
              role: 'option',
              class: `chat-select-opt ${active ? 'on' : ''} ${p.encrypted ? 'is-dim' : ''}`,
              disabled: Boolean(p.encrypted),
              title: p.encrypted ? 'Project bị mã hoá, không thể sửa trực tiếp' : p.name,
              'aria-selected': String(active),
              onclick: () => {
                closeAgentSelects();
                selectProject(p.path);
              },
            },
              h('span', { class: 'chat-opt-ico is-project', 'aria-hidden': 'true' }, icon('folder')),
              h('span', { class: 'tile-body' },
                h('span', { class: 'chat-opt-name-row' },
                  h('span', { class: 'tile-name' }, p.name),
                  p.encrypted ? h('span', { class: 'learn-tag is-warn' }, 'Mã hoá') : null),
                meta ? h('span', { class: 'tile-sub' }, meta) : null),
              icon('check')));
          }

          if (!filtered.length && !hasExternal) {
            items.push(h('div', { class: 'chat-menu-empty' },
              projects.length
                ? 'Không tìm thấy project nào khớp từ khoá.'
                : 'Chưa phát hiện project CapCut trên máy.'));
          }

          listEl.replaceChildren(...items);
        };

        renderProjectOptions('');

        const menuHead = searchInput
          ? h('div', { class: 'chat-menu-head' },
            h('div', { class: 'chat-menu-search-wrap' }, icon('search'), searchInput))
          : null;

        const menu = h('div', { class: 'chat-select-menu is-project' }, menuHead, listEl);
        const wrap = h('div', { class: 'chat-select is-project' }, btn, menu);
        return wrap;
      })();

      const refreshBtn = h('button', {
        type: 'button',
        class: `ghost small chat-icon-btn ${refreshingProjects ? 'is-spinning' : ''}`,
        title: 'Tải lại danh sách project CapCut',
        'aria-label': 'Tải lại danh sách project CapCut',
        disabled: refreshingProjects,
        onclick: reloadProjects,
      }, icon('refresh'));

      // Custom AI Model Picker (matching .agent-select design system)
      const runnerPicker = (() => {
        const activeLabel = runnerEntries.find(([k]) => k === currentRunner)?.[1] ?? currentRunner;
        const activeParsed = parseRunnerLabel(activeLabel);

        if (runnerEntries.length <= 1) {
          return h('div', { class: 'chat-runner-badge', title: activeLabel },
            h('span', { class: 'chat-select-ico is-accent', 'aria-hidden': 'true' }, icon('troly')),
            h('span', { class: 'chat-select-name' }, activeParsed.name));
        }

        const btn = h('button', {
          type: 'button',
          class: 'chat-select-btn is-runner',
          disabled: isRunning,
          'aria-haspopup': 'listbox',
          'aria-expanded': 'false',
          'aria-label': 'Chọn model',
          onclick: (e) => {
            e.stopPropagation();
            if (isRunning) return;
            closeAgentSelects(wrap);
            const isOpen = wrap.classList.toggle('open');
            btn.setAttribute('aria-expanded', String(isOpen));
          },
        },
          h('span', { class: 'chat-select-ico is-accent', 'aria-hidden': 'true' }, icon('troly')),
          h('span', { class: 'chat-select-text' },
            h('span', { class: 'chat-select-name' }, activeParsed.name),
            activeParsed.sub ? h('span', { class: 'chat-select-sub' }, activeParsed.sub) : null),
          icon('chevronDown'));

        const options = runnerEntries.map(([key, label]) => {
          const parsed = parseRunnerLabel(label);
          const active = key === currentRunner;
          return h('button', {
            type: 'button',
            role: 'option',
            class: `chat-select-opt ${active ? 'on' : ''}`,
            'aria-selected': String(active),
            onclick: () => {
              closeAgentSelects();
              selectRunner(key);
            },
          },
            h('span', { class: 'tile-body' },
              h('span', { class: 'tile-name' }, parsed.name),
              parsed.sub ? h('span', { class: 'tile-sub' }, parsed.sub) : null),
            icon('check'));
        });

        const menu = h('div', { class: 'chat-select-menu is-runner', role: 'listbox', 'aria-label': 'Chọn model' },
          h('div', { class: 'chat-menu-section' }, h('span', {}, 'Model')),
          ...options);

        const wrap = h('div', { class: 'chat-select is-runner' }, btn, menu);
        return wrap;
      })();

      const metaChip = !currentProjectPath && !projects.length && !chatsRes.capcutDrafts
        ? h('span', { class: 'chat-meta-chip is-muted' }, 'Chưa phát hiện CapCut')
        : null;

      return [
        h('div', { class: 'chat-bar-left' },
          projectPicker,
          refreshBtn,
          metaChip),
        h('div', { class: 'chat-bar-right' },
          activeThread ? h('a', {
            class: 'button small ghost',
            href: `/api/chats/${activeThread.id}/support-log`,
            download: '',
            title: 'Tải một file .zip gồm tin nhắn, log AI, skill và file project CapCut của cuộc trò chuyện này để gửi người hỗ trợ. Không kèm video, ảnh, âm thanh.',
          }, icon('download'), 'Xuất log') : null,
          runnerPicker),
      ];
    });

    if (activeThread?.project_summary?.encrypted) {
      alertSlot.replaceChildren(
        h('div', { class: 'chat-alert', role: 'status' },
          icon('alert'),
          h('div', {},
            h('strong', {}, 'Project bị mã hoá: '),
            'Bản CapCut này mã hoá file project nên không thể đọc hay sửa trực tiếp. Vẫn có thể chat và xử lý media bình thường.')));
    } else if (activeThread?.capcut_running) {
      alertSlot.replaceChildren(
        h('div', { class: 'chat-alert', role: 'status' },
          icon('alert'),
          h('div', {},
            h('strong', {}, 'CapCut đang mở: '),
            'Vẫn trả lời được nhưng chưa thể sửa project vì CapCut sẽ ghi đè thay đổi. Hãy đóng CapCut rồi gửi lại nếu cần sửa.')));
    } else {
      alertSlot.replaceChildren();
    }
  };

  const renderMessages = (forceScroll = false) => {
    const msgs = (activeThread?.messages ?? []).filter((m) => !m.queued);
    const queuedMsgs = (activeThread?.messages ?? []).filter((m) => m.queued);
    const isRunning = activeThread?.status === 'running';
    const hasProject = Boolean(activeThread ? activeThread.project_path : draftProjectPath);
    const projName = activeThread?.project_name || projects.find((p) => p.path === draftProjectPath)?.name || '';

    stopBtn.hidden = !isRunning;
    sendBtn.disabled = sending;
    attachBtn.disabled = sending || editing;

    const key = JSON.stringify({
      id: activeThread?.id ?? 'new',
      proj: activeThread?.project_path ?? draftProjectPath,
      projName,
      status: activeThread?.status ?? 'idle',
      err: activeThread?.error ?? '',
      msgs: msgs.map((m) => [m.id, m.can_undo, m.restored_at, m.attachments?.length ?? 0, m.runner ?? '', m.steps?.length ?? 0]),
      queued: queuedMsgs.map((m) => m.id),
    });

    const wasNearBottom = msgSlot.scrollHeight - msgSlot.scrollTop - msgSlot.clientHeight < 120;
    patch(msgSlot, key, () => {
      liveBodyEl = null;
      liveLabelEl = null;
      liveStepsEl = null;
      if (!msgs.length && !isRunning && !queuedMsgs.length) {
        const quickList = hasProject ? CHAT_QUICK_PROJECT : CHAT_QUICK_FREE;
        return h('div', { class: 'chat-welcome' },
          h('h2', {}, hasProject ? `Project ${projName}` : 'Trợ lý AI'),
          h('p', { class: 'muted' }, hasProject
            ? 'Nhập yêu cầu chỉnh sửa cho project này. Bản cũ được tự động sao lưu trước mỗi lần sửa.'
            : 'Chọn project CapCut ở thanh trên để sửa trực tiếp, hoặc nhắn bên dưới để hỏi đáp.'),
          h('div', { class: 'chat-quick-list' },
            ...quickList.map((q) => h('button', {
              type: 'button',
              class: 'chat-quick-chip',
              onclick: () => sendText(q.prompt),
            }, q.title))));
      }

      const lastUserId = msgs.filter((m) => m.role === 'user').at(-1)?.id;
      const lastMsg = msgs.at(-1);
      const nodes = msgs.map((m) => {
        if (m.role === 'user') {
          const atts = m.attachments ?? [];
          return h('div', { class: 'chat-msg is-user' },
            h('div', { class: 'chat-bubble is-user' },
              atts.length ? h('div', { class: 'chat-att-list' }, ...atts.map((a) => {
                if (a.kind === 'folder') {
                  return h('span', { class: 'chat-att-pill', title: a.name },
                    icon('folder'),
                    h('span', {}, a.name));
                }
                const url = `${API_BASE}/chats/${activeThread.id}/attachments/${encodeURIComponent(a.stored)}`;
                const mediaKind = chatMediaKind(a);
                if (mediaKind === 'image') {
                  return h('a', {
                    class: 'chat-att-img-link',
                    href: url,
                    title: a.name,
                    onclick: onChatMediaClick({ url, kind: 'image', title: a.name }),
                  }, h('img', { class: 'chat-att-img', src: url, alt: a.name }));
                }
                if (mediaKind === 'video' || mediaKind === 'audio') {
                  return h('a', {
                    class: 'chat-att-pill is-media',
                    href: url,
                    title: `Xem ${a.name}`,
                    onclick: onChatMediaClick({ url, kind: mediaKind, title: a.name }),
                  },
                  icon(mediaKind === 'video' ? 'video' : 'volume'),
                  h('span', {}, a.name));
                }
                return h('a', { class: 'chat-att-pill', href: url, target: '_blank', rel: 'noreferrer', title: a.name },
                  icon('paperclip'),
                  h('span', {}, a.name));
              })) : null,
              m.text ? h('div', { class: 'prose' }, m.text) : null,
              h('div', { class: 'chat-msg-foot' },
                m.id === lastUserId && !isRunning ? h('button', {
                  type: 'button',
                  class: 'ghost small chat-copy-btn',
                  title: 'Sửa và gửi lại',
                  onclick: () => setEditing(true, m.text),
                }, icon('pencil'), h('span', {}, 'Sửa')) : null,
                formatWhen(m.created_at))));
        }

        const copyBtn = m.text ? (() => {
          const copyLabel = h('span', {}, 'Sao chép');
          const btn = h('button', {
            type: 'button',
            class: 'ghost small chat-copy-btn',
            title: 'Sao chép nội dung',
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(m.text);
                copyLabel.textContent = 'Đã chép';
                btn.classList.add('is-copied');
                setTimeout(() => {
                  copyLabel.textContent = 'Sao chép';
                  btn.classList.remove('is-copied');
                }, 1600);
              } catch {
                showToast({ title: 'Không sao chép được', body: 'Trình duyệt chặn quyền clipboard.', tone: 'failed' });
              }
            },
          }, icon('copy'), copyLabel);
          return btn;
        })() : null;

        const hasEditBar = Boolean(m.can_undo || m.restored_at);
        const msgSteps = Array.isArray(m.steps) ? m.steps : [];
        const modelLabel = m.runner ? (RUNNER_NAMES[m.runner] ?? m.runner) : null;

        return h('div', { class: 'chat-msg is-ai' },
          h('div', { class: 'chat-avatar', 'aria-hidden': 'true' }, icon('troly')),
          h('div', { class: 'chat-bubble is-ai' },
            msgSteps.length ? buildStepsBox(msgSteps, false, false) : null,
            h('div', { class: 'chat-md chat-ai-body' }, renderMarkdown(m.text, { threadId: activeThread?.id })),
            hasEditBar ? h('div', { class: 'chat-edit-strip' },
              m.can_undo ? h('span', { class: 'chat-backup-tag' }, icon('folder'), 'Đã sửa project · Có bản sao lưu') : null,
              m.can_undo ? h('button', {
                type: 'button',
                class: 'small chat-undo-btn',
                disabled: isRunning,
                onclick: async () => {
                  if (!(await ask(`Khôi phục project CapCut về trạng thái trước lượt sửa này?${handEditNote()}`, 'Hoàn tác'))) return;
                  try {
                    activeThread = await api(`/chats/${activeThread.id}/messages/${m.id}/undo`, { method: 'POST' });
                    renderAll();
                    showToast({ title: 'Đã hoàn tác project CapCut', body: 'Bạn có thể mở lại CapCut để kiểm tra.', tone: 'done' });
                  } catch (err) {
                    showToast({ title: 'Chưa hoàn tác được', body: err.message, tone: 'failed' });
                  }
                },
              }, icon('undo'), 'Hoàn tác') : null,
              m.restored_at ? h('span', { class: 'chat-restored-tag' }, icon('check'), 'Đã hoàn tác') : null) : null,
            h('div', { class: 'chat-msg-foot' },
              h('span', { class: 'chat-msg-meta' },
                modelLabel ? h('span', { class: `chat-runner-pill is-${m.runner}` }, modelLabel) : null,
                h('span', {}, formatWhen(m.created_at))),
              h('span', { class: 'row' },
                copyBtn,
                m === lastMsg && !isRunning ? h('button', {
                  type: 'button',
                  class: 'ghost small chat-copy-btn',
                  title: 'Trả lời lại',
                  onclick: () => retryLast(),
                }, icon('refresh'), h('span', {}, 'Tạo lại')) : null))));
      });

      if (isRunning) {
        liveLabelEl = h('span', { class: 'chat-thinking-label' }, liveStatus || activeThread.status_label || 'Đang xử lý…');
        liveStepsEl = h('div', { class: 'chat-live-steps', hidden: !liveSteps.length },
          liveSteps.length ? buildStepsBox(liveSteps, true, false) : null);
        liveBodyEl = h('div', { class: 'chat-md chat-ai-body chat-live-body', hidden: !liveText },
          ...(liveText ? [...renderMarkdown(liveText, { threadId: activeThread?.id }), h('span', { class: 'chat-cursor', 'aria-hidden': 'true' })] : []));
        nodes.push(h('div', { class: 'chat-msg is-ai' },
          h('div', { class: 'chat-avatar is-pulsing', 'aria-hidden': 'true' }, icon('troly')),
          h('div', { class: 'chat-bubble is-ai is-streaming' },
            liveStepsEl,
            liveBodyEl,
            h('div', { class: 'chat-stream-status' },
              h('span', { class: 'chat-dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
              liveLabelEl))));
      }

      if (activeThread?.status === 'error' && activeThread.error) {
        nodes.push(h('div', { class: 'chat-error-banner', role: 'alert' },
          icon('alert'),
          h('div', {},
            h('strong', {}, 'Có lỗi xảy ra: '),
            activeThread.error,
            h('div', {}, h('button', { type: 'button', class: 'small', onclick: () => retryLast() }, icon('refresh'), 'Thử lại')))));
      }

      for (const m of queuedMsgs) {
        nodes.push(h('div', { class: 'chat-msg is-user is-queued' },
          h('div', { class: 'chat-bubble is-user' },
            m.attachments?.length ? h('div', { class: 'chat-att-list' }, ...m.attachments.map((a) => h('span', { class: 'chat-att-pill', title: a.name }, icon(a.kind === 'folder' ? 'folder' : 'paperclip'), h('span', {}, a.name)))) : null,
            m.text ? h('div', { class: 'prose' }, m.text) : null,
            h('div', { class: 'chat-msg-foot' },
              h('span', { class: 'chat-queued-tag' }, isRunning ? 'Đang chờ lượt hiện tại xong' : 'Chưa gửi'),
              h('button', {
                type: 'button',
                class: 'ghost small chat-copy-btn',
                title: 'Bỏ tin nhắn này khỏi hàng chờ',
                onclick: () => removeQueued(m.id),
              }, icon('close'), h('span', {}, 'Huỷ'))))));
      }
      if (queuedMsgs.length && !isRunning) {
        nodes.push(h('div', { class: 'chat-queued-note' },
          h('span', { class: 'muted small' }, 'Lượt trước không hoàn tất nên tin đang chờ chưa được gửi.'),
          h('button', { type: 'button', class: 'small', onclick: () => sendText('') }, icon('send'), 'Gửi ngay')));
      }

      return h('div', { class: 'chat-msg-list' }, ...nodes);
    });

    if (isRunning) {
      updateLiveSteps();
      updateLiveBubble();
    }
    if (forceScroll || wasNearBottom) scrollBottom();
  };

  const renderAll = (forceScroll = false) => {
    if (renamingId === null) renderRail();
    renderBar();
    renderMessages(forceScroll);
    ensureStream();
  };

  const refreshThreads = async () => {
    const res = await api('/chats');
    threads = res.threads ?? [];
    chatPage.threads = threads;
  };

  const openThread = async (id) => {
    errBox.hidden = true;
    if (editing) setEditing(false);
    closeStream();
    try {
      activeThread = await api(`/chats/${id}`);
      liveText = activeThread?.live_text ?? '';
      liveStatus = activeThread?.status_label ?? '';
      liveSteps = activeThread?.live_steps ?? [];
      renamingId = null;
      chatPage.activeThread = activeThread;
      history.replaceState(null, '', `#/chat/${id}`);
      renderAll(true);
    } catch (err) {
      showError(errBox, err);
    }
  };

  const startNewChat = () => {
    errBox.hidden = true;
    if (editing) setEditing(false);
    closeStream();
    activeThread = null;
    liveText = '';
    liveStatus = '';
    liveSteps = [];
    renamingId = null;
    chatPage.activeThread = null;
    history.replaceState(null, '', '#/chat');
    renderAll(true);
    textarea.focus();
  };

  // Restoring a backup wipes what the editor changed in CapCut after the AI's turn; say so before they confirm.
  const handEditNote = () => (activeThread?.hand_edited
    ? ' ⚠️ Bạn đã tự sửa project trong CapCut sau lượt AI: các chỉnh sửa tay đó cũng sẽ mất.'
    : '');

  // Regenerate / edit / retry. Undoing the old answer's project change happens on the server.
  const retryLast = async (text) => {
    if (sending || !activeThread || activeThread.status === 'running') return false;
    const last = activeThread.messages?.at(-1);
    if (last?.can_undo && !(await ask(`Lượt trước đã sửa project CapCut. Chạy lại sẽ hoàn tác thay đổi đó trước.${handEditNote()} Tiếp tục?`, 'Tiếp tục'))) return false;
    errBox.hidden = true;
    sending = true;
    sendBtn.disabled = true;
    try {
      liveText = '';
      liveStatus = 'Đang chuẩn bị…';
      liveSteps = [];
      activeThread = await api(`/chats/${activeThread.id}/retry`, { method: 'POST', body: text === undefined ? {} : { text } });
      chatPage.activeThread = activeThread;
      await refreshThreads();
      renderAll(true);
      return true;
    } catch (err) {
      showError(errBox, err);
      return false;
    } finally {
      sending = false;
      sendBtn.disabled = false;
    }
  };

  const setEditing = (on, text = '') => {
    editing = on;
    editBar.hidden = !on;
    attachBtn.disabled = on || sending;
    textarea.value = on ? text : '';
    autoResize();
    if (on) textarea.focus();
  };

  const sendText = async (raw) => {
    const text = String(raw ?? '').trim();
    if (editing) {
      if (text && (await retryLast(text))) setEditing(false);
      return;
    }
    const hasQueue = activeThread?.messages?.some((m) => m.queued);
    const running = activeThread?.status === 'running';
    if ((!text && !pendingFiles.length && (running || !hasQueue)) || sending) return;
    if (text && inputHistory.at(-1) !== text) {
      inputHistory.push(text);
      localStorage.setItem('chatInputHistory', JSON.stringify(inputHistory.slice(-100)));
    }
    historyPos = inputHistory.length;
    errBox.hidden = true;
    sending = true;
    sendBtn.disabled = true;
    try {
      if (!activeThread) {
        activeThread = await api('/chats', {
          method: 'POST',
          body: {
            projectPath: draftProjectPath || null,
            runner: draftRunner,
          },
        });
        history.replaceState(null, '', `#/chat/${activeThread.id}`);
      }
      const filesToSend = pendingFiles.filter((e) => e.file).map((e) => e.file);
      const linkedFolders = pendingFiles.filter((e) => e.path).map((e) => e.path);
      let payload;
      if (filesToSend.length || linkedFolders.length) {
        const form = new FormData();
        form.append('text', text);
        if (linkedFolders.length) form.append('folders', JSON.stringify(linkedFolders));
        for (const f of filesToSend) form.append('files', f);
        payload = form;
      } else {
        payload = { text };
      }
      textarea.value = '';
      autoResize();
      clearPendingFiles();
      if (!running) {
        liveText = '';
        liveStatus = 'Đang chuẩn bị…';
        liveSteps = [];
      }
      activeThread = await api(`/chats/${activeThread.id}/messages`, {
        method: 'POST',
        body: payload,
      });
      chatPage.activeThread = activeThread;
      await refreshThreads();
      renderAll(true);
    } catch (err) {
      showError(errBox, err);
    } finally {
      sending = false;
      sendBtn.disabled = false;
    }
  };

  const removeQueued = async (msgId) => {
    if (!activeThread) return;
    try {
      activeThread = await api(`/chats/${activeThread.id}/queue/${msgId}`, { method: 'DELETE' });
      chatPage.activeThread = activeThread;
      renderAll();
    } catch (err) {
      showError(errBox, err);
    }
  };

  stopBtn.addEventListener('click', async () => {
    if (!activeThread) return;
    try {
      closeStream();
      liveText = '';
      liveStatus = '';
      liveSteps = [];
      activeThread = await api(`/chats/${activeThread.id}/cancel`, { method: 'POST' });
      chatPage.activeThread = activeThread;
      await refreshThreads();
      renderAll();
    } catch (err) {
      showError(errBox, err);
    }
  });

  const composerBox = h('div', { class: 'chat-composer-box' },
    editBar,
    pendingSlot,
    textarea,
    h('div', { class: 'chat-composer-foot' },
      h('div', { class: 'chat-composer-tools' },
        fileInput,
        attachWrap),
      h('div', { class: 'row' }, stopBtn, sendBtn)));

  // Drag & drop files onto the composer box.
  composerBox.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      composerBox.classList.add('is-dragover');
    }
  });
  composerBox.addEventListener('dragleave', () => composerBox.classList.remove('is-dragover'));
  composerBox.addEventListener('drop', async (e) => {
    composerBox.classList.remove('is-dragover');
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    // Entries must be read before the first await: the browser empties DataTransfer once the handler yields.
    const items = [...(e.dataTransfer.items ?? [])]
      .filter((it) => it.kind === 'file')
      .map((it) => ({ entry: it.webkitGetAsEntry?.(), file: it.getAsFile() }));
    if (!items.some((it) => it.entry)) {
      addPendingFiles(e.dataTransfer.files);
      return;
    }
    addPendingFiles(items.filter((it) => !it.entry?.isDirectory).map((it) => it.file));
    for (const { entry } of items.filter((it) => it.entry?.isDirectory)) await locateDroppedFolder(entry);
  });

  // Paste screenshots/images directly from clipboard.
  textarea.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.items ?? [])]
      .filter((it) => it.kind === 'file')
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (files.length) addPendingFiles(files);
  });

  const composerForm = h('form', {
    class: 'chat-composer',
    onsubmit: (e) => {
      e.preventDefault();
      sendText(textarea.value);
    },
  }, errBox, composerBox);

  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendText(textarea.value);
      return;
    }
    // Terminal-style history: Up on the first line / Down on the last line.
    const up = e.key === 'ArrowUp', down = e.key === 'ArrowDown';
    if ((!up && !down) || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const v = textarea.value;
    if (up && (historyPos === 0 || v.slice(0, textarea.selectionStart).includes('\n'))) return;
    if (down && (historyPos >= inputHistory.length || v.slice(textarea.selectionEnd).includes('\n'))) return;
    e.preventDefault();
    if (historyPos === inputHistory.length) historyDraft = v;
    historyPos += up ? -1 : 1;
    textarea.value = historyPos === inputHistory.length ? historyDraft : inputHistory[historyPos];
    textarea.dispatchEvent(new Event('input'));
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  });

  const sync = async (forceScroll = false) => {
    await refreshThreads();
    if (activeThread) {
      const fresh = await api(`/chats/${activeThread.id}`).catch(() => null);
      if (fresh && page === chatPage) {
        activeThread = fresh;
        chatPage.activeThread = fresh;
        if (fresh.status === 'running') {
          if (fresh.status_label) liveStatus = fresh.status_label;
          if (fresh.live_text && !liveText) liveText = fresh.live_text;
          if (Array.isArray(fresh.live_steps) && fresh.live_steps.length > liveSteps.length) liveSteps = fresh.live_steps;
        }
      }
    }
    if (page === chatPage) renderAll(forceScroll);
  };

  const cleanup = () => {
    closeStream();
    clearPendingFiles();
  };

  const chatPage = { kind: 'chat', threads, activeThread, sync, cleanup };
  page = chatPage;

  const workspace = h('div', { class: 'chat-workspace' },
    h('aside', { class: 'chat-rail' },
      h('div', { class: 'chat-rail-head' },
        h('div', { class: 'chat-rail-title-row' },
          h('span', { class: 'chat-rail-title' }, 'Trò chuyện'),
          railCount),
        h('button', { type: 'button', class: 'primary chat-new-btn', onclick: startNewChat }, icon('plus'), 'Cuộc trò chuyện mới'),
        railSearchWrap),
      railList),
    h('section', { class: 'chat-stage' },
      barSlot,
      alertSlot,
      msgSlot,
      composerForm));

  shell(workspace, { title: 'Trợ lý AI', navKey: 'chat' });
  renderAll(true);
}

// Keeps statuses and the open order current while something is in progress.
async function poll() {
  const current = page;
  pollTick += 1;
  try {
    let fetchedOrders = null;
    if (current?.kind === 'order') {
      if (ACTIVE.includes(current.order.status) || current.order.render?.job?.active) {
        const order = await api(`/orders/${current.id}`);
        if (page === current) updateOrder(order);
      }
      if (state.activeOrderCount > 0 || pollTick % 2 === 0) {
        fetchedOrders = await api('/orders');
      }
    } else if (current?.kind === 'orders') {
      if (current.orders.some((o) => ACTIVE.includes(o.status)) || pollTick % 2 === 0) {
        fetchedOrders = await api('/orders');
        if (page === current) updateOrderList(fetchedOrders);
      }
    } else if (current?.kind === 'sessions') {
      if (current.items.some((item) => ACTIVE.includes(item.status)) || pollTick % 2 === 0) {
        const items = await api('/sessions');
        if (page === current) updateSessions(items);
      }
      if (state.activeOrderCount > 0 || pollTick % 3 === 0) {
        fetchedOrders = await api('/orders');
      }
    } else if (current?.kind === 'skills') {
      if (current.running()) {
        await current.reload();
      }
      if (state.activeOrderCount > 0 || pollTick % 3 === 0) {
        fetchedOrders = await api('/orders');
      }
    } else if (current?.kind === 'chat') {
      const activeRunning = current.activeThread?.status === 'running';
      const anyRunning = current.threads.some((t) => t.status === 'running');
      if (activeRunning || anyRunning || pollTick % 4 === 0) {
        await current.sync();
      }
      if (state.activeOrderCount > 0 || pollTick % 3 === 0) {
        fetchedOrders = await api('/orders');
      }
    } else if (state.activeOrderCount > 0 || pollTick % 3 === 0) {
      fetchedOrders = await api('/orders');
    }

    if (fetchedOrders && current?.kind !== 'orders') {
      syncGlobalOrders(fetchedOrders);
    }
  } catch (err) {
    if (err.status === 401) return;
    // A deleted order sends the viewer back to the list instead of polling forever.
    if (err.status === 404 && page === current) location.hash = '#/orders';
  }
  pollTimer = setTimeout(poll, POLL_MS);
}

setInterval(() => {
  for (const el of document.querySelectorAll('.elapsed')) {
    el.textContent = ` · ${formatElapsed(Date.now() - sqliteTime(el.dataset.since))}`;
  }
}, 1000);

async function start() {
  state.authed = true;
  let initialOrders = [];
  let runnersInfo = { runners: {}, default: 'claude' };
  let library;
  let settingsInfo;
  [state.styles, state.styleHints, state.styleColors, runnersInfo, { zalo: state.zalo }, library, settingsInfo, initialOrders] = await Promise.all([
    api('/styles'),
    api('/style-hints'),
    api('/style-colors'),
    api('/runners'),
    api('/contact'),
    api('/library').catch(() => ({ configured: false })),
    api('/settings').catch(() => ({ isAdmin: false, local: false })),
    api('/orders').catch(() => []),
  ]);
  state.library = Boolean(library.configured);
  state.isAdmin = Boolean(settingsInfo.isAdmin);
  state.local = Boolean(settingsInfo.local);
  state.runners = runnersInfo.runners ?? {};
  state.defaultRunner = runnersInfo.default ?? 'claude';
  state.capcut = Boolean(runnersInfo.capcut);
  syncGlobalOrders(initialOrders);
  const hash = location.hash || '#/orders';
  if (hash === '#/orders' || !hash.match(/^#\/(theme|sessions|skills|chat(?:\/\d+)?|orders\/\d+)/)) {
    await showOrders(initialOrders);
  } else {
    await show();
  }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, POLL_MS);
}

if (ME.authenticated) await start();
else showLogin();
