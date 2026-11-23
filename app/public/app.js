// Who is signed in decides which API and which screens this page uses; signing in or out reloads the page.
const ME = await fetch('/api/me').then((res) => res.json()).catch(() => ({ authenticated: false }));
const CLIENT = ME.role === 'client';
const API_BASE = CLIENT ? '/api/client' : '/api';
const EDITOR = CLIENT ? 'Editor' : 'Claude';

const root = document.getElementById('root');
const dialog = document.getElementById('dialog');

const ORDER_STATUS = {
  pending: 'Chưa chạy',
  queued: 'Đang xếp hàng',
  running: 'Claude đang edit',
  done: 'Có demo',
  failed: 'Có lỗi',
  cancelled: 'Đã huỷ',
};
const STYLE_HINTS = {
  auto: 'Xem video rồi chọn cách edit phù hợp nhất.',
  'video-use': 'Cắt, chỉnh màu, phụ đề theo đúng yêu cầu. Hợp với nhiều loại video.',
  haisanvanlee: 'Video nói chuyện cho shop: chữ xanh trắng, zoom, nhiều âm thanh vui.',
  dailychitrang: 'Vlog đời sống kiểu điện ảnh: chữ lớn, nhạc sôi động.',
  editpovbyntran: 'Quay POV đi xem cửa hàng: mở bằng đoạn hay nhất, giữ chất hội thoại, phụ đề màu theo người nói.',
  editannspa: 'Video spa, massage, làm đẹp: giá hoặc ưu đãi ở câu đầu, chữ từ khoá thanh lịch thay phụ đề, nhiều cảnh dịch vụ.',
  editnamkhanh: 'Quảng cáo shop điện thoại: mở bằng tên máy, phụ đề, từ khoá kèm sticker, thẻ kính, chốt giá và kêu gọi inbox.',
  editgdttnamkhanh: 'Video Nam Khánh từ voiceover và cảnh quay máy, không có người nói: A-roll là file giọng đọc, B-roll là thư mục cảnh quay.',
  editquahd: 'Video hướng dẫn, mẹo kiểu QuạHD: không phụ đề, từ khoá trước ngực, chữ lớn sau đầu người nói, cảnh nền tối.',
  edityonomi: 'Video giải thích kiểu Yonomi: chữ neon tím trước ngực, bảng số liệu và biểu đồ động.',
  'claude-reel-editor': 'Reel dọc từ video nói chuyện: cắt, phụ đề, đồ hoạ, âm thanh.',
  seecut: 'Video nói chuyện có thẻ động và chữ bật lên.',
  'video-shotcraft': 'Video quảng cáo sản phẩm với chuyển động và âm thanh dựng theo nhịp.',
};
const ACTIVE = ['queued', 'running'];
const FINISHED = ['done', 'failed', 'cancelled'];
const POLL_MS = 3000;
if (CLIENT) ORDER_STATUS.running = 'Đang edit';

const state = { authed: false, styles: {}, zalo: null };
// What is on screen now; a page that was left must not be updated by a late response.
let page = null;
let pollTimer = null;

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
};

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

// Login

function showLogin() {
  state.authed = false;
  page = null;
  clearTimeout(pollTimer);
  if (dialog.open) dialog.close();
  const error = errorBox();
  const username = h('input', { name: 'username', autocomplete: 'username', required: true, autocapitalize: 'none', spellcheck: false });
  const password = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  root.replaceChildren(h('form', {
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
  brandMark(),
  h('h1', {}, 'Web Order Video'),
  error,
  h('label', { class: 'field' }, h('span', {}, 'Tên đăng nhập'), username),
  h('label', { class: 'field' }, h('span', {}, 'Mật khẩu'), password),
  h('button', { class: 'primary wide', type: 'submit' }, 'Đăng nhập')));
  username.focus();
}

// Shell and routing

function shell(content) {
  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/orders' }, brandMark(), 'Web Order Video'),
      CLIENT ? h('div', { class: 'top-nav' }) : h('nav', { class: 'top-nav' },
        h('a', { href: '#/orders', 'aria-current': location.hash === '#/sessions' ? undefined : 'page' }, 'Order'),
        h('a', { href: '#/sessions', 'aria-current': location.hash === '#/sessions' ? 'page' : undefined }, 'Sessions')),
      h('button', {
        class: 'ghost',
        onclick: async () => {
          await api('/logout', { method: 'POST' });
          location.href = '/';
        },
      }, 'Đăng xuất')),
    h('div', { class: 'content' }, content),
  );
}

async function show() {
  if (!state.authed) return;
  if (dialog.open) dialog.close();
  page = null;
  const hash = location.hash || '#/orders';
  const order = hash.match(/^#\/orders\/(\d+)(\/edit)?$/);
  try {
    if (hash === '#/sessions' && !CLIENT) await showSessions();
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

const statusPill = (status) => h('span', { class: `pill status-${status}` }, ORDER_STATUS[status]);

function sheetRow(order) {
  const active = ACTIVE.includes(order.status);
  const running = order.status === 'running' && order.started_at;
  const demoUrl = order.demo && `${API_BASE}/orders/${order.id}/output?path=${encodeURIComponent(order.demo.path)}&inline=1&v=${order.demo.modified}#t=0.5`;
  return h('a', { class: 'sheet-row', href: `#/orders/${order.id}` },
    h('span', { class: `thumb ${active ? 'is-active' : ''}` },
      demoUrl
        ? h('video', { src: demoUrl, preload: 'metadata', muted: true, playsInline: true, tabIndex: -1, 'aria-hidden': 'true' })
        : h('span', { class: 'thumb-empty' }, icon('film')),
      demoUrl && !active ? h('span', { class: 'thumb-play' }, icon('play')) : null),
    h('span', { class: 'sheet-main' },
      h('span', { class: 'sheet-title' }, order.title),
      h('span', { class: 'sheet-meta' }, state.styles[order.style] ?? order.style,
        order.client_name ? ` · Client: ${order.client_name}` : null,
        running ? h('span', { class: 'elapsed', 'data-since': order.started_at }, ` · ${formatElapsed(Date.now() - sqliteTime(order.started_at))}`) : null),
      progressBar(order)),
    h('span', { class: 'sheet-side' },
      statusPill(order.status),
      order.status === 'done' ? h('span', { class: 'sheet-cta' }, 'Xem và feedback') : null));
}

function renderSheet(orders) {
  if (!orders.length) return h('p', { class: 'card empty' }, 'Chưa có order nào. Demo sẽ hiện ở đây sau khi bạn gửi order đầu tiên.');
  return h('div', { class: 'sheet-list' }, orders.map(sheetRow));
}

function rollInput(label, hint, paths) {
  const picked = [];
  const list = h('div', {});
  const renderPicked = () => list.replaceChildren(...picked.map((file, index) => h('div', { class: 'file-row' },
    h('span', { class: 'file-name' }, file.name),
    h('span', { class: 'muted small nowrap' }, formatSize(file.size)),
    h('button', {
      type: 'button',
      class: 'ghost small',
      onclick: () => {
        picked.splice(index, 1);
        renderPicked();
      },
    }, 'Bỏ'))));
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
  }, fileInput, icon('upload'), 'Kéo file vào đây hoặc bấm để chọn');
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
    list,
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

function orderForm(order, onDone) {
  const error = errorBox();
  const progressLabel = h('p', { class: 'muted small', hidden: true });
  const progress = h('progress', { max: 1, value: 0, hidden: true });
  const submit = h('button', { class: 'primary wide', type: 'submit' }, order ? 'Lưu và chạy' : `Gửi cho ${EDITOR} edit`);
  const title = h('input', { name: 'title', value: order?.title ?? '', required: true, maxLength: 300, placeholder: 'Ví dụ: Video giới thiệu quán' });
  const prompt = h('textarea', {
    name: 'brief',
    rows: 4,
    maxLength: BRIEF_MAX,
    placeholder: 'Ví dụ: Video về quán phở, chị áo đỏ là chủ quán. Quay theo thứ tự tên file. Giữ đoạn nói về giá, cắt đoạn đi lấy đồ. Kết bằng lời mời ghé quán.',
  }, order?.brief ?? '');
  const aRoll = rollInput('A-roll', 'cảnh chính, bắt buộc', order?.source_paths ?? []);
  const bRoll = rollInput('B-roll', 'cảnh chèn, có thể bỏ trống', order?.broll_paths ?? []);
  aRoll.section.addEventListener('source', (e) => {
    if (!title.value.trim()) title.value = e.detail.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  });

  const currentStyle = order?.style ?? 'auto';
  const styleHint = h('p', { class: 'muted small style-hint' }, STYLE_HINTS[currentStyle] ?? '');
  const styles = h('div', { class: 'style-tiles', role: 'radiogroup', 'aria-label': 'Style edit' },
    Object.entries(state.styles).map(([value, label]) => h('label', { class: 'style-tile' },
      h('input', {
        type: 'radio',
        name: 'style',
        value,
        class: 'visually-hidden',
        checked: value === currentStyle,
        onchange: () => {
          styleHint.textContent = STYLE_HINTS[value] ?? '';
        },
      }),
      label)));

  const upload = async (saved, roll, input) => {
    if (!input.picked.length) return;
    progress.hidden = false;
    progressLabel.hidden = false;
    await uploadFiles(saved.id, roll, input.picked, (ratio) => {
      progress.value = ratio;
      progressLabel.textContent = `Đang tải ${roll === 'a' ? 'A-roll' : 'B-roll'} lên: ${Math.round(ratio * 100)}%`;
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
      if (!aRoll.paths().length && !aRoll.picked.length && !order?.files.some((file) => file.roll === 'a')) {
        showError(error, new Error('Cần ít nhất một nguồn A-roll.'));
        return;
      }
      submit.disabled = true;
      const body = {
        title: title.value,
        style: styles.querySelector('input:checked').value,
        brief: prompt.value,
        source_paths: aRoll.paths(),
        broll_paths: bRoll.paths(),
      };
      try {
        const saved = await api(order ? `/orders/${order.id}` : '/orders', { method: order ? 'PATCH' : 'POST', body });
        // Kept before anything else can fail, so a retry updates this order instead of creating a duplicate.
        order = saved;
        await upload(saved, 'a', aRoll);
        await upload(saved, 'b', bRoll);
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
  aRoll.section,
  bRoll.section,
  h('div', { class: 'field' }, h('span', {}, 'Style edit'), styles, styleHint),
  h('label', { class: 'field' },
    h('span', {}, `${CLIENT ? 'Yêu cầu' : 'Prompt'} cho ${EDITOR} (nên có)`),
    prompt,
    h('span', { class: 'muted small' }, 'Mô tả nguồn càng rõ càng đỡ phải sửa: video nói về gì, ai đang nói, thứ tự clip, đoạn cần giữ hoặc cắt, muốn kết thúc thế nào.')),
  error,
  progressLabel,
  progress,
  h('div', { class: 'row end' }, submit));
}

async function showOrders() {
  const orders = await api('/orders');
  const list = h('div', {});
  const count = h('span', { class: 'count' });
  page = { kind: 'orders', list, count, orders };
  shell(h('div', { class: 'home' },
    h('div', {},
      h('div', { class: 'home-head' }, h('h1', {}, 'Order mới')),
      orderForm(null, showOrders)),
    h('div', {},
      h('div', { class: 'home-head' }, h('h1', {}, 'Sheet đợi demo'), count),
      list)));
  updateOrderList(orders);
}

function updateOrderList(orders) {
  page.orders = orders;
  page.count.textContent = orders.length ? String(orders.length) : '';
  patch(page.list, JSON.stringify(orders), () => renderSheet(orders));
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
  ]);
}

// Order page

const BANNERS = {
  pending: ['Chưa chạy', `Bấm Chạy để ${EDITOR} bắt đầu edit.`],
  queued: ['Đang xếp hàng', `${EDITOR} sẽ làm ngay khi xong order trước.`],
  running: [CLIENT ? 'Đang edit video của bạn' : 'Claude đang làm', CLIENT ? 'Bạn có thể đóng trang này, demo sẽ hiện ở đây khi xong.' : 'Bạn có thể đóng trang này. Claude vẫn làm tiếp miễn là máy và server còn bật.'],
  done: ['Demo đã sẵn sàng', `Xem demo, chưa ưng thì góp ý để ${EDITOR} sửa.`],
  failed: ['Lần chạy này gặp lỗi', CLIENT ? 'Hãy gửi lại góp ý để thử tiếp, hoặc liên hệ qua Zalo.' : 'Bạn có thể nhắn Claude để thử tiếp, hoặc làm lại từ đầu.'],
  cancelled: ['Order đã huỷ', CLIENT ? 'Hãy gửi góp ý nếu muốn làm tiếp.' : 'Bạn có thể nhắn Claude để làm tiếp, hoặc làm lại từ đầu.'],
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
  const id = order.id;
  const run = (action) => async () => {
    await api(`/orders/${id}${action}`, { method: 'POST' });
    await reloadOrder();
  };
  const [title, text] = BANNERS[order.status];
  const canCancel = ACTIVE.includes(order.status);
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
  installed: (name) => ['Project CapCut đã sẵn sàng', `Mở CapCut, chọn project "${name}" để sửa từng lớp.`],
  conflict: (name) => ['Bản mới của project CapCut chưa được cài', `Project "${name}" đã được mở hoặc sửa trong CapCut, nên bản mới chưa ghi đè để không mất phần bạn đã sửa.`],
  missing: () => ['Chưa có project CapCut', 'Claude chưa xuất được project. Hãy gửi feedback để yêu cầu xuất lại.'],
};

function renderCapcut(order) {
  const note = CAPCUT_NOTES[order.capcut_status];
  if (!note) return null;
  const [title, text] = note(order.capcut_name ?? `Order ${order.id}`);
  const overwrite = async () => {
    if (!await ask('Thay project trong CapCut bằng bản mới? Bản đang có được sao lưu trong thư mục order, nhưng phần sửa tay sẽ không còn trong project.', 'Ghi đè', true)) return;
    await api(`/orders/${order.id}/capcut/overwrite`, { method: 'POST' });
    await reloadOrder();
  };
  return h('div', { class: `banner banner-capcut-${order.capcut_status}` },
    h('div', { class: 'banner-text' }, h('strong', {}, title), h('p', {}, text)),
    order.capcut_status === 'conflict' ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'small danger-outline', onclick: overwrite }, 'Ghi đè bằng bản mới')) : null);
}

function renderDemo(order) {
  const videos = order.outputs.filter((file) => file.isVideo);
  const urlOf = (file) => `${API_BASE}/orders/${order.id}/output?path=${encodeURIComponent(file.path)}`;

  return [
    !videos.length ? h('div', { class: `placeholder ${ACTIVE.includes(order.status) ? 'is-active' : ''}` }, icon('film'), h('span', {},
      order.status === 'done'
        ? (CLIENT ? 'Bản demo chưa có video, hãy liên hệ qua Zalo.' : 'Claude không tạo video demo trong thư mục sản phẩm.')
        : ACTIVE.includes(order.status) || order.status === 'pending' ? `Demo sẽ hiện ở đây khi ${EDITOR} làm xong.` : 'Lần chạy này chưa có demo.')) : null,
    order.outputs.length ? h('div', { class: 'outputs' }, order.outputs.map((file) => h('div', { class: 'file-row' },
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
  const empty = !order.source_paths.length && !order.broll_paths.length && !order.files.length;
  return [
    group('A-roll', order.source_paths, order.files.filter((file) => file.roll === 'a')),
    group('B-roll', order.broll_paths, order.files.filter((file) => file.roll === 'b')),
    empty ? h('p', { class: 'muted' }, 'Chưa có video nguồn. Bấm Sửa để thêm.') : null,
  ];
}

function renderThread(order) {
  const bubble = (role, label, text) => h('div', { class: `message ${role}` },
    h('div', { class: 'muted small' }, label),
    h('p', { class: 'prose' }, richText(text)));
  return [
    order.brief ? bubble('user', 'Yêu cầu ban đầu', order.brief) : null,
    order.result_text ? bubble('claude', 'Claude', order.result_text) : null,
    order.messages.map((m) => bubble(m.role, m.role === 'user' ? 'Bạn' : 'Claude', m.text)),
    !order.brief && !order.result_text && !order.messages.length && !ACTIVE.includes(order.status)
      ? h('p', { class: 'muted' }, 'Chưa có góp ý nào.') : null,
    ACTIVE.includes(order.status) ? h('div', { class: 'message claude typing' },
      h('div', { class: 'muted small' }, EDITOR),
      h('p', {}, order.status === 'queued' ? 'Đang chờ đến lượt…' : CLIENT ? 'Đang sửa, bản mới sẽ hiện khi xong…' : 'Đang làm, trả lời sẽ hiện ở đây…')) : null,
  ];
}

function renderComposer(order) {
  if (!FINISHED.includes(order.status) || !order.started_at) return null;
  const error = errorBox();
  const send = h('button', { class: 'primary send', type: 'submit', 'aria-label': 'Gửi feedback', title: 'Gửi feedback' }, icon('send'));
  const input = h('textarea', {
    rows: 2,
    'aria-label': 'Góp ý',
    required: true,
    placeholder: 'Ví dụ: đoạn đầu cắt nhanh hơn, phụ đề to hơn…',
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
  h('div', { class: 'composer-row' }, input, send),
  h('p', { class: 'muted small' }, `${EDITOR} chạy ngay khi bạn gửi và sửa trực tiếp trên bản hiện tại, bản trước sẽ bị ghi đè. Muốn giữ thì tải về trước.`));
  return form;
}

function renderDenials(order) {
  if (!order.denials.length) return null;
  return h('details', { class: 'card fold warn' },
    h('summary', {}, `Claude bị chặn ${order.denials.length} lệnh`),
    h('p', { class: 'muted small' }, 'Các lệnh này không nằm trong danh sách được phép nên không chạy. Claude có thể đã tự làm cách khác.'),
    h('pre', {}, order.denials.map((d) => `${d.tool}: ${d.input}`).join('\n')));
}

function renderOrderActions(order) {
  if (CLIENT) return [];
  const id = order.id;
  return [
    FINISHED.includes(order.status) ? act('Làm lại từ đầu', async () => {
      const warning = order.messages.length ? ' Cuộc trò chuyện sửa sẽ bị xoá.' : '';
      if (!await ask(`Quay về bước chờ duyệt để chạy lại theo yêu cầu ban đầu?${warning}`, 'Làm lại')) return;
      await api(`/orders/${id}/reopen`, { method: 'POST' });
      await reloadOrder();
    }) : null,
    order.status !== 'running' ? act('Xoá order', async () => {
      if (!await ask(`Xoá order "${order.title}"? File upload và sản phẩm trong app sẽ bị xoá; file gốc theo đường dẫn trên máy vẫn giữ nguyên.`, 'Xoá order', true)) return;
      await api(`/orders/${id}`, { method: 'DELETE' });
      location.hash = '#/orders';
    }, 'danger') : null,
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

  const video = h('video', { controls: true, playsInline: true, preload: 'metadata' });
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
    if (changed) {
      closeDraft();
      duration = 0;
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

  video.addEventListener('loadedmetadata', () => {
    duration = video.duration;
    track.setAttribute('aria-valuemax', String(Math.round(duration)));
    renderRuler();
    paintMarks();
    showTime();
    buildStrip();
  });
  video.addEventListener('play', () => {
    playIcon.replaceChildren(icon('pause'));
    followPlayback();
  });
  video.addEventListener('pause', () => {
    playIcon.replaceChildren(icon('play'));
    showTime();
  });
  video.addEventListener('seeked', showTime);
  video.addEventListener('timeupdate', showTime);

  const stage = h('div', { class: 'tl-stage', hidden: true }, video);
  const panel = h('section', { class: 'card tl-panel', hidden: true },
    h('div', { class: 'tl-controls' },
      h('button', { type: 'button', class: 'small tl-icon', 'aria-label': 'Phát hoặc dừng', onclick: togglePlay }, playIcon),
      h('button', { type: 'button', class: 'small', title: 'Phím ,', onclick: () => { video.pause(); seek(video.currentTime - FRAME_SECONDS); } }, '−1 khung'),
      h('button', { type: 'button', class: 'small', title: 'Phím .', onclick: () => { video.pause(); seek(video.currentTime + FRAME_SECONDS); } }, '+1 khung'),
      clock,
      fileLabel,
      h('button', { type: 'button', class: 'primary small tl-add', onclick: () => openDraft(video.currentTime) }, icon('flag'), 'Đánh dấu (M)')),
    track,
    h('p', { class: 'muted small tl-tips' }, 'Kéo trên dải để chọn một đoạn · Bấm một mark rồi kéo hai đầu để đổi thời gian · Phím , và . đi từng khung hình'),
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
    head: slot('order-title'),
    banner: slot(''),
    capcut: slot(''),
    demo: slot('demo'),
    sources: slot(''),
    thread: slot('thread'),
    composer: slot(''),
    denials: slot('stack'),
    actions: slot('row end'),
    timeline: createTimeline(order.id),
  };
  page = current;
  shell([
    h('a', { class: 'back', href: '#/orders' }, icon('back'), 'Sheet đợi demo'),
    current.head,
    current.banner,
    current.capcut,
    current.error,
    h('div', { class: 'order-grid' },
      h('div', { class: 'order-left' },
        h('section', { class: 'card demo-card' }, current.timeline.stage, current.demo),
        current.timeline.panel,
        h('details', { class: 'card fold', open: order.status === 'pending' },
          h('summary', {}, 'Video nguồn'),
          current.sources)),
      h('section', { class: 'card chat' },
        h('h2', {}, `Feedback cho ${EDITOR}`),
        current.thread,
        current.composer)),
    current.denials,
    current.actions,
  ]);
  updateOrder(order);
}

function updateOrder(order) {
  page.order = order;
  page.timeline.update(order);
  patch(page.head, `${order.title}|${order.status}`, () => [h('h1', {}, order.title), statusPill(order.status)]);
  patch(page.banner, `${order.status}|${order.error}|${order.started_at}|${order.progress}|${order.progress_label}`, () => renderBanner(order));
  if (!CLIENT) patch(page.capcut, `${order.capcut_status}|${order.capcut_name}`, () => renderCapcut(order));
  // The player lives in the timeline, so rebuilding this list never interrupts it.
  patch(page.demo, JSON.stringify([order.outputs.map((file) => [file.path, file.size, file.isVideo]), order.status]), () => renderDemo(order));
  patch(page.sources, `${order.status}|${JSON.stringify([order.source_paths, order.files])}`, () => renderSources(order));

  const threadKey = JSON.stringify([order.status, order.brief, order.result_text, order.messages]);
  if (page.thread.dataset.key !== threadKey) {
    patch(page.thread, threadKey, () => renderThread(order));
    page.thread.scrollTop = page.thread.scrollHeight;
  }

  patch(page.composer, `${FINISHED.includes(order.status) && Boolean(order.started_at)}|${order.messages.length}`, () => renderComposer(order));
  patch(page.denials, JSON.stringify(order.denials), () => renderDenials(order));
  patch(page.actions, `${order.status}|${order.messages.length}`, () => renderOrderActions(order));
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
  return h('details', { class: 'session-fold', 'data-fold': `resume-${item.id}` },
    h('summary', {}, 'Mở session này trong Claude Code'),
    h('p', { class: 'muted small' }, 'Dán lệnh vào PowerShell để tự nói chuyện tiếp với Claude. Đừng gửi feedback trên web trong lúc đang mở.'),
    h('div', { class: 'resume-row' }, input, copy));
}

function sessionCard(item, error) {
  const stop = async () => {
    const question = item.status === 'running'
      ? `Dừng Claude ở "${item.title}"? Phần đang làm dở sẽ dừng lại, session vẫn được giữ để tiếp tục.`
      : `Bỏ "${item.title}" khỏi hàng chờ?`;
    if (!await ask(question, item.status === 'running' ? 'Dừng Claude' : 'Bỏ khỏi hàng chờ', true)) return;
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
      statusPill(item.status),
      item.status === 'running' ? h('button', { type: 'button', class: 'small danger-outline', onclick: stop }, 'Dừng') : null,
      item.status === 'queued' ? h('button', { type: 'button', class: 'small', onclick: stop }, 'Bỏ khỏi hàng chờ') : null),
    progressBar(item),
    CAPCUT_NOTES[item.capcut_status] ? h('p', { class: 'muted small' }, CAPCUT_NOTES[item.capcut_status](item.capcut_name)[0]) : null,
    item.status === 'running' ? h('div', { class: 'session-live' },
      h('span', { class: 'muted small' }, 'Đang chạy',
        item.started_at ? h('span', { class: 'elapsed', 'data-since': item.started_at }, ` · ${formatElapsed(Date.now() - sqliteTime(item.started_at))}`) : null),
      item.progress_label ? h('p', { class: 'small' }, `Bước hiện tại: ${item.progress_label}`) : null,
      item.activity ? h('code', {}, item.activity) : null) : null,
    item.status === 'queued' ? h('p', { class: 'muted small session-live' }, `Đang chờ, vị trí ${item.queue_position} trong hàng`) : null,
    renderRunHistory(item),
    renderResume(item));
}

function renderSessions(items, error) {
  if (!items.length) return h('p', { class: 'card empty' }, 'Chưa có session nào. Session xuất hiện khi Claude bắt đầu làm một order.');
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
  shell([
    h('div', { class: 'home-head session-page-head' }, h('h1', {}, 'Sessions'), summary),
    h('p', { class: 'muted small' }, 'Mỗi order có một session Claude riêng. Claude chạy từng order một, order khác đợi trong hàng chờ.'),
    error,
    list,
  ]);
  updateSessions(items);
}

// Keeps statuses and the open order current while something is in progress.
async function poll() {
  const current = page;
  try {
    if (current?.kind === 'order' && ACTIVE.includes(current.order.status)) {
      const order = await api(`/orders/${current.id}`);
      if (page === current) updateOrder(order);
    } else if (current?.kind === 'orders' && current.orders.some((o) => ACTIVE.includes(o.status))) {
      const orders = await api('/orders');
      if (page === current) updateOrderList(orders);
    } else if (current?.kind === 'sessions' && current.items.some((item) => ACTIVE.includes(item.status))) {
      const items = await api('/sessions');
      if (page === current) updateSessions(items);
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
  [state.styles, { zalo: state.zalo }] = await Promise.all([api('/styles'), api('/contact')]);
  await show();
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, POLL_MS);
}

if (ME.authenticated) await start();
else showLogin();
