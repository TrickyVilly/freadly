// Экран библиотеки: полка книг, импорт, поиск, удаление

import { listBooks, listStates, deleteBook } from './db.js';
import { importFiles, importSample } from './importer.js';
import { icon, esc, toast, showBusy, confirmDialog, openSheet, plural } from './ui.js';
import {
  collectNotesBackup, saveNotesBackup, notesBackupFileName, importNotesFromFile,
} from './backup.js';
import { isNativeApp } from './platform.js';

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

/* ---------- Импорт заметок: итоги ---------- */

function importRow(label, value, mod = '') {
  const row = document.createElement('div');
  row.className = 'import-row' + (mod ? ' ' + mod : '');
  const l = document.createElement('span');
  l.textContent = label;
  const v = document.createElement('b');
  v.textContent = String(value);
  row.append(l, v);
  return row;
}

function openImportResultSheet(r, theme) {
  const added = r.highlightsAdded + r.bookmarksAdded;
  const existed = r.highlightsExisting + r.bookmarksExisting;
  const mismatched = r.highlightsMismatch + r.bookmarksMismatch;
  const body = document.createElement('div');
  body.className = 'import-result';

  const lead = document.createElement('p');
  lead.className = 'backup-lead';
  if (added && r.missing.length) {
    lead.textContent = 'Записи из файла добавлены для найденных книг. Для части книг записей в библиотеке нет — они перечислены ниже.';
  } else if (added) {
    lead.textContent = 'Записи из файла добавлены в библиотеку.';
  } else if (r.missing.length) {
    lead.textContent = 'В библиотеке нет книг, к которым относятся эти заметки и закладки.';
  } else if (existed && mismatched) {
    lead.textContent = 'Новых записей нет: часть уже есть в библиотеке, часть не подошла к тексту книги.';
  } else if (existed) {
    lead.textContent = 'Все записи из файла уже есть в библиотеке — добавлять нечего.';
  } else {
    lead.textContent = 'Подходящих записей для импорта не нашлось.';
  }
  body.append(lead);

  const rows = [];
  if (r.highlightsAdded) rows.push(importRow('Добавлено заметок и выделений', r.highlightsAdded, 'import-row--good'));
  if (r.bookmarksAdded) rows.push(importRow('Добавлено закладок', r.bookmarksAdded, 'import-row--good'));
  if (r.highlightsAdded && r.notesAdded && r.notesAdded !== r.highlightsAdded) {
    rows.push(importRow('В том числе с комментарием', r.notesAdded, 'import-row--muted'));
  }
  if (r.highlightsExisting) rows.push(importRow('Уже были: заметки и выделения', r.highlightsExisting, 'import-row--muted'));
  if (r.bookmarksExisting) rows.push(importRow('Уже были: закладки', r.bookmarksExisting, 'import-row--muted'));
  if (r.highlightsMismatch) rows.push(importRow('Не подошли к тексту: заметки и выделения', r.highlightsMismatch, 'import-row--muted'));
  if (r.bookmarksMismatch) rows.push(importRow('Не подошли к тексту: закладки', r.bookmarksMismatch, 'import-row--muted'));
  if (r.invalidItems) rows.push(importRow('Повреждённых записей в файле', r.invalidItems, 'import-row--muted'));
  if (rows.length) {
    const box = document.createElement('div');
    box.className = 'import-rows';
    box.append(...rows);
    body.append(box);
  }

  if (r.highlightsMismatch || r.bookmarksMismatch) {
    const note = document.createElement('p');
    note.className = 'import-note';
    const what = r.highlightsMismatch && r.bookmarksMismatch
      ? 'Заметки, выделения и закладки'
      : r.highlightsMismatch ? 'Заметки и выделения' : 'Закладки';
    note.textContent = `${what} не подошли к тексту найденной книги — скорее всего, это другое издание. Остальные записи импортированы.`;
    body.append(note);
  }

  if (r.missing.length) {
    const box = document.createElement('div');
    box.className = 'import-missing';
    const head = document.createElement('b');
    head.textContent = 'Книги, которых нет в библиотеке';
    const ul = document.createElement('ul');
    for (const m of r.missing) {
      const li = document.createElement('li');
      const name = m.title + (m.authors.length ? ` — ${m.authors.join(', ')}` : '');
      li.append(document.createTextNode(name));
      const sub = document.createElement('small');
      sub.textContent = `заметок и выделений: ${m.highlights} · закладок: ${m.bookmarks}`;
      li.append(sub);
      ul.append(li);
    }
    box.append(head, ul);
    if (r.missingTruncated) {
      const more = document.createElement('p');
      more.textContent = `И ещё ${r.missingTruncated - r.missing.length}…`;
      box.append(more);
    }
    const hint = document.createElement('p');
    hint.textContent = 'Добавьте эти книги (те же файлы FB2 или EPUB) и импортируйте файл заметок ещё раз.';
    box.append(hint);
    body.append(box);
  }

  const actions = document.createElement('div');
  actions.className = 'import-actions';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'btn btn-primary';
  done.innerHTML = `${icon('check')}<span>Готово</span>`;
  actions.append(done);
  body.append(actions);

  const title = added ? 'Импорт завершён' : (r.missing.length ? 'Книги не найдены' : 'Новых записей нет');
  const handle = openSheet({ title, theme, body, labelledBy: 'sheetTitleImport' });
  done.addEventListener('click', () => handle.close('done'));
}

/* ---------- Экспорт и импорт заметок ---------- */

export async function mountLibrary(app, settings) {
  const root = document.createElement('div');
  root.className = 'app';
  root.innerHTML = `
    <main class="lib">
      <header class="lib-head">
        <div class="lib-title">
          <p class="eyebrow">Freadly · читалка FB2 и EPUB</p>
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
        <button type="button" class="icon-btn lib-notes-btn" id="libNotes" aria-label="Заметки и закладки: экспорт и импорт" title="Заметки и закладки">${icon('exchange')}</button>
      </div>
      <div id="shelfArea"></div>
    </main>
    <input type="file" id="fileInput" hidden multiple accept=".fb2,.zip,.epub,.xml,text/xml,application/xml,application/x-fictionbook+xml,application/epub+zip,application/zip,application/octet-stream">
    <input type="file" id="notesInput" hidden accept=".json,application/json">`;
  app.replaceChildren(root);

  const $ = (sel) => root.querySelector(sel);
  const toolsEl = $('#libTools');
  const subEl = $('#libSub');
  const areaEl = $('#shelfArea');
  const searchEl = $('#libSearch');
  const fileInput = $('#fileInput');
  const notesInput = $('#notesInput');
  if (isNativeApp()) {
    // В Android WebView фильтр по MIME-типам может скрыть .fb2 и .json в системном проводнике.
    fileInput.accept = '*/*';
    notesInput.accept = '*/*';
  } else {
    notesInput.accept = '.json,application/json';
  }

  let books = [];
  let states = new Map();
  const coverUrls = new Map();
  let filter = '';
  let importing = false;
  let notesBusy = false;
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
          <p>Добавьте книгу в формате FB2 или EPUB — она сохранится на устройстве, и читать её можно будет даже без интернета.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" data-action="add">${icon('plus')}<span>Добавить книгу</span></button>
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

  /* ---------- Заметки и закладки: экспорт и импорт ---------- */

  async function openNotesSheet() {
    if (notesBusy) return;
    let backup;
    try {
      backup = await collectNotesBackup();
    } catch (err) {
      console.error(err);
      toast('Не удалось прочитать заметки', { iconName: 'alert' });
      return;
    }
    if (destroyed) return;

    const { stats } = backup;
    const total = stats.highlights + stats.bookmarks;
    const native = isNativeApp();
    const body = document.createElement('div');
    body.className = 'backup-panel';
    body.innerHTML = `
      <p class="backup-lead">Заметки, выделения и закладки можно сохранить в один файл и перенести в «Freadly» на другом устройстве. Книги в файл не входят — их добавляют отдельно.</p>
      <div class="backup-stats">
        <div class="backup-stat"><span>Заметки и выделения</span><b>${stats.highlights}</b></div>
        <div class="backup-stat"><span>Закладки</span><b>${stats.bookmarks}</b></div>
      </div>
      <div class="backup-actions">
        <button type="button" class="btn btn-primary" data-backup="export"${total ? '' : ' disabled'}>${icon('download')}<span>Экспортировать в файл</span></button>
        <button type="button" class="btn btn-secondary" data-backup="import">${icon('upload')}<span>Импортировать из файла</span></button>
      </div>
      <p class="backup-hint">${total
        ? 'При импорте записи добавляются к уже существующим, совпадения не дублируются.'
        : 'Экспортировать пока нечего: выделите текст в книге или поставьте закладку.'}</p>
      ${native ? '<p class="backup-hint">На телефоне откроется меню «Поделиться» — сохраните файл в «Файлы», на Диск или отправьте себе.</p>' : ''}`;
    const sheet = openSheet({
      title: 'Заметки и закладки', theme: settings.theme, body, labelledBy: 'sheetTitleBackup',
    });
    body.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-backup]');
      if (!btn || btn.disabled) return;
      if (btn.dataset.backup === 'export') { doExportNotes(btn); return; }
      if (notesBusy) return;
      sheet.close('import');
      notesInput.click();
    });
  }

  async function doExportNotes(btn) {
    if (notesBusy) return;
    notesBusy = true;
    if (btn) btn.disabled = true;
    const hide = showBusy('Готовлю файл…');
    try {
      const backup = await collectNotesBackup();
      if (!backup.stats.highlights && !backup.stats.bookmarks) {
        toast('Пока нечего экспортировать', { iconName: 'info' });
        return;
      }
      const fileName = notesBackupFileName();
      const res = await saveNotesBackup(fileName, backup.data);
      if (res.canceled) {
        toast('Экспорт отменён', { iconName: 'info', duration: 2000 });
      } else if (res.mode === 'native') {
        toast('Готово', { iconName: 'check', duration: 1700 });
      } else {
        toast('Файл заметок сохранён в «Загрузки»', { iconName: 'check', duration: 3000 });
      }
    } catch (err) {
      console.error('Экспорт заметок:', err);
      const msg = err && err.message && /модул/i.test(err.message)
        ? 'Экспорт в файл недоступен в этой сборке приложения.'
        : 'Не удалось сохранить файл заметок';
      toast(msg, { iconName: 'alert', duration: 3600 });
    } finally {
      hide();
      notesBusy = false;
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  async function doImportNotesFile(file) {
    if (!file || notesBusy) return;
    notesBusy = true;
    const hide = showBusy('Импортирую заметки…');
    let result;
    try {
      result = await importNotesFromFile(file);
    } catch (err) {
      console.warn('Импорт заметок:', err);
      toast(err && err.message ? err.message : 'Не удалось прочитать файл заметок', { iconName: 'alert', duration: 4400 });
      return;
    } finally {
      hide();
      notesBusy = false;
    }
    if (destroyed) return;
    await reload();
    if (destroyed) return;
    openImportResultSheet(result, settings.theme);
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
    if (e.target.closest('#libNotes')) { openNotesSheet(); return; }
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

  notesInput.addEventListener('change', async () => {
    const file = notesInput.files && notesInput.files[0];
    notesInput.value = '';
    if (file) await doImportNotesFile(file);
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
