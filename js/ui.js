// Общие UI-компоненты: иконки, тосты, нижние листы, диалоги, загрузка

import { loadSettings } from './settings.js';

/* ---------- Иконки (24×24, stroke) ---------- */
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  arrowLeft: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  toc: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  notes: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  settings: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  minus: '<path d="M5 12h14"/>',
  upload: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="m9 15 3-3 3 3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  bookOpen: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  exchange: '<path d="M8 20V4M4.5 7.5 8 4l3.5 3.5"/><path d="M16 4v16M12.5 16.5 16 20l3.5-3.5"/>',
  download: '<path d="M12 4v11"/><path d="m7.5 11 4.5 4 4.5-4"/><path d="M5 20h14"/>',
  quote: '<path d="M10 11H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6a4 4 0 0 1-4 4"/><path d="M20 11h-4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v6a4 4 0 0 1-4 4"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  shelf: '<path d="M4 5h4v14H4zM10 5h4v14h-4z"/><path d="m15.6 6 3.8 1-2.8 12.2-3.8-1z"/><path d="M2.5 20h19"/>',
  cloud: '<path d="M7.2 18.5a4.7 4.7 0 0 1-.6-9.36 5.8 5.8 0 0 1 11.16 1.36 4 4 0 0 1 .24 8H7.2Z"/>',
  cloudUp: '<path d="M7.2 18.5a4.7 4.7 0 0 1-.6-9.36 5.8 5.8 0 0 1 11.16 1.36 4 4 0 0 1 .24 8H7.2Z"/><path d="M12 15.8V9.6"/><path d="m9.3 12.3 2.7-2.7 2.7 2.7"/>',
  device: '<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M11 18h2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.2h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.8L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.8L20 16"/><path d="M20 20v-4h-4"/>',
  arrowUp: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
};

export function icon(name, extra = '') {
  const body = ICONS[name] || '';
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra ? ' ' + extra : ''}>${body}</svg>`;
}

/* ---------- Утилиты ---------- */
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

export function uid() {
  try {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
  } catch { /* ignore */ }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

const MONTHS_SHORT = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];

export function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `сегодня, ${hm}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `вчера, ${hm}`;
  const base = `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  if (d.getFullYear() !== now.getFullYear()) return `${base} ${d.getFullYear()}`;
  return base;
}

/* ---------- Тосты ---------- */
export function toast(message, { iconName = 'check', duration = 2400 } = {}) {
  const host = document.getElementById('toasts');
  if (!host) return;
  while (host.children.length >= 3) host.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.innerHTML = `${icon(iconName)}<span></span>`;
  el.querySelector('span').textContent = message;
  host.appendChild(el);
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add('is-out');
    setTimeout(() => el.remove(), 220);
  };
  setTimeout(remove, duration);
  return remove;
}

/* ---------- Индикатор загрузки ---------- */
let busyEl = null;
let busyCount = 0;
export function showBusy(text = 'Загрузка…') {
  busyCount++;
  if (!busyEl) {
    busyEl = document.createElement('div');
    busyEl.className = 'busy';
    busyEl.setAttribute('role', 'status');
    busyEl.innerHTML = '<div class="busy-card"><span class="spinner"></span><span class="busy-text"></span></div>';
    document.body.appendChild(busyEl);
  }
  busyEl.querySelector('.busy-text').textContent = text;
  return () => {
    busyCount = Math.max(0, busyCount - 1);
    if (busyCount === 0 && busyEl) {
      busyEl.remove();
      busyEl = null;
    }
  };
}

/* ---------- Стек оверлеев и Escape ---------- */
const stack = [];

export function hasOverlay() {
  return stack.length > 0;
}

/** Принудительно закрывает все открытые листы и диалоги (например, при уходе с экрана). */
export function closeAllOverlays(reason = 'close-all') {
  while (stack.length) {
    try { stack[stack.length - 1].close(reason); } catch { stack.pop(); }
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && stack.length) {
    e.preventDefault();
    e.stopPropagation();
    stack[stack.length - 1].close('escape');
  }
}, true);

function pushOverlay(entry) {
  stack.push(entry);
}
function popOverlay(entry) {
  const i = stack.indexOf(entry);
  if (i >= 0) stack.splice(i, 1);
}

/* ---------- Диалог подтверждения ---------- */
export function confirmDialog({
  title, message = '', confirmLabel = 'Удалить', cancelLabel = 'Отмена', danger = true, theme = '',
}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.dataset.theme = theme || loadSettings().theme;
    wrap.innerHTML = `
      <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modalTitle">
        <h2 id="modalTitle"></h2>
        <p></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-act="cancel"></button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok"></button>
        </div>
      </div>`;
    wrap.querySelector('h2').textContent = title;
    const p = wrap.querySelector('p');
    if (message) p.textContent = message; else p.remove();
    wrap.querySelector('[data-act="cancel"]').textContent = cancelLabel;
    wrap.querySelector('[data-act="ok"]').textContent = confirmLabel;
    document.getElementById('overlays').appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('is-open'));

    let done = false;
    const entry = {
      close(reason) {
        if (done) return;
        done = true;
        popOverlay(entry);
        wrap.classList.remove('is-open');
        setTimeout(() => wrap.remove(), 220);
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
        }
        resolve(reason === 'ok');
      },
    };
    pushOverlay(entry);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) { entry.close('backdrop'); return; }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      entry.close(btn.dataset.act === 'ok' ? 'ok' : 'cancel');
    });
    const cancelBtn = wrap.querySelector('[data-act="cancel"]');
    try { cancelBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
  });
}

/* ---------- Нижний лист ---------- */
export function openSheet({
  title = '', count = null, body = null, theme = '', onClose = null, onMount = null, labelledBy = '',
}) {
  const prevFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.dataset.theme = theme || loadSettings().theme;
  wrap.innerHTML = `
    <div class="sheet-backdrop"></div>
    <section class="sheet" role="dialog" aria-modal="true" tabindex="-1"${labelledBy ? ` aria-labelledby="${labelledBy}"` : ''}>
      <div class="sheet-grab"></div>
      <div class="sheet-head">
        <h2 class="sheet-title"${labelledBy ? ` id="${labelledBy}"` : ''}><span class="sheet-title-text"></span></h2>
        <button type="button" class="icon-btn sheet-close" aria-label="Закрыть">${icon('x')}</button>
      </div>
      <div class="sheet-body"></div>
    </section>`;
  const titleEl = wrap.querySelector('.sheet-title-text');
  titleEl.textContent = title;
  const setCount = (n) => {
    let badge = wrap.querySelector('.sheet-count');
    if (n == null) { if (badge) badge.remove(); return; }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'sheet-count';
      titleEl.after(badge);
    }
    badge.textContent = String(n);
  };
  setCount(count);
  const sheet = wrap.querySelector('.sheet');
  const bodyEl = wrap.querySelector('.sheet-body');
  const setBody = (node) => {
    bodyEl.replaceChildren();
    if (node) bodyEl.append(node);
    bodyEl.scrollTop = 0;
  };
  setBody(body);
  document.getElementById('overlays').appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('is-open'));

  let closed = false;
  const handle = {
    wrap, sheet, bodyEl, setBody, setCount,
    isClosed: () => closed,
    close(reason = 'api') {
      if (closed) return;
      closed = true;
      popOverlay(handle);
      wrap.classList.remove('is-open');
      const finish = () => {
        wrap.remove();
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
        }
      };
      setTimeout(finish, 340);
      if (typeof onClose === 'function') {
        try { onClose(reason); } catch (err) { console.error(err); }
      }
    },
  };
  pushOverlay(handle);
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('.sheet-close') || e.target.classList.contains('sheet-backdrop')) handle.close('dismiss');
  });
  try { sheet.focus({ preventScroll: true }); } catch { /* ignore */ }
  if (typeof onMount === 'function') onMount(handle);
  return handle;
}
