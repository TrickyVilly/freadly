// Экран библиотеки: полка книг, импорт, поиск, удаление

import { listBooks, listStates, deleteBook } from './db.js';
import { importFiles, importSample } from './importer.js';
import { icon, esc, toast, showBusy, confirmDialog, plural } from './ui.js';

const PALETTES = 6;

function paletteFor(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h % PALETTES;
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1).replace('.', ',')} МБ`;
}

function pluralBooks(n) {
  return `${n} ${plural(n, 'книга', 'книги', 'книг')}`;
}

function authorLine(book) {
  return book.authors && book.authors.length ? book.authors.join(', ') : 'Автор не указан';
}

const EMPTY_ART = `
<svg class="empty-art" viewBox="0 0 190 170" fill="none" aria-hidden="true">
  <circle cx="95" cy="85" r="66" fill="var(--accent-soft)"/>
  <circle cx="95" cy="85" r="52" fill="none" stroke="var(--accent)" stroke-opacity=".28" stroke-width="2" stroke-dasharray="2 8" stroke-linecap="round"/>
  <g transform="translate(41 53)">
    <path d="M54 17C42 9 26 7 8 9v66c18-2 34 0 46 8V17Z" fill="var(--surface)" stroke="var(--fg)" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="M54 17c12-8 28-10 46-8v66c-18-2-34 0-46 8V17Z" fill="var(--surface)" stroke="var(--fg)" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="M54 17v66" stroke="var(--fg)" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M18 27c10-.5 19 0 27 3M18 39c10-.5 19 0 27 3M18 51c9-.4 17 0 24 2.5" stroke="var(--muted)" stroke-width="2.3" stroke-linecap="round"/>
    <path d="M63 29c7-2.6 15-3 23-2.6M64 41c8-2.8 17-3.2 25-2.6M65 53c6-2.2 12-2.6 17-2.4" stroke="var(--muted)" stroke-width="2.3" stroke-linecap="round"/>
    <path d="M79 10l13 5.5v25.5l-6.5-5.5-6.5 5.5V10Z" fill="var(--accent)"/>
  </g>
  <path d="M148 32l2.6 6.6 6.6 2.6-6.6 2.6-2.6 6.6-2.6-6.6-6.6-2.6 6.6-2.6z" fill="var(--accent)" opacity=".85"/>
  <circle cx="35" cy="121" r="3.2" fill="var(--accent)" opacity=".55"/>
  <circle cx="151" cy="130" r="5" stroke="var(--accent)" stroke-opacity=".45" stroke-width="2.2"/>
</svg>`;

function coverPlaceholder(book) {
  const gen = paletteFor(`${book.title}|${(book.authors || []).join(' ')}`);
  return `<span class="cover-gen gen-${gen}"><span class="gen-in"><span class="gen-title">${esc(book.title)}</span><span class="gen-author">${esc(authorLine(book))}</span></span></span>`;
}

export async function mountLibrary(app, settings) {
  const root = document.createElement('div');
  root.className = 'app';
  root.innerHTML = `
    <main class="lib">
      <header class="lib-head">
        <div class="lib-title">
          <p class="eyebrow">Страница · читалка FB2</p>
          <h1>Библиотека</h1>
          <p class="lib-sub" id="libSub">Личная полка, которая всегда с вами</p>
        </div>
        <button type="button" class="btn btn-primary lib-add" id="libAdd" aria-label="Добавить книги">${icon('plus')}<span>Добавить</span></button>
      </header>
      <div class="lib-tools" id="libTools" hidden>
        <label class="search">
          ${icon('search')}
          <input id="libSearch" type="search" placeholder="Поиск по названию или автору" autocomplete="off" enterkeyhint="search" aria-label="Поиск по библиотеке">
        </label>
      </div>
      <div id="shelfArea"></div>
    </main>
    <input type="file" id="fileInput" hidden multiple accept=".fb2,.zip,.xml,text/xml,application/xml,application/x-fictionbook+xml,application/zip,application/octet-stream">`;
  app.replaceChildren(root);

  const $ = (sel) => root.querySelector(sel);
  const toolsEl = $('#libTools');
  const subEl = $('#libSub');
  const areaEl = $('#shelfArea');
  const searchEl = $('#libSearch');
  const fileInput = $('#fileInput');

  let books = [];
  let states = new Map();
  const coverUrls = new Map();
  let filter = '';
  let importing = false;
  let destroyed = false;
  let veilEl = null;
  let dragDepth = 0;

  /* ---------- Отрисовка ---------- */

  function cardHtml(book) {
    const st = states.get(book.id);
    const pct = st ? Math.round(Math.max(0, Math.min(1, st.percent || 0)) * 100) : 0;
    const hasCover = coverUrls.has(book.id);
    const cover = hasCover
      ? `<img class="cover-img" src="${coverUrls.get(book.id)}" alt="" loading="lazy" decoding="async">`
      : coverPlaceholder(book);
    const progress = pct > 0
      ? `<span class="cover-pct">${pct}%</span><span class="cover-progress"><i style="width:${pct}%"></i></span>`
      : '';
    const author = authorLine(book);
    const searchIndex = `${book.title} ${author}`.toLowerCase();
    return `
      <article class="book-card" data-id="${book.id}" data-search="${esc(searchIndex)}">
        <button type="button" class="book-open" aria-label="Открыть книгу «${esc(book.title)}» — ${esc(author)}">
          <span class="cover">${cover}${progress}</span>
          <span class="book-meta">
            <span class="book-title">${esc(book.title)}</span>
            <span class="book-author">${esc(author)}</span>
          </span>
        </button>
        <button type="button" class="book-del" aria-label="Удалить книгу «${esc(book.title)}»" title="Удалить">${icon('trash')}</button>
      </article>`;
  }

  function renderAll() {
    if (destroyed) return;
    const count = books.length;
    toolsEl.hidden = count === 0;

    if (count === 0) {
      subEl.textContent = 'Личная полка, которая всегда с вами';
      areaEl.innerHTML = `
        <section class="empty">
          ${EMPTY_ART}
          <h2>Здесь пока пусто</h2>
          <p>Добавьте книгу в формате FB2 — она сохранится на устройстве, и читать её можно будет даже без интернета.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" data-action="add">${icon('plus')}<span>Добавить FB2</span></button>
            <button type="button" class="btn btn-secondary" data-action="sample">${icon('bookOpen')}<span>Открыть пример книги</span></button>
          </div>
          <p class="empty-note">${icon('lock')}<span>Файлы никуда не отправляются и хранятся только у вас</span></p>
        </section>`;
      return;
    }

    const totalSize = books.reduce((sum, b) => sum + (b.fileSize || 0), 0);
    subEl.textContent = `${pluralBooks(count)} · ${formatSize(totalSize)}`;

    areaEl.innerHTML = `<div class="shelf">${books.map(cardHtml).join('')}</div>
      <div class="noresult" id="noResult" hidden>
        <p>Ничего не найдено. Попробуйте изменить запрос.</p>
        <button type="button" class="btn btn-secondary" data-action="reset">Сбросить поиск</button>
      </div>
      <p class="lib-foot">${icon('lock')}<span>Книги, закладки и заметки хранятся только на этом устройстве</span></p>`;
    applyFilter();
  }

  function applyFilter() {
    if (!books.length) return;
    const q = filter.trim().toLowerCase();
    let visible = 0;
    areaEl.querySelectorAll('.book-card').forEach((card) => {
      const match = !q || (card.dataset.search || '').includes(q);
      card.classList.toggle('is-hidden', !match);
      if (match) visible++;
    });
    const noRes = areaEl.querySelector('#noResult');
    if (noRes) noRes.hidden = visible > 0;
  }

  async function reload() {
    const [bs, ss] = await Promise.all([listBooks(), listStates()]);
    if (destroyed) return;
    books = bs.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0) || (b.addedAt || 0) - (a.addedAt || 0));
    states = new Map(ss.map((s) => [s.bookId, s]));
    // обложки
    const alive = new Set(books.map((b) => b.id));
    for (const [id, url] of coverUrls) {
      if (!alive.has(id)) { URL.revokeObjectURL(url); coverUrls.delete(id); }
    }
    for (const b of books) {
      if (b.coverBlob && !coverUrls.has(b.id)) {
        try { coverUrls.set(b.id, URL.createObjectURL(b.coverBlob)); } catch { /* ignore */ }
      }
    }
    renderAll();
  }

  /* ---------- Импорт ---------- */

  async function doImport(files) {
    if (importing || !files || !files.length) return;
    importing = true;
    const hide = showBusy(files.length > 1 ? 'Добавляю книги…' : 'Добавляю книгу…');
    try {
      const res = await importFiles(files);
      if (destroyed) return;
      if (res.added.length) await reload();
      const parts = [];
      if (res.added.length) {
        parts.push(res.added.length === 1 && !res.duplicates.length && !res.errors.length
          ? `«${res.added[0].title}» добавлена в библиотеку`
          : `Добавлено книг: ${res.added.length}`);
      }
      if (res.duplicates.length) parts.push(`уже в библиотеке: ${res.duplicates.length}`);
      if (parts.length) toast(parts.join(' · '), { iconName: res.added.length ? 'check' : 'info', duration: 3000 });
      if (res.errors.length) {
        const e = res.errors[0];
        const msg = res.errors.length === 1 ? `${e.name}: ${e.message}` : `${e.name}: ${e.message} (и ещё ${res.errors.length - 1})`;
        setTimeout(() => toast(msg, { iconName: 'alert', duration: 4600 }), parts.length ? 400 : 0);
      }
    } catch (err) {
      console.error(err);
      toast('Не удалось добавить книги', { iconName: 'alert' });
    } finally {
      hide();
      importing = false;
    }
  }

  async function loadSample() {
    if (importing) return;
    importing = true;
    const hide = showBusy('Загружаю пример книги…');
    try {
      const res = await importSample();
      if (destroyed) return;
      if (res.status === 'added') {
        await reload();
        toast('Пример книги добавлен в библиотеку');
        const openBtn = areaEl.querySelector(`.book-card[data-id="${res.book.id}"] .book-open`);
        if (openBtn) openBtn.focus({ preventScroll: true });
      } else {
        await reload();
        toast('Пример книги уже есть в библиотеке', { iconName: 'info' });
      }
    } catch (err) {
      console.error(err);
      toast(err && err.message ? err.message : 'Не удалось загрузить пример', { iconName: 'alert', duration: 3800 });
    } finally {
      hide();
      importing = false;
    }
  }

  async function handleDelete(id) {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    const ok = await confirmDialog({
      title: 'Удалить книгу?',
      message: `«${book.title}» будет удалена с устройства вместе с прогрессом чтения, закладками и заметками.`,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      danger: true,
      theme: settings.theme,
    });
    if (!ok || destroyed) return;
    try {
      await deleteBook(id);
    } catch (err) {
      console.error(err);
      toast('Не удалось удалить книгу', { iconName: 'alert' });
      return;
    }
    if (coverUrls.has(id)) { URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); }
    books = books.filter((b) => b.id !== id);
    states.delete(id);
    renderAll();
    toast('Книга удалена', { iconName: 'trash' });
  }

  /* ---------- События ---------- */

  root.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]');
    if (action) {
      const act = action.dataset.action;
      if (act === 'add') fileInput.click();
      else if (act === 'sample') loadSample();
      else if (act === 'reset') { filter = ''; searchEl.value = ''; applyFilter(); searchEl.focus(); }
      return;
    }
    if (e.target.closest('#libAdd')) { fileInput.click(); return; }
    const del = e.target.closest('.book-del');
    if (del) {
      const card = del.closest('.book-card');
      if (card) handleDelete(card.dataset.id);
      return;
    }
    const open = e.target.closest('.book-open');
    if (open) {
      const card = open.closest('.book-card');
      if (card) location.hash = '#/read/' + encodeURIComponent(card.dataset.id);
    }
  });

  searchEl.addEventListener('input', () => {
    filter = searchEl.value;
    applyFilter();
  });

  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    await doImport(files);
  });

  /* ---------- Перетаскивание файлов ---------- */

  const isFileDrag = (e) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return types.includes('Files');
  };
  const showVeil = () => {
    if (veilEl) return;
    veilEl = document.createElement('div');
    veilEl.className = 'drop-veil';
    veilEl.innerHTML = `${icon('upload')}<span>Отпустите файлы, чтобы добавить их в библиотеку</span>`;
    document.body.appendChild(veilEl);
  };
  const hideVeil = () => {
    dragDepth = 0;
    if (veilEl) { veilEl.remove(); veilEl = null; }
  };
  const onDragEnter = (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    showVeil();
  };
  const onDragOver = (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e) => {
    if (!isFileDrag(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hideVeil();
  };
  const onDrop = (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    hideVeil();
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) doImport(files);
  };
  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);

  await reload();

  return function cleanup() {
    destroyed = true;
    hideVeil();
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    for (const url of coverUrls.values()) URL.revokeObjectURL(url);
    coverUrls.clear();
  };
}
