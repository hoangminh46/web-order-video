// Who is signed in decides which API and which screens this page uses; signing in or out reloads the page.
const ME = await fetch('/api/me').then((res) => res.json()).catch(() => ({ authenticated: false }));
const CLIENT = ME.role === 'client';
const API_BASE = CLIENT ? '/api/client' : '/api';
const EDITOR = CLIENT ? 'Editor' : 'Agent';
const RUNNER_NAMES = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };
const runnerName = () => (CLIENT ? 'Editor' : 'Agent');
const statusLabel = (order) => (order.status === 'running' && !CLIENT ? 'Agent đang edit' : ORDER_STATUS[order.status]);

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
if (CLIENT) ORDER_STATUS.running = 'Đang edit';

const state = {
  authed: false,
  styles: {},
  styleHints: {},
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
  back: 'M19 12H5m6-6-6 6 6 6',
  send: 'M12 19V5m-6 6 6-6 6 6',
  pause: 'M9 5v14M15 5v14',
  flag: 'M6 21V4m0 1h11l-2.5 4 2.5 4H6',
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
    ? (CLIENT ? 'Hãy mở order để xem chi tiết hoặc gửi góp ý.' : (order.error || 'Hãy kiểm tra lỗi trong chi tiết order.'))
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
  const res = await fetch(`${path === '/login' ? '/api' : API_BASE}${path}`, {
    method,
    headers: {
      'x-app-request': '1',
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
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
const inlineText = (value) => value.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part) => {
  if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return h('strong', {}, part.slice(2, -2));
  if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return h('code', {}, part.slice(1, -1));
  return part;
});

const richText = (value) => value.split('\n').map((line, index) => {
  const heading = line.match(/^#{1,6}\s+(.*)$/);
  return [index ? '\n' : null, heading ? h('strong', { class: 'md-heading' }, inlineText(heading[1])) : inlineText(line)];
});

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
  const username = h('input', { name: 'username', autocomplete: 'username', required: true, autocapitalize: 'none', spellcheck: false });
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
  const badges = [shellRefs.navEditBadge, shellRefs.subOrdersBadge, shellRefs.subSessionsBadge].filter(Boolean);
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
        h('a', { class: 'sidefoot-status is-active', href: CLIENT ? '#/orders' : '#/sessions' },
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

function shell(content, { title = 'Web Order Video', navKey = 'edit', subKey = 'orders', back = null, subnavExtra = null } = {}) {
  const inEdit = navKey === 'edit';
  const navEditBadge = h('span', { class: 'nav-badge', hidden: true });
  const subOrdersBadge = !CLIENT && inEdit ? h('span', { class: 'subnav-badge', hidden: true }) : null;
  const subSessionsBadge = !CLIENT && inEdit ? h('span', { class: 'subnav-badge', hidden: true }) : null;
  const sidefoot = h('div', { class: 'sidefoot' });
  if (state.editMenuOpen === undefined) state.editMenuOpen = true;

  const userName = ME.name || 'Admin';
  state.baseTitle = title === 'Web Order Video' ? title : `${title} — Web Order Video`;
  updateDocumentTitle();

  shellRefs = { navEditBadge, subOrdersBadge, subSessionsBadge, sidefoot };

  let editNav;
  if (CLIENT) {
    editNav = h('a', { href: '#/orders', class: inEdit ? 'on' : '' }, icon('edit'), h('span', { class: 'nav-label' }, 'Order video'), navEditBadge);
  } else {
    const toggleBtn = h('button', {
      type: 'button',
      class: `nav-parent ${inEdit ? 'on' : ''}`,
      'aria-expanded': state.editMenuOpen ? 'true' : 'false',
      onclick: () => {
        state.editMenuOpen = !state.editMenuOpen;
        editNav.classList.toggle('is-collapsed', !state.editMenuOpen);
        toggleBtn.setAttribute('aria-expanded', state.editMenuOpen ? 'true' : 'false');
      },
    }, icon('edit'), h('span', { class: 'nav-label' }, 'Edit video'), navEditBadge, h('span', { class: 'nav-chevron' }, icon('chevronDown')));

    editNav = h('div', { class: `nav-group ${state.editMenuOpen ? '' : 'is-collapsed'}` },
      toggleBtn,
      h('div', { class: 'nav-sub-wrap' },
        h('div', { class: 'nav-sub' },
          h('a', { href: '#/orders', class: inEdit && subKey === 'orders' ? 'on' : '' }, icon('order'), h('span', { class: 'nav-label' }, 'Order video'), subOrdersBadge),
          h('a', { href: '#/sessions', class: inEdit && subKey === 'sessions' ? 'on' : '' }, icon('task'), h('span', { class: 'nav-label' }, 'Sessions'), subSessionsBadge),
          h('a', { href: '#/skills', class: inEdit && subKey === 'skills' ? 'on' : '' }, icon('troly'), h('span', { class: 'nav-label' }, 'Skills')))));
  }

  root.replaceChildren(h('div', { class: 'app' },
    h('nav', { class: 'sidebar' },
      sidebarWaveSvg(),
      h('a', { class: 'logo', href: '#/orders' }, brandMark(), h('span', {}, 'Web Order Video')),
      h('div', { class: 'nav' },
        editNav,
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
  if (dialog.open) dialog.close();
  page = null;
  const hash = location.hash || '#/orders';
  const order = hash.match(/^#\/orders\/(\d+)(\/edit)?$/);
  try {
    if (hash === '#/theme') showTheme();
    else if (hash === '#/sessions' && !CLIENT) await showSessions();
    else if (hash === '#/skills' && !CLIENT) await showSkills();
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
    ? `Xoá order "${targets[0].title}"? File upload và sản phẩm trong app sẽ bị xoá; file gốc theo đường dẫn trên máy vẫn giữ nguyên.`
    : `Xoá ${targets.length} order đã chọn? File upload và sản phẩm trong app sẽ bị xoá; file gốc theo đường dẫn trên máy vẫn giữ nguyên.`;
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
  const selectMode = !CLIENT && Boolean(page?.selectMode);
  const canDelete = !CLIENT && order.status !== 'running';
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
      h('span', { class: 'sheet-title' }, order.title),
      h('span', { class: 'sheet-meta' }, state.styles[order.style] ?? order.style,
        !CLIENT && order.runner ? ` · ${runnerName(order.runner)}` : null,
        order.client_name ? ` · Client: ${order.client_name}` : null,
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

function renderSheet(orders, totalCount = orders.length, onResetFilter) {
  if (!totalCount) return h('p', { class: 'card empty' }, 'Chưa có order nào. Demo sẽ hiện ở đây sau khi bạn gửi order đầu tiên.');
  if (!orders.length) {
    return h('div', { class: 'card empty' },
      h('p', {}, 'Không có order nào khớp bộ lọc hiện tại.'),
      onResetFilter ? h('button', { type: 'button', class: 'small', onclick: onResetFilter }, 'Xem tất cả') : null);
  }
  return h('div', { class: 'sheet-list' }, orders.map(sheetRow));
}

function rollInput(label, hint, paths) {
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
    summary.replaceChildren(
      h('span', { class: 'muted small' }, `${picked.length} file • ${formatSize(totalSize)}`),
      picked.length > 1 ? h('button', {
        type: 'button',
        class: 'ghost small roll-clear-all',
        onclick: () => {
          picked.length = 0;
          renderPicked();
        },
      }, 'Bỏ tất cả') : null);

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
  const addFiles = (files) => {
    picked.push(...files);
    renderPicked();
    if (files.length) section.dispatchEvent(new CustomEvent('source', { detail: files[0].name }));
  };

  const fileInput = h('input', {
    type: 'file',
    multiple: true,
    class: 'visually-hidden',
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
  const pathBox = h('textarea', {
    rows: 2,
    value: paths.join('\n'),
    'aria-label': `Đường dẫn ${label}`,
    placeholder: 'D:\\Video\\clip.mp4, mỗi dòng một đường dẫn',
    onchange: () => {
      const first = pathBox.value.split('\n').map((p) => p.trim()).find(Boolean);
      if (first) section.dispatchEvent(new CustomEvent('source', { detail: first.replace(/^"|"$/g, '') }));
    },
  });
  const section = h('section', { class: 'roll' },
    h('h3', {},
      h('span', { class: `roll-chip roll-chip-${label[0].toLowerCase()}` }, label[0]),
      label,
      h('span', { class: 'muted' }, hint)),
    drop,
    wrap,
    CLIENT ? null : h('details', { class: 'path-fold', open: paths.length > 0 },
      h('summary', {}, 'Hoặc dán đường dẫn trên máy'),
      pathBox));

  return {
    section,
    picked,
    renderPicked,
    paths: () => pathBox.value.split('\n').map((p) => p.trim()).filter(Boolean),
  };
}

const BRIEF_MAX = 5000;
const ROLL_NAMES = { a: 'A-roll', b: 'B-roll', v: 'giọng đọc' };

function orderForm(order, onDone) {
  const error = errorBox();
  const progressLabel = h('p', { class: 'muted small', hidden: true });
  const progress = h('progress', { max: 1, value: 0, hidden: true });
  const currentRunner = order?.runner ?? state.defaultRunner ?? 'claude';
  const promptTitle = h('span', {}, `${CLIENT ? 'Yêu cầu' : 'Prompt'} cho ${runnerName()} (nên có)`);
  const submit = h('button', { class: 'primary btn-big', type: 'submit' }, order ? 'Lưu và chạy' : `Gửi cho ${runnerName()} edit`);
  const tileLabel = (text) => {
    const m = String(text).match(/^(.+?)\s*\((.+)\)$/);
    return m
      ? h('span', { class: 'tile-body' }, h('span', { class: 'tile-name' }, m[1]), h('span', { class: 'tile-sub' }, m[2]))
      : h('span', { class: 'tile-body' }, h('span', { class: 'tile-name' }, text));
  };
  const runnerEntries = Object.entries(Object.keys(state.runners).length ? state.runners : RUNNER_NAMES);
  const runners = CLIENT ? null : h('div', { class: 'runner-tiles', role: 'radiogroup', 'aria-label': 'Chọn Agent' },
    runnerEntries.map(([value, label]) => h('label', { class: 'style-tile' },
      h('input', {
        type: 'radio',
        name: 'runner',
        value,
        class: 'visually-hidden',
        checked: value === currentRunner,
      }),
      tileLabel(label))));
  const title = h('input', { name: 'title', value: order?.title ?? '', required: true, maxLength: 300, placeholder: 'Ví dụ: Video giới thiệu quán' });
  const prompt = h('textarea', {
    name: 'brief',
    rows: 3,
    maxLength: BRIEF_MAX,
    placeholder: 'Ví dụ: Video về quán phở, chị áo đỏ là chủ quán. Quay theo thứ tự tên file. Giữ đoạn nói về giá, cắt đoạn đi lấy đồ. Kết bằng lời mời ghé quán.',
  }, order?.brief ?? '');
  const glossary = CLIENT ? null : h('textarea', {
    name: 'glossary',
    rows: 2,
    maxLength: 2000,
    placeholder: 'Ví dụ: BANLETAIKHO, bồn cầu VF-1862, Eco-X, 3.990.000đ, 123 Nguyễn Trãi',
  }, order?.glossary ?? '');
  const review = CLIENT ? null : h('input', { type: 'checkbox', name: 'storyboard_review', checked: Boolean(order?.storyboard_review) });
  const aRoll = rollInput('A-roll', 'cảnh người nói', order?.source_paths ?? []);
  const bRoll = rollInput('B-roll', 'cảnh chèn', order?.broll_paths ?? []);
  const voice = rollInput('Giọng đọc', 'file ghi âm, tuỳ chọn', order?.voice_paths ?? []);
  aRoll.section.addEventListener('source', (e) => {
    if (!title.value.trim()) title.value = e.detail.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  });

  const styleKeys = Object.keys(state.styles);
  const currentStyle = styleKeys.includes(order?.style) ? order.style : (styleKeys.includes('auto') ? 'auto' : styleKeys[0] ?? 'auto');
  const styleHint = h('p', { class: 'muted small style-hint' }, state.styleHints[currentStyle] ?? '');
  const styles = h('div', { class: 'style-tiles', role: 'radiogroup', 'aria-label': 'Style edit' },
    Object.entries(state.styles).map(([value, label]) => h('label', { class: 'style-tile' },
      h('input', {
        type: 'radio',
        name: 'style',
        value,
        class: 'visually-hidden',
        checked: value === currentStyle,
        onchange: () => {
          styleHint.textContent = state.styleHints[value] ?? '';
        },
      }),
      tileLabel(label))));

  const upload = async (saved, roll, input) => {
    if (!input.picked.length) return;
    progress.hidden = false;
    progressLabel.hidden = false;
    await uploadFiles(saved.id, roll, input.picked, (ratio) => {
      progress.value = ratio;
      progressLabel.textContent = `Đang tải ${ROLL_NAMES[roll]} lên: ${Math.round(ratio * 100)}%`;
    });
    // Already on the server, so a retry after a later failure must not send them twice.
    input.picked.length = 0;
    input.renderPicked();
  };

  return h('form', {
    class: 'card order-form',
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      const has = (input, roll) => input.paths().length > 0 || input.picked.length > 0 || !!order?.files.some((file) => file.roll === roll);
      // Same rule as the server: a speaker on camera, or cover shots with a recorded voice.
      if (!has(aRoll, 'a') && !(has(bRoll, 'b') && has(voice, 'v'))) {
        showError(error, new Error('Cần A-roll, hoặc B-roll kèm file giọng đọc.'));
        return;
      }
      submit.disabled = true;
      const body = {
        title: title.value,
        style: styles.querySelector('input:checked').value,
        ...(runners ? { runner: runners.querySelector('input:checked').value } : {}),
        brief: prompt.value,
        source_paths: aRoll.paths(),
        broll_paths: bRoll.paths(),
        voice_paths: voice.paths(),
        ...(glossary ? { glossary: glossary.value, storyboard_review: review.checked } : {}),
      };
      try {
        const saved = await api(order ? `/orders/${order.id}` : '/orders', { method: order ? 'PATCH' : 'POST', body });
        // Kept before anything else can fail, so a retry updates this order instead of creating a duplicate.
        order = saved;
        await upload(saved, 'a', aRoll);
        await upload(saved, 'b', bRoll);
        await upload(saved, 'v', voice);
        await api(`/orders/${saved.id}/approve`, { method: 'POST' });
        await onDone(saved);
      } catch (err) {
        if (order) submit.textContent = 'Thử lại';
        showError(error, err);
        submit.disabled = false;
        progress.hidden = true;
        progressLabel.hidden = true;
      }
    },
  },
  h('label', { class: 'field' }, h('span', {}, 'Tên video'), title),
  h('div', { class: 'rolls-grid' }, aRoll.section, bRoll.section, voice.section),
  runners ? h('div', { class: 'field' }, h('span', {}, 'Chọn Agent'), runners) : null,
  h('div', { class: 'field' }, h('span', {}, 'Style edit'), styles, styleHint),
  h('label', { class: 'field' },
    promptTitle,
    prompt,
    h('span', { class: 'muted small' }, 'Gợi ý: nêu nội dung chính, thứ tự clip và đoạn cần giữ/cắt.')),
  glossary ? h('label', { class: 'field' },
    h('span', {}, 'Tên riêng, mã sản phẩm, giá (tuỳ chọn)'),
    glossary,
    h('span', { class: 'muted small' }, 'Giúp nhận diện lời nói đúng chính tả và giữ chữ trên video không sai tên, sai giá.')) : null,
  review ? h('label', { class: 'check-field' }, review,
    h('span', {}, 'Duyệt kịch bản trước khi dựng', h('span', { class: 'muted small' }, ` (${runnerName()} dừng lại sau khi lên kịch bản, bạn duyệt xong mới dựng)`))) : null,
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
      clearSearch.hidden = !state.orderSearch;
      updateOrderList(page.orders);
    },
  });
  const toolbar = h('div', { class: 'sheet-toolbar' },
    filters,
    h('div', { class: 'sheet-search-wrap' }, icon('search'), searchInput, clearSearch));
  const selectBtn = CLIENT ? null : h('button', {
    type: 'button',
    class: 'ghost small sheet-select-btn',
    onclick: () => {
      page.selectMode = !page.selectMode;
      if (!page.selectMode) page.selectedIds.clear();
      updateOrderList(page.orders);
    },
  }, 'Chọn nhiều');
  const bulkBar = CLIENT ? null : h('div', { class: 'sheet-bulk', hidden: true });

  page = { kind: 'orders', list, count, filters, toolbar, selectBtn, bulkBar, selectMode: false, selectedIds: new Set(), orders };
  shell(h('div', { class: 'home' },
    h('div', { class: 'home-col-form' },
      h('div', { class: 'home-head' }, h('h1', {}, 'Order mới')),
      orderForm(null, () => showOrders())),
    h('div', { class: 'home-col-sheet' },
      h('div', { class: 'home-head' }, h('h1', {}, 'Danh sách order'), count, selectBtn),
      toolbar,
      bulkBar,
      list)), { title: 'Order video', navKey: 'edit', subKey: 'orders' });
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
    const input = page.toolbar.querySelector('.sheet-search');
    const clear = page.toolbar.querySelector('.sheet-search-clear');
    if (input) input.value = '';
    if (clear) clear.hidden = true;
    updateOrderList(page.orders);
  };
  const selectedKey = page.selectMode ? [...page.selectedIds].sort((a, b) => a - b) : [];
  patch(page.list, JSON.stringify([filtered, state.orderFilter, state.orderSearch, Boolean(page.selectMode), selectedKey]), () => renderSheet(filtered, orders.length, resetFilter));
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
  ], { title: `Sửa: ${order.title}`, navKey: 'edit', subKey: 'orders' });
}

// Order page

const bannerOf = (order) => {
  const ai = runnerName(order.runner);
  return ({
    pending: ['Chưa chạy', `Bấm Chạy để ${ai} bắt đầu edit.`],
    queued: ['Đang xếp hàng', `${ai} sẽ làm ngay khi xong order trước.`],
    running: [CLIENT ? 'Đang edit video của bạn' : `${ai} đang làm`, CLIENT ? 'Bạn có thể đóng trang này, demo sẽ hiện ở đây khi xong.' : `Bạn có thể đóng trang này. ${ai} vẫn làm tiếp miễn là máy và server còn bật.`],
    failed: ['Lần chạy này gặp lỗi', CLIENT ? 'Hãy gửi lại góp ý để thử tiếp, hoặc liên hệ qua Zalo.' : `Bạn có thể nhắn ${ai} để thử tiếp, hoặc làm lại từ đầu.`],
    cancelled: ['Order đã huỷ', CLIENT ? 'Hãy gửi góp ý nếu muốn làm tiếp.' : `Bạn có thể nhắn ${ai} để làm tiếp, hoặc làm lại từ đầu.`],
    storyboard: ['Kịch bản dựng đang chờ bạn duyệt', `Xem kịch bản bên dưới: duyệt để ${ai} dựng video, hoặc góp ý để ${ai} sửa kịch bản.`],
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
      h('p', {}, order.status === 'running' && order.progress_label ? `Bước hiện tại: ${order.progress_label}` : text),
      order.error ? h('p', { class: 'error prose' }, order.error) : null,
      progressBar(order)),
    order.status === 'pending' ? h('div', { class: 'row' },
      h('a', { class: 'button', href: `#/orders/${id}/edit` }, 'Sửa'),
      act('Chạy', run('/approve'), 'primary')) : null,
    order.started_at ? zaloContact() : null,
    canCancel ? act('Huỷ', async () => {
      if (await ask('Huỷ lần chạy này? Phần đang làm dở sẽ dừng lại.', 'Huỷ lần chạy', true)) await run('/cancel')();
    }) : null,
    order.status === 'running' ? h('div', { class: 'indeterminate', 'aria-hidden': 'true' }) : null);
}

const CAPCUT_NOTES = {
  waiting: (name) => ['Project CapCut đã xong, đang đợi bạn đóng CapCut', `Đóng hẳn CapCut, trong vòng 30 giây project "${name}" sẽ tự được cài vào.`],
  conflict: (name) => ['Bản mới của project CapCut chưa được cài', `Project "${name}" đã được mở hoặc sửa trong CapCut, nên bản mới chưa ghi đè để không mất phần bạn đã sửa.`],
  missing: (name, ai = 'Agent') => ['Chưa có project CapCut', `${ai} chưa xuất được project. Hãy gửi feedback để yêu cầu xuất lại.`],
};

async function learnCapcutEdit(order) {
  page.error.hidden = true;
  try {
    const res = await api(`/orders/${order.id}/learn-capcut`, { method: 'POST', body: { skillId: order.style } });
    const d = res.diff ?? {};
    const parts = [
      d.addedFonts?.length ? `font mới: ${d.addedFonts.join(', ')}` : null,
      d.addedAnimations?.length ? `animation mới: ${d.addedAnimations.join(', ')}` : null,
      d.addedTransitions?.length ? `transition mới: ${d.addedTransitions.join(', ')}` : null,
      d.durationBeforeS !== d.durationAfterS ? `thời lượng ${d.durationBeforeS}s → ${d.durationAfterS}s` : null,
    ].filter(Boolean);
    await ask(
      parts.length
        ? `Đã cập nhật skill "${order.style}" từ bản sửa CapCut (${parts.join('; ')}).`
        : `Đã đối chiếu bản CapCut cho skill "${order.style}" (không phát hiện thay đổi mới về font/animation/transition).`,
      'Đóng',
    );
  } catch (err) {
    showError(page.error, err);
  }
}

function renderCapcut(order) {
  const note = CAPCUT_NOTES[order.capcut_status];
  if (!note) return null;
  const [title, text] = note(order.capcut_name ?? `Order ${order.id}`, runnerName(order.runner));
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
        ? (CLIENT ? 'Bản demo chưa có video, hãy liên hệ qua Zalo.' : `${ai} không tạo video demo trong thư mục sản phẩm.`)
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

function renderSources(order) {
  const group = (label, paths, files) => (paths.length || files.length ? [
    h('h3', {}, label),
    paths.map((p) => h('div', { class: 'file-row' }, h('span', { class: 'file-name' }, p))),
    files.map((file) => h('div', { class: 'file-row' },
      h('span', { class: 'file-name' }, file.original_name),
      h('span', { class: 'muted small nowrap' }, formatSize(file.size)),
      order.status === 'pending' ? act('Bỏ', async () => {
        await api(`/orders/${order.id}/files/${file.id}`, { method: 'DELETE' });
        await reloadOrder();
      }, 'ghost small') : null)),
  ] : null);
  const empty = !order.source_paths.length && !order.broll_paths.length && !order.voice_paths.length && !order.files.length;
  return [
    group('A-roll', order.source_paths, order.files.filter((file) => file.roll === 'a')),
    group('B-roll', order.broll_paths, order.files.filter((file) => file.roll === 'b')),
    group('Giọng đọc', order.voice_paths, order.files.filter((file) => file.roll === 'v')),
    empty ? h('p', { class: 'muted' }, 'Chưa có video nguồn. Bấm Sửa để thêm.') : null,
  ];
}

const BEAT_ROLES = { hook: 'Hook', problem: 'Vấn đề', solution: 'Giải pháp', proof: 'Bằng chứng', detail: 'Chi tiết', offer: 'Ưu đãi', cta: 'Kêu gọi', other: 'Khác' };

function renderStoryboard(order) {
  const board = order.storyboard;
  if (CLIENT || !board) return null;
  const waiting = order.status === 'storyboard';
  const ai = runnerName(order.runner);
  const check = board.check ?? {};
  const beats = board.beats.map((beat, i) => h('li', { class: 'beat' },
    beat.thumb ? h('img', { src: `${API_BASE}/orders/${order.id}/storyboard/${i + 1}`, alt: `Nhịp ${i + 1}`, loading: 'lazy' }) : h('div', { class: 'beat-thumb-empty' }),
    h('div', { class: 'beat-body' },
      h('div', { class: 'beat-head' },
        h('strong', {}, `${i + 1}. ${BEAT_ROLES[beat.role] ?? beat.role ?? ''}`),
        h('span', { class: 'muted small' }, ` ${Number(beat.s).toFixed(1)}s–${Number(beat.e).toFixed(1)}s`)),
      beat.line ? h('p', { class: 'beat-line' }, `“${beat.line}”`) : null,
      beat.intent ? h('p', { class: 'muted small' }, beat.intent) : null,
      beat.on_screen?.length ? h('p', { class: 'small' }, 'Chữ: ', beat.on_screen.join(' · ')) : null,
      (beat.shots ?? []).length
        ? h('ul', { class: 'beat-shots small' }, beat.shots.map((shot) => h('li', {}, `B-roll #${shot.clip} (${shot.s}–${shot.e}s): ${shot.why ?? ''}`)))
        : h('p', { class: 'small muted' }, 'Hình: người nói'))));

  const note = h('textarea', { rows: 2, 'aria-label': 'Góp ý kịch bản', placeholder: 'Góp ý để sửa kịch bản, hoặc ghi chú thêm khi duyệt…' });
  const error = errorBox();
  const send = (approve) => async () => {
    error.hidden = true;
    if (!approve && !note.value.trim()) {
      showError(error, new Error('Hãy viết góp ý trước khi gửi.'));
      return;
    }
    try {
      await api(`/orders/${order.id}/storyboard`, { method: 'POST', body: { approve, text: note.value } });
      await reloadOrder();
    } catch (err) {
      showError(error, err);
    }
  };

  return h('details', { class: 'card fold storyboard', open: waiting },
    h('summary', {}, `Kịch bản dựng (${board.beats.length} nhịp)`),
    board.message ? h('p', {}, h('strong', {}, 'Thông điệp: '), board.message) : null,
    board.audience ? h('p', { class: 'muted small' }, 'Người xem: ', board.audience) : null,
    (check.errors ?? []).length ? h('p', { class: 'error small' }, `Kiểm tra còn lỗi: ${check.errors.join(' · ')}`) : null,
    (check.warnings ?? []).length ? h('p', { class: 'muted small' }, `Lưu ý: ${check.warnings.join(' · ')}`) : null,
    h('ol', { class: 'beats' }, beats),
    waiting ? h('div', { class: 'stack' },
      note,
      error,
      h('div', { class: 'row end' },
        h('button', { type: 'button', onclick: send(false) }, 'Gửi góp ý'),
        h('button', { type: 'button', class: 'primary', onclick: send(true) }, `Duyệt và để ${ai} dựng`))) : null);
}

function renderThread(order) {
  const ai = runnerName(order.runner);
  const bubble = (role, label, text) => h('div', { class: `message ${role}` },
    h('div', { class: 'muted small' }, label),
    h('p', { class: 'prose' }, richText(text)));
  return [
    order.brief ? bubble('user', 'Yêu cầu ban đầu', order.brief) : null,
    order.result_text ? bubble('claude', ai, order.result_text) : null,
    order.messages.map((m) => bubble(m.role, m.role === 'user' ? 'Bạn' : ai, m.text)),
    !order.brief && !order.result_text && !order.messages.length && !ACTIVE.includes(order.status)
      ? h('p', { class: 'muted' }, 'Chưa có góp ý nào.') : null,
    ACTIVE.includes(order.status) ? h('div', { class: 'message claude typing' },
      h('div', { class: 'muted small' }, ai),
      h('p', {}, order.status === 'queued' ? 'Đang chờ đến lượt…' : CLIENT ? 'Đang sửa, bản mới sẽ hiện khi xong…' : 'Đang làm, trả lời sẽ hiện ở đây…')) : null,
  ];
}

function renderComposer(order) {
  if (!FINISHED.includes(order.status) || !order.started_at) return null;
  const error = errorBox();
  const send = h('button', { class: 'primary send', type: 'submit', 'aria-label': 'Gửi góp ý', title: 'Gửi góp ý (Enter)' }, icon('send'));
  const input = h('textarea', {
    rows: 1,
    'aria-label': 'Góp ý',
    required: true,
    placeholder: 'Ví dụ: đoạn đầu cắt nhanh hơn, phụ đề to hơn…',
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
      send.disabled = true;
      error.hidden = true;
      try {
        await api(`/orders/${order.id}/messages`, { method: 'POST', body: { text: input.value } });
        await reloadOrder();
      } catch (err) {
        showError(error, err);
        send.disabled = false;
      }
    },
  },
  error,
  h('div', { class: 'composer-row' }, input, send));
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

function renderOrderActions(order) {
  if (CLIENT) return [];
  const id = order.id;
  const canLearn = order.style && order.style !== 'auto' && ['installed', 'conflict'].includes(order.capcut_status);
  return [
    canLearn ? h('button', { type: 'button', class: 'small', onclick: () => learnCapcutEdit(order) }, 'Học từ bản sửa CapCut') : null,
    FINISHED.includes(order.status) || order.status === 'storyboard' ? act('Làm lại từ đầu', async () => {
      const warning = order.messages.length ? ' Cuộc trò chuyện sửa sẽ bị xoá.' : '';
      if (!await ask(`Quay về bước chờ duyệt để chạy lại theo yêu cầu ban đầu?${warning}`, 'Làm lại')) return;
      await api(`/orders/${id}/reopen`, { method: 'POST' });
      await reloadOrder();
    }, 'small') : null,
    order.status !== 'running' ? act('Xoá order', async () => {
      if (!await ask(`Xoá order "${order.title}"? File upload và sản phẩm trong app sẽ bị xoá; file gốc theo đường dẫn trên máy vẫn giữ nguyên.`, 'Xoá order', true)) return;
      await api(`/orders/${id}`, { method: 'DELETE' });
      location.hash = '#/orders';
    }, 'danger-outline small') : null,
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
      h('div', { class: 'tl-footer' },
        h('p', { class: 'muted small' }, canSend ? `Gửi xong, ${EDITOR} sửa trực tiếp và bản trước sẽ bị ghi đè.` : `${EDITOR} đang làm, hãy gửi khi lần chạy này xong.`),
        act(`Gửi ${marks.length} mark cho ${EDITOR}`, async () => {
          video.pause();
          selectedId = null;
          await api(`/orders/${orderId}/marks/send`, { method: 'POST', body: { path: file.path } });
          await reloadOrder();
        }, `primary ${canSend ? '' : 'is-disabled'}`)),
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
  const panel = h('section', { class: 'card tl-panel', hidden: true },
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
    storyboard: slot(''),
    demo: slot('demo'),
    thread: slot('thread'),
    chatStatus: slot('chat-status'),
    composer: slot(''),
    denials: slot('stack'),
    actions: slot('row end order-toolbar'),
    timeline: createTimeline(order.id),
  };
  page = current;
  shell([
    current.banner,
    current.capcut,
    current.error,
    current.storyboard,
    h('div', { class: 'order-grid' },
      h('div', { class: 'order-left' },
        h('div', { class: 'demo-wrap' }, current.timeline.stage, current.demo)),
      h('div', { class: 'order-right' },
        h('section', { class: 'card chat' },
          h('div', { class: 'chat-head' },
            h('h2', {}, `Trao đổi với ${runnerName(order.runner)}`),
            current.chatStatus),
          current.thread,
          current.composer),
        current.timeline.panel)),
    current.denials,
  ], {
    title: order.title,
    navKey: 'edit',
    subKey: 'orders',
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
  if (!CLIENT) patch(page.capcut, `${order.capcut_status}|${order.capcut_name}`, () => renderCapcut(order));
  patch(page.storyboard, JSON.stringify([order.status, order.storyboard]), () => renderStoryboard(order));
  // The player lives in the timeline, so rebuilding this list never interrupts it.
  patch(page.demo, JSON.stringify([order.outputs.map((file) => [file.path, file.size, file.isVideo]), order.status]), () => renderDemo(order));

  const threadKey = JSON.stringify([order.status, order.brief, order.result_text, order.messages]);
  if (page.thread.dataset.key !== threadKey) {
    patch(page.thread, threadKey, () => renderThread(order));
    page.thread.scrollTop = page.thread.scrollHeight;
  }

  patch(page.composer, `${FINISHED.includes(order.status) && Boolean(order.started_at)}|${order.messages.length}`, () => renderComposer(order));
  patch(page.denials, JSON.stringify(order.denials), () => renderDenials(order));
  patch(page.actions, `${order.status}|${order.messages.length}|${order.capcut_status ?? ''}|${order.style ?? ''}`, () => renderOrderActions(order));
}

// Skills

async function refreshStyleCache() {
  [state.styles, state.styleHints] = await Promise.all([api('/styles'), api('/style-hints')]);
}

function renderSkillEditor(detail, onSaved, onCancel) {
  const errBox = errorBox();
  const enabled = h('input', { type: 'checkbox', checked: detail.enabled });
  const adminLabel = h('input', { value: detail.adminLabel ?? '', required: true, maxLength: 120 });
  const clientLabel = h('input', { value: detail.clientLabel ?? '', placeholder: 'Để trống nếu ẩn khỏi khách', maxLength: 120 });
  const hint = h('input', { value: detail.hint ?? '', maxLength: 500 });
  const promptNote = h('textarea', { rows: 2, maxLength: 2000 }, detail.promptNote ?? '');
  const capcutMode = h('select', {},
    h('option', { value: 'native', selected: detail.capcutMode === 'native' }, 'CapCut Native (tự ghi draft_content.json / tpl.json)'),
    h('option', { value: 'plan', selected: detail.capcutMode === 'plan' }, 'Plan JSON (dùng capcut.mjs build)'));
  const allowWebImages = h('input', { type: 'checkbox', checked: detail.allowWebImages });
  const styleMd = h('textarea', { rows: 10, class: 'code-editor' }, detail.styleMd ?? '');
  const skillMd = h('textarea', { rows: 12, class: 'code-editor' }, detail.skillMd ?? '');
  const saveBtn = h('button', { type: 'submit', class: 'primary small' }, 'Lưu thay đổi');

  return h('form', {
    class: 'skill-editor',
    onsubmit: async (e) => {
      e.preventDefault();
      errBox.hidden = true;
      saveBtn.disabled = true;
      try {
        await api(`/skills/${encodeURIComponent(detail.id)}`, {
          method: 'PATCH',
          body: {
            enabled: enabled.checked,
            adminLabel: adminLabel.value,
            clientLabel: clientLabel.value.trim() ? clientLabel.value.trim() : null,
            hint: hint.value,
            promptNote: promptNote.value,
            capcutMode: capcutMode.value,
            allowWebImages: allowWebImages.checked,
            styleMd: styleMd.value,
            skillMd: skillMd.value,
          },
        });
        await onSaved();
      } catch (err) {
        showError(errBox, err);
        saveBtn.disabled = false;
      }
    },
  },
  errBox,
  h('div', { class: 'skill-editor-grid' },
    h('label', { class: 'field' }, h('span', {}, 'Tên hiển thị (Admin)'), adminLabel),
    h('label', { class: 'field' }, h('span', {}, 'Tên hiển thị cho Khách'), clientLabel),
    h('label', { class: 'field' }, h('span', {}, 'Mô tả ngắn (Hint)'), hint),
    h('label', { class: 'field' }, h('span', {}, 'Chế độ xuất CapCut'), capcutMode)),
  h('div', { class: 'row skill-checks' },
    h('label', { class: 'check-row' }, enabled, h('span', {}, 'Hiển thị trên form order')),
    h('label', { class: 'check-row' }, allowWebImages, h('span', {}, 'Cho phép tìm ảnh/sticker từ internet (chỉ Admin)'))),
  h('label', { class: 'field' }, h('span', {}, 'Ghi chú prompt bổ sung'), promptNote),
  detail.assetFiles?.length
    ? h('p', { class: 'muted small' }, `Tài nguyên đã có (${detail.assetFiles.length}): ${detail.assetFiles.slice(0, 12).join(', ')}${detail.assetFiles.length > 12 ? '…' : ''}`)
    : null,
  h('label', { class: 'field' }, h('span', {}, 'references/style.md'), styleMd),
  h('label', { class: 'field' }, h('span', {}, 'SKILL.md'), skillMd),
  h('div', { class: 'row end' },
    h('button', { type: 'button', class: 'small', onclick: onCancel }, 'Đóng'),
    saveBtn));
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

  const pathInput = h('input', { placeholder: 'D:\\Video\\thanh-pham-mau.mp4' });
  const section = h('section', { class: 'roll' },
    h('h3', {},
      'Video thành phẩm mẫu',
      h('span', { class: 'muted' }, 'tuỳ chọn — giúp AI nhìn bố cục chữ & màu')),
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

function renderLearnCard(projectsData, onLearned) {
  const errBox = errorBox();
  const okBox = h('p', { class: 'ok-msg', hidden: true });
  const uploadProgress = h('progress', { max: 1, value: 0, hidden: true });
  const projects = projectsData.projects ?? [];
  const projectSelect = h('select', {},
    h('option', { value: '' }, projects.length ? '-- Chọn project CapCut trên máy --' : '-- Không tìm thấy project trong thư mục CapCut --'),
    projects.map((p) => h('option', { value: p.path, disabled: p.encrypted },
      `${p.name} (${p.durationSeconds}s${p.width ? `, ${p.width}x${p.height}` : ''})${p.encrypted ? ' [Đã mã hoá]' : ''}`)));
  const projectDir = h('input', {
    required: true,
    placeholder: 'Dán đường dẫn thư mục project CapCut (có draft_content.json)',
  });
  const skillId = h('input', { placeholder: 'Ví dụ: editshopabc (để trống sẽ tự tạo từ tên)' });
  const label = h('input', { placeholder: 'Ví dụ: Shop ABC (review nhanh)' });
  const hint = h('input', { placeholder: 'Mô tả ngắn hiện dưới nút chọn style' });
  const sampleVideo = sampleVideoInput();
  const fixedRules = h('textarea', { rows: 2, placeholder: 'Ví dụ: Giữ nguyên font SVN-Product Sans, logo góc trên, màu nhấn vàng.' });
  const notes = h('textarea', { rows: 2, placeholder: 'Ví dụ: Mở đầu bằng câu hỏi sốc, B-roll phủ kín đoạn giữa, nhịp cắt nhanh.' });
  const mode = h('select', {},
    h('option', { value: 'ai' }, 'Trích xuất + nhờ Agent viết chuẩn SKILL.md & style.md'),
    h('option', { value: 'extract' }, 'Trích xuất nhanh thông số & template CapCut (không gọi Agent)'));

  projectSelect.addEventListener('change', () => {
    if (!projectSelect.value) return;
    projectDir.value = projectSelect.value;
    const picked = projects.find((p) => p.path === projectSelect.value);
    if (picked && !label.value.trim()) label.value = picked.name;
  });

  const submitBtn = h('button', { type: 'submit', class: 'primary' }, 'Học từ dự án CapCut');

  return h('section', { class: 'card learn-card', hidden: true },
    h('h2', {}, 'Học Skill mới từ dự án CapCut có sẵn'),
    h('p', { class: 'muted small' }, projectsData.draftsDir
      ? `Thư mục CapCut đang đọc: ${projectsData.draftsDir}`
      : 'Chưa tự động phát hiện thư mục CapCut Drafts trên máy, anh có thể dán trực tiếp đường dẫn thư mục project bên dưới.'),
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        errBox.hidden = true;
        okBox.hidden = true;
        submitBtn.disabled = true;
        const pickedFile = sampleVideo.file();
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
            ? `Đã trích xuất skill "${res.skill.id}" và đang cho ${runnerName(res.job.runner)} hoàn thiện SKILL.md & style.md ở nền.`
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
    h('div', { class: 'row end' }, submitBtn)));
}

async function showSkills() {
  const [data, projectsData] = await Promise.all([api('/skills'), api('/capcut/projects')]);
  const listSlot = h('div', {});
  const jobsSlot = h('div', {});
  const count = h('span', { class: 'count' });
  const errBox = errorBox();
  const stateLocal = { expandedId: null, detail: null, data };
  page = { kind: 'skills', listSlot, jobsSlot, count, errBox, stateLocal };

  const reload = async (openId = stateLocal.expandedId) => {
    const [nextData] = await Promise.all([api('/skills'), refreshStyleCache()]);
    if (page?.kind !== 'skills') return;
    stateLocal.data = nextData;
    stateLocal.expandedId = openId;
    stateLocal.detail = openId ? await api(`/skills/${encodeURIComponent(openId)}`).catch(() => null) : null;
    renderSkillsView();
  };

  const renderJobs = (jobs) => {
    if (!jobs.length) return null;
    return h('div', { class: 'card skill-jobs' },
      h('h3', { style: 'margin-top:0' }, 'Tiến trình Agent viết skill'),
      jobs.slice(0, 5).map((job) => h('div', { class: 'file-row' },
        h('span', { class: 'file-name' }, `${job.skillId} (${runnerName(job.runner)})`, job.error ? ` — ${job.error}` : ''),
        statusPill(job.status, RUN_STATUS[job.status] ?? job.status))));
  };

  const renderSkillsView = () => {
    const skills = stateLocal.data.skills ?? [];
    const jobs = stateLocal.data.jobs ?? [];
    count.textContent = `${skills.length} skill (${skills.filter((s) => s.enabled).length} đang bật)`;
    patch(jobsSlot, JSON.stringify(jobs), () => renderJobs(jobs));

    if (!skills.length) {
      listSlot.replaceChildren(h('p', { class: 'card empty' }, 'Chưa có skill nào trong thư mục skills/.'));
      return;
    }

    listSlot.replaceChildren(...skills.map((skill) => {
      const isOpen = stateLocal.expandedId === skill.id && stateLocal.detail?.id === skill.id;
      const toggle = async () => {
        errBox.hidden = true;
        try {
          await api(`/skills/${encodeURIComponent(skill.id)}`, { method: 'PATCH', body: { enabled: !skill.enabled } });
          await reload(stateLocal.expandedId);
        } catch (err) {
          showError(errBox, err);
        }
      };
      const editToggle = async () => {
        if (isOpen) {
          stateLocal.expandedId = null;
          stateLocal.detail = null;
          renderSkillsView();
          return;
        }
        errBox.hidden = true;
        try {
          stateLocal.expandedId = skill.id;
          stateLocal.detail = await api(`/skills/${encodeURIComponent(skill.id)}`);
          renderSkillsView();
        } catch (err) {
          showError(errBox, err);
        }
      };
      const remove = async () => {
        if (!await ask(`Xoá skill "${skill.adminLabel}" (${skill.id})? Toàn bộ thư mục skill sẽ bị xoá.`, 'Xoá skill', true)) return;
        errBox.hidden = true;
        try {
          await api(`/skills/${encodeURIComponent(skill.id)}`, { method: 'DELETE' });
          await reload(stateLocal.expandedId === skill.id ? null : stateLocal.expandedId);
        } catch (err) {
          showError(errBox, err);
        }
      };

      return h('article', { class: 'card skill-card' },
        h('div', { class: 'session-head' },
          h('div', { class: 'session-title' },
            h('strong', {}, skill.adminLabel),
            h('div', { class: 'muted small skill-meta' },
              `ID: ${skill.id}`,
              ` · ${skill.capcutMode === 'native' ? 'CapCut Native' : 'Plan JSON'}`,
              skill.allowWebImages ? ' · Tìm ảnh web' : '',
              skill.clientLabel ? ` · Khách thấy: "${skill.clientLabel}"` : ' · Ẩn với khách',
              skill.learnedFrom ? ` · Học từ: ${skill.learnedFrom}` : ''),
            skill.hint ? h('p', { class: 'muted small', style: 'margin:4px 0 0' }, skill.hint) : null),
          statusPill(skill.enabled ? 'done' : 'cancelled', skill.enabled ? 'Đang bật' : 'Đang tắt'),
          h('button', { type: 'button', class: 'small', onclick: toggle }, skill.enabled ? 'Tắt' : 'Bật'),
          h('button', { type: 'button', class: 'small', onclick: editToggle }, isOpen ? 'Đóng' : 'Sửa'),
          h('button', { type: 'button', class: 'small danger', onclick: remove }, 'Xoá')),
        isOpen ? renderSkillEditor(stateLocal.detail, () => reload(skill.id), () => {
          stateLocal.expandedId = null;
          stateLocal.detail = null;
          renderSkillsView();
        }) : null);
    }));
  };

  page.reload = reload;
  const learnCard = renderLearnCard(projectsData, (newId) => reload(newId));
  const learnBtn = h('button', {
    type: 'button',
    class: 'primary small',
    onclick: () => {
      learnCard.hidden = !learnCard.hidden;
      learnBtn.textContent = learnCard.hidden ? '+ Học Skill mới' : 'Đóng form';
    },
  }, '+ Học Skill mới');

  shell(h('div', { class: 'skills-wrap' },
    h('div', { class: 'session-page-bar' },
      h('p', { class: 'muted small' }, 'Tất cả style edit được quản lý tập trung tại một thư mục duy nhất trong hệ thống, dùng chung cho các Agent.'),
      h('div', { class: 'row' }, count, learnBtn)),
    errBox,
    learnCard,
    jobsSlot,
    listSlot), { title: 'Skills', navKey: 'edit', subKey: 'skills' });
  renderSkillsView();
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

const runDuration = (run) => (run.finished_at ? formatElapsed(sqliteTime(run.finished_at) - sqliteTime(run.started_at)) : '');

function usageText(runs) {
  const tokens = sumRuns(runs, 'tokens');
  const cost = sumRuns(runs, 'cost_usd');
  return [tokens ? formatTokens(tokens) : null, cost ? `≈ $${cost.toFixed(2)}` : null].filter(Boolean).join(' · ');
}

function renderRunHistory(item) {
  if (!item.runs.length) return null;
  return h('details', { class: 'session-fold', 'data-fold': `runs-${item.id}` },
    h('summary', {}, `Lịch sử ${item.runs.length} lượt`),
    h('ul', { class: 'run-list' }, item.runs.map((run) => h('li', {},
      h('div', { class: 'run-head' },
        h('strong', {}, RUN_KIND[run.kind] ?? run.kind),
        h('span', { class: `run-status run-${run.status}` }, RUN_STATUS[run.status] ?? run.status),
        h('span', { class: 'muted small' }, [runDuration(run), usageText([run]), run.model].filter(Boolean).join(' · '))),
      run.request ? h('p', { class: 'muted small prose' }, run.request) : null))));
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
  return h('details', { class: 'session-fold', 'data-fold': `resume-${item.id}` },
    h('summary', {}, 'Mở session này trong CLI'),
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
  const usage = usageText(item.runs);
  const meta = [
    item.runner ? ai : null,
    item.client_name ? `Client: ${item.client_name}` : null,
    item.session_id ? `Session ${item.session_id.slice(0, 8)}` : 'Chưa có session',
    item.runs.length ? `${item.runs.length} lượt` : null,
    usage || null,
  ].filter(Boolean).join(' · ');

  return h('article', { class: 'card session-card' },
    h('div', { class: 'session-head' },
      h('div', { class: 'session-title' },
        h('a', { href: `#/orders/${item.id}` }, item.title),
        h('span', { class: 'muted small', title: item.session_id ?? '' }, meta)),
      statusPill(item.status, statusLabel(item)),
      item.status === 'running' ? h('button', { type: 'button', class: 'small danger-outline', onclick: stop }, 'Dừng') : null,
      item.status === 'queued' ? h('button', { type: 'button', class: 'small', onclick: stop }, 'Bỏ khỏi hàng chờ') : null,
      h('a', { class: 'button small session-open', href: `#/orders/${item.id}` }, 'Xem order ', h('span', { 'aria-hidden': 'true' }, '→'))),
    item.status !== 'done' ? progressBar(item) : null,
    CAPCUT_NOTES[item.capcut_status] ? h('p', { class: 'muted small' }, CAPCUT_NOTES[item.capcut_status](item.capcut_name)[0]) : null,
    item.status === 'running' ? h('div', { class: 'session-live' },
      h('span', { class: 'muted small' }, 'Đang chạy',
        item.started_at ? h('span', { class: 'elapsed', 'data-since': item.started_at }, ` · ${formatElapsed(Date.now() - sqliteTime(item.started_at))}`) : null),
      item.progress_label ? h('p', { class: 'small' }, `Bước hiện tại: ${item.progress_label}`) : null,
      item.activity ? h('code', {}, item.activity) : null) : null,
    item.status === 'queued' ? h('p', { class: 'muted small session-live' }, `Đang chờ, vị trí ${item.queue_position} trong hàng`) : null,
    (item.runs.length || item.resume_command) ? h('div', { class: 'session-folds' }, renderRunHistory(item), renderResume(item)) : null);
}

function renderSessions(items, error) {
  if (!items.length) return h('p', { class: 'card empty' }, 'Chưa có session nào. Session xuất hiện khi Agent bắt đầu làm một order.');
  const groups = [
    ['Đang chạy', items.filter((item) => item.status === 'running')],
    ['Hàng chờ', items.filter((item) => item.status === 'queued').sort((a, b) => a.queue_position - b.queue_position)],
    ['Đã chạy', items.filter((item) => !ACTIVE.includes(item.status))],
  ];
  return groups.map(([title, list]) => (list.length ? h('section', { class: 'session-group' },
    h('h2', {}, `${title} (${list.length})`),
    list.map((item) => sessionCard(item, error))) : null));
}

function updateSessions(items) {
  page.items = items;
  const open = new Set([...page.list.querySelectorAll('details[open]')].map((el) => el.dataset.fold));
  patch(page.list, JSON.stringify(items), () => renderSessions(items, page.error));
  for (const el of page.list.querySelectorAll('details')) el.open = open.has(el.dataset.fold);
  const running = items.filter((item) => item.status === 'running').length;
  const queued = items.filter((item) => item.status === 'queued').length;
  const runs = items.flatMap((item) => item.runs);
  page.summary.textContent = [`${running} đang chạy`, `${queued} trong hàng chờ`, usageText(runs) ? `Tổng ${usageText(runs)}` : null].filter(Boolean).join(' · ');
}

async function reloadSessions() {
  const current = page;
  const items = await api('/sessions');
  if (page === current) updateSessions(items);
}

async function showSessions() {
  const items = await api('/sessions');
  const list = h('div', {});
  const summary = h('span', { class: 'count' });
  const error = errorBox();
  page = { kind: 'sessions', list, summary, error, items };
  shell(h('div', { class: 'sessions-wrap' },
    h('div', { class: 'session-page-bar' },
      h('p', { class: 'muted small' }, 'Mỗi order có một session riêng. Hệ thống chạy từng order một, order khác đợi trong hàng chờ.'),
      summary),
    error,
    list), { title: 'Sessions', navKey: 'edit', subKey: 'sessions' });
  updateSessions(items);
}

function showTheme() {
  const container = h('div', { class: 'card theme-card' });
  const renderGrid = () => {
    const active = currentTheme();
    container.replaceChildren(
      h('div', { class: 'theme-title' }, 'Lựa chọn màu sắc bạn muốn hiển thị trên phần mềm'),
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
      })),
      h('div', { class: 'muted theme-note' },
        'Bấm một ô màu là áp ngay cho toàn bộ web. Mở thử: ',
        h('a', { href: '#/orders' }, 'Order video'),
        !CLIENT ? [' · ', h('a', { href: '#/sessions' }, 'Sessions'), ' · ', h('a', { href: '#/skills' }, 'Skills')] : null));
  };
  page = { kind: 'theme' };
  shell(container, { title: 'Giao diện', navKey: 'theme' });
  renderGrid();
}

// Keeps statuses and the open order current while something is in progress.
async function poll() {
  const current = page;
  pollTick += 1;
  try {
    let fetchedOrders = null;
    if (current?.kind === 'order') {
      if (ACTIVE.includes(current.order.status)) {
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
      if ((current.stateLocal.data.jobs ?? []).some((j) => j.status === 'running')) {
        await current.reload();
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
  if (CLIENT) {
    [state.styles, state.styleHints, { zalo: state.zalo }, initialOrders] = await Promise.all([
      api('/styles'),
      api('/style-hints'),
      api('/contact'),
      api('/orders').catch(() => []),
    ]);
  } else {
    let runnersInfo = { runners: {}, default: 'claude' };
    [state.styles, state.styleHints, runnersInfo, { zalo: state.zalo }, initialOrders] = await Promise.all([
      api('/styles'),
      api('/style-hints'),
      api('/runners'),
      api('/contact'),
      api('/orders').catch(() => []),
    ]);
    state.runners = runnersInfo.runners ?? {};
    state.defaultRunner = runnersInfo.default ?? 'claude';
  }
  syncGlobalOrders(initialOrders);
  const hash = location.hash || '#/orders';
  if (hash === '#/orders' || !hash.match(/^#\/(theme|sessions|skills|orders\/\d+)/)) {
    await showOrders(initialOrders);
  } else {
    await show();
  }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, POLL_MS);
}

if (ME.authenticated) await start();
else showLogin();
