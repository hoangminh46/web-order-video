// The web editor page (/editor.html#<order id>), bundled by the app server as /editor.js and /editor.css.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './editor/api.ts';
import { Editor } from './editor/Editor.tsx';
import { withIds } from './editor/ops.ts';
import { init } from './editor/store.ts';
import './editor/editor.css';

async function start() {
  const root = document.getElementById('root')!;
  const id = Number(location.hash.replace(/^#/, ''));
  if (!id) {
    root.textContent = 'Thiếu mã order.';
    return;
  }
  try {
    const d = await api(`/orders/${id}/editor`);
    init({
      orderId: d.id,
      title: d.title,
      plan: withIds(d.plan),
      base: d.hash,
      media: d.media,
      info: d.info,
      tpl: d.tpl,
      fonts: d.fonts,
      locked: d.locked,
      selected: null,
      multi: [],
      time: 0,
      playing: false,
      pps: 60,
      snap: true,
      dirty: false,
      saving: false,
      message: d.missing.length ? { kind: 'error', text: `Không thấy ${d.missing.length} file trên máy chủ; các clip đó tạm ẩn trong bản xem trước.` } : null,
      past: [],
      future: [],
    });
    document.title = `Chỉnh sửa: ${d.title}`;
    createRoot(root).render(<Editor />);
  } catch (err) {
    root.textContent = err instanceof Error ? err.message : String(err);
  }
}

start();
