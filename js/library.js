// Экран библиотеки: полка книг, импорт, поиск, удаление

import {
  listBooks, listBookFileIds, listStates, deleteBook, listShelves, saveShelf, deleteShelf, updateBook,
} from './db.js';
import { importFiles, importSample } from './importer.js';
import { icon, esc, toast, showBusy, confirmDialog, openSheet, plural, uid } from './ui.js';
import {
  collectNotesBackup, saveNotesBackup, notesBackupFileName, importNotesFromFile,
} from './backup.js';
import { isNativeApp } from './platform.js';
import {
  cloudAvailable, isCloudConfigured, syncCloud, cloudErrorMessage, recordShelfDeleted,
  prefetchCloudMetadata, offloadCloudBook,
} from './cloud.js';
import { openCloudSheet } from './cloud-ui.js';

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

function coverPlaceholder(book, authorText = '') {
  const gen = paletteFor(`${book.title}|${(book.authors || []).join(' ')}`);
  return `<span class="cover-gen gen-${gen}"><span class="gen-in"><span class="gen-title">${esc(book.title)}</span><span class="gen-author">${esc(authorText || authorLine(book))}</span></span></span>`;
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
  const added = r.highlightsAdded + r.quotesAdded + r.bookmarksAdded;
  const existed = r.highlightsExisting + r.quotesExisting + r.bookmarksExisting;
  const mismatched = r.highlightsMismatch + r.quotesMismatch + r.bookmarksMismatch;
  const body = document.createElement('div');
  body.className = 'import-result';

  const lead = document.createElement('p');
  lead.className = 'backup-lead';
  if (added && r.missing.length) {
    lead.textContent = 'Записи из файла добавлены для найденных книг. Для части книг записей в библиотеке нет — они перечислены ниже.';
  } else if (added) {
    lead.textContent = 'Записи из файла добавлены в библиотеку.';
  } else if (r.missing.length) {
    lead.textContent = 'В библиотеке нет книг, к которым относятся эти заметки, цитаты и закладки.';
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
  if (r.quotesAdded) rows.push(importRow('Добавлено цитат', r.quotesAdded, 'import-row--good'));
  if (r.bookmarksAdded) rows.push(importRow('Добавлено закладок', r.bookmarksAdded, 'import-row--good'));
  if (r.highlightsAdded && r.notesAdded && r.notesAdded !== r.highlightsAdded) {
    rows.push(importRow('В том числе с комментарием', r.notesAdded, 'import-row--muted'));
  }
  if (r.highlightsExisting) rows.push(importRow('Уже были: заметки и выделения', r.highlightsExisting, 'import-row--muted'));
  if (r.quotesExisting) rows.push(importRow('Уже были: цитаты', r.quotesExisting, 'import-row--muted'));
  if (r.bookmarksExisting) rows.push(importRow('Уже были: закладки', r.bookmarksExisting, 'import-row--muted'));
  if (r.highlightsMismatch) rows.push(importRow('Не подошли к тексту: заметки и выделения', r.highlightsMismatch, 'import-row--muted'));
  if (r.quotesMismatch) rows.push(importRow('Не подошли к тексту: цитаты', r.quotesMismatch, 'import-row--muted'));
  if (r.bookmarksMismatch) rows.push(importRow('Не подошли к тексту: закладки', r.bookmarksMismatch, 'import-row--muted'));
  if (r.invalidItems) rows.push(importRow('Повреждённых записей в файле', r.invalidItems, 'import-row--muted'));
  if (rows.length) {
    const box = document.createElement('div');
    box.className = 'import-rows';
    box.append(...rows);
    body.append(box);
  }

  if (mismatched) {
    const note = document.createElement('p');
    note.className = 'import-note';
    const parts = [];
    if (r.highlightsMismatch) parts.push('заметки и выделения');
    if (r.quotesMismatch) parts.push('цитаты');
    if (r.bookmarksMismatch) parts.push('закладки');
    const what = parts.join(', ');
    const sentence = what.charAt(0).toUpperCase() + what.slice(1);
    note.textContent = `${sentence} не подошли к тексту найденной книги — скорее всего, это другое издание. Остальные записи импортированы.`;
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
      sub.textContent = `заметок и выделений: ${m.highlights} · цитат: ${m.quotes || 0} · закладок: ${m.bookmarks}`;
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
        <span class="lib-head-side" aria-hidden="true"></span>
        <h1 class="lib-brand">Freadly</h1>
        <button type="button" class="btn btn-primary lib-add" id="libAdd" aria-label="Добавить книги">${icon('plus')}<span>Добавить</span></button>
        <p class="lib-sub" id="libSub">Личная полка, которая всегда с вами</p>
      </header>
      <div class="lib-tools" id="libTools" hidden>
        <label class="search">
          ${icon('search')}
          <input id="libSearch" type="search" placeholder="Поиск по названию или автору" autocomplete="off" enterkeyhint="search" aria-label="Поиск по библиотеке">
        </label>
        <button type="button" class="icon-btn lib-notes-btn" id="libNotes" aria-label="Заметки, цитаты и закладки: экспорт и импорт" title="Заметки, цитаты и закладки">${icon('exchange')}</button>
        ${cloudAvailable() ? `<button type="button" class="icon-btn lib-cloud-btn" id="libCloud" aria-label="Яндекс Диск: книги и синхронизация" title="Яндекс Диск">${icon('cloud')}</button>` : ''}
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
  let shelves = [];
  let activeShelf = 'all';
  let filter = '';
  let fileIds = new Set();
  let importing = false;
  let notesBusy = false;
  let destroyed = false;
  let veilEl = null;
  let dragDepth = 0;
  let cloudTimer = null;
  let cloudAutoTimer = null;
  let cloudSyncing = false;
  let cloudQueued = false;
  let cloudErrorShown = false;
  let cloudPrefetchTimer = null;
  let cloudPrefetchRunning = false;
  let cloudPrefetchQueued = false;

  /* ---------- Отрисовка ---------- */

  function shelfCount(shelfId) {
    return books.reduce((n, b) => n + ((b.shelfIds || []).includes(shelfId) ? 1 : 0), 0);
  }

  function cloudBookCount() {
    return books.reduce((n, b) => n + (b.cloud && b.cloud.path ? 1 : 0), 0);
  }

  function deviceBookCount() {
    return books.reduce((n, b) => n + (fileIds.has(b.id) ? 1 : 0), 0);
  }

  function cardHtml(book) {
    const st = states.get(book.id);
    const pct = st ? Math.round(Math.max(0, Math.min(1, st.percent || 0)) * 100) : 0;
    const onDevice = fileIds.has(book.id);
    const cloud = book.cloud && book.cloud.path ? book.cloud : null;
    const cloudDownloaded = !!(cloud && cloud.downloadedAt);
    const cloudPending = !!(cloud && !cloudDownloaded && !cloud.metaAt);
    const author = cloudPending ? 'На Диске · не скачана' : authorLine(book);
    const hasCover = coverUrls.has(book.id);
    const cover = hasCover
      ? `<img class="cover-img" src="${coverUrls.get(book.id)}" alt="" loading="lazy" decoding="async">`
      : coverPlaceholder(book, author);
    const progress = pct > 0
      ? `<span class="cover-pct">${pct}%</span><span class="cover-progress"><i style="width:${pct}%"></i></span>`
      : '';
    const searchIndex = `${book.title} ${author}`.toLowerCase();
    const shelfIds = Array.isArray(book.shelfIds) ? book.shelfIds : [];
    const onShelves = shelfIds.length > 0;
    const cloudTitle = cloudDownloaded
      ? 'С Яндекс Диска'
      : (cloud && cloud.metaAt ? 'На Яндекс Диске — откроется после загрузки' : 'На Яндекс Диске — загружаю сведения');
    const cloudBadge = cloud
      ? `<span class="cover-cloud" title="${cloudTitle}">${icon('cloud')}</span>`
      : '';
    const offloadBtn = cloud && cloudDownloaded
      ? `<button type="button" class="book-offload-btn" aria-label="Оставить книгу «${esc(book.title)}» только в облаке" title="Оставить только в облаке">${icon('cloudUp')}</button>`
      : '';
    return `
      <article class="book-card${cloud ? ' is-cloud' : ''}" data-id="${book.id}" data-cloud="${cloud ? '1' : '0'}" data-device="${onDevice ? '1' : '0'}" data-search="${esc(searchIndex)}" data-shelves="${esc(shelfIds.join(' '))}">
        <button type="button" class="book-shelf-btn${onShelves ? ' is-set' : ''}" aria-label="Полки для книги «${esc(book.title)}»" aria-pressed="${onShelves}" title="Полки">${icon('shelf')}</button>
        <button type="button" class="book-open" aria-label="Открыть книгу «${esc(book.title)}» — ${esc(author)}">
          <span class="cover">${cover}${progress}${cloudBadge}</span>
          <span class="book-meta">
            <span class="book-title">${esc(book.title)}</span>
            <span class="book-author">${esc(author)}</span>
          </span>
        </button>
        ${offloadBtn}
        <button type="button" class="book-del" aria-label="Удалить книгу «${esc(book.title)}»" title="Удалить">${icon('trash')}</button>
      </article>`;
  }

  function shelfBarHtml() {
    const chips = [];
    const allOn = activeShelf === 'all';
    chips.push(`<button type="button" class="shelf-chip${allOn ? ' is-active' : ''}" data-shelf-filter="all" aria-pressed="${allOn}"><span>Все</span><i>${books.length}</i></button>`);
    const deviceOn = activeShelf === 'device';
    chips.push(`<button type="button" class="shelf-chip shelf-chip--device${deviceOn ? ' is-active' : ''}" data-shelf-filter="device" aria-pressed="${deviceOn}" title="Книги, сохранённые на этом устройстве">${icon('device')}<span>На устройстве</span><i>${deviceBookCount()}</i></button>`);
    const cloudCount = cloudBookCount();
    if (cloudCount > 0) {
      const cloudOn = activeShelf === 'cloud';
      chips.push(`<button type="button" class="shelf-chip shelf-chip--cloud${cloudOn ? ' is-active' : ''}" data-shelf-filter="cloud" aria-pressed="${cloudOn}" title="Книги из облачной папки на Яндекс Диске">${icon('cloud')}<span>Облако</span><i>${cloudCount}</i></button>`);
    }
    for (const s of shelves) {
      const on = activeShelf === s.id;
      chips.push(`<button type="button" class="shelf-chip${on ? ' is-active' : ''}" data-shelf-filter="${esc(s.id)}" aria-pressed="${on}"><span>${esc(s.name)}</span><i>${shelfCount(s.id)}</i></button>`);
    }
    return `<div class="shelf-bar">
      <nav class="shelf-chips" aria-label="Полки книг">${chips.join('')}</nav>
      <button type="button" class="shelf-add" id="shelfAdd" aria-label="Создать полку или изменить полки" title="Полки">${icon('plus')}<span>Полка</span></button>
    </div>`;
  }

  function renderAll() {
    if (destroyed) return;
    const count = books.length;
    toolsEl.hidden = count === 0 && !cloudAvailable();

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
    const onCloudShelf = activeShelf === 'cloud';
    const onDeviceShelf = activeShelf === 'device';
    const active = activeShelf !== 'all' && !onCloudShelf && !onDeviceShelf ? shelves.find((s) => s.id === activeShelf) : null;
    if (onCloudShelf) {
      subEl.textContent = `Полка «Облако» · ${pluralBooks(cloudBookCount())}`;
    } else if (onDeviceShelf) {
      subEl.textContent = `Полка «На устройстве» · ${pluralBooks(deviceBookCount())}`;
    } else if (active) {
      subEl.textContent = `Полка «${active.name}» · ${pluralBooks(shelfCount(active.id))}`;
    } else {
      subEl.textContent = `${pluralBooks(count)} · ${formatSize(totalSize)}`;
    }

    areaEl.innerHTML = `${shelfBarHtml()}
      <div class="shelf">${books.map(cardHtml).join('')}</div>
      <div class="noresult" id="noResult" hidden>
        <p id="noResultText"></p>
        <button type="button" class="btn btn-secondary" id="noResultBtn" data-action="reset">Сбросить поиск</button>
      </div>
      <p class="lib-foot">${icon('lock')}<span>Книги, полки, заметки и цитаты хранятся только на этом устройстве</span></p>`;
    applyFilter();
  }

  function applyFilter() {
    if (!books.length) return;
    const q = filter.trim().toLowerCase();
    let visible = 0;
    areaEl.querySelectorAll('.book-card').forEach((card) => {
      const cardShelves = (card.dataset.shelves || '').split(' ').filter(Boolean);
      const onShelf = activeShelf === 'all'
        || (activeShelf === 'cloud' ? card.dataset.cloud === '1'
          : activeShelf === 'device' ? card.dataset.device === '1'
            : cardShelves.includes(activeShelf));
      const match = onShelf && (!q || (card.dataset.search || '').includes(q));
      card.classList.toggle('is-hidden', !match);
      if (match) visible++;
    });
    const noRes = areaEl.querySelector('#noResult');
    if (!noRes) return;
    noRes.hidden = visible > 0;
    if (visible > 0) return;
    const textEl = noRes.querySelector('#noResultText');
    const btn = noRes.querySelector('#noResultBtn');
    const active = activeShelf !== 'all' && activeShelf !== 'cloud' && activeShelf !== 'device'
      ? shelves.find((s) => s.id === activeShelf)
      : null;
    if (q) {
      textEl.textContent = active
        ? `На полке «${active.name}» ничего не найдено. Попробуйте изменить запрос.`
        : 'Ничего не найдено. Попробуйте изменить запрос.';
      btn.dataset.action = 'reset';
      btn.textContent = 'Сбросить поиск';
    } else if (active) {
      textEl.textContent = `На полке «${active.name}» пока нет книг. Нажмите на значок полки на карточке книги в разделе «Все», чтобы добавить её сюда.`;
      btn.dataset.action = 'all';
      btn.textContent = 'Показать все книги';
    } else if (activeShelf === 'cloud') {
      textEl.textContent = 'В облаке пока нет книг. Добавьте книги в папку на Яндекс Диске и запустите синхронизацию.';
      btn.dataset.action = 'all';
      btn.textContent = 'Показать все книги';
    } else if (activeShelf === 'device') {
      textEl.textContent = 'На устройстве пока нет книг. Добавьте книгу или скачайте облачную книгу, чтобы читать её офлайн.';
      btn.dataset.action = 'all';
      btn.textContent = 'Показать все книги';
    }
  }

  async function reload() {
    const [bs, ss, shs, fids] = await Promise.all([listBooks(), listStates(), listShelves(), listBookFileIds()]);
    if (destroyed) return;
    books = bs.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0) || (b.addedAt || 0) - (a.addedAt || 0));
    states = new Map(ss.map((s) => [s.bookId, s]));
    fileIds = new Set(Array.isArray(fids) ? fids : []);
    shelves = shs
      .filter((s) => s && typeof s === 'object' && s.id)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const shelfIdSet = new Set(shelves.map((s) => s.id));
    for (const b of books) {
      b.shelfIds = Array.isArray(b.shelfIds) ? b.shelfIds.filter((id) => shelfIdSet.has(id)) : [];
    }
    if (activeShelf === 'cloud') {
      if (!cloudBookCount()) activeShelf = 'all';
    } else if (activeShelf !== 'all' && activeShelf !== 'device' && !shelfIdSet.has(activeShelf)) {
      activeShelf = 'all';
    }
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

  /* ---------- Облако (Яндекс Диск по WebDAV) ---------- */

  function setCloudBusy(on) {
    const btn = root.querySelector('#libCloud');
    if (!btn) return;
    btn.classList.toggle('is-syncing', !!on);
    btn.disabled = !!on;
  }

  async function runCloudSync({ silent = true } = {}) {
    if (destroyed) return null;
    if (cloudSyncing) { cloudQueued = true; return null; }
    if (!cloudAvailable() || !isCloudConfigured()) return null;
    cloudSyncing = true;
    setCloudBusy(true);
    try {
      const report = await syncCloud();
      if (destroyed) return report;
      if (report && report.changed) await reload();
      if (!destroyed) scheduleCloudPrefetch(350);
      if (!silent) toast('Синхронизация завершена', { iconName: 'cloud', duration: 2200 });
      return report;
    } catch (err) {
      console.warn('Синхронизация с Яндекс Диском:', err);
      if (!destroyed && silent && !cloudErrorShown) {
        cloudErrorShown = true;
        toast(cloudErrorMessage(err), { iconName: 'alert', duration: 3800 });
      }
      return null;
    } finally {
      cloudSyncing = false;
      if (!destroyed) setCloudBusy(false);
      if (cloudQueued && !destroyed) {
        cloudQueued = false;
        scheduleCloudSync();
      }
    }
  }

  function scheduleCloudSync() {
    if (destroyed) return;
    if (!cloudAvailable() || !isCloudConfigured()) return;
    if (cloudTimer) clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => {
      cloudTimer = null;
      runCloudSync({ silent: true });
    }, 1200);
  }

  /* ---------- Сведения и обложки облачных книг (фоном) ---------- */

  function scheduleCloudPrefetch(delay = 350) {
    if (destroyed) return;
    if (!cloudAvailable() || !isCloudConfigured()) return;
    if (cloudPrefetchTimer) clearTimeout(cloudPrefetchTimer);
    cloudPrefetchTimer = setTimeout(() => {
      cloudPrefetchTimer = null;
      runCloudPrefetch();
    }, delay);
  }

  async function runCloudPrefetch() {
    if (destroyed || !cloudAvailable() || !isCloudConfigured()) return;
    if (cloudSyncing) { scheduleCloudPrefetch(700); return; }
    if (cloudPrefetchRunning) { cloudPrefetchQueued = true; return; }
    cloudPrefetchRunning = true;
    try {
      await prefetchCloudMetadata({
        shouldStop: () => destroyed,
        onBookUpdated: (updated) => {
          if (destroyed) return;
          const i = books.findIndex((b) => b.id === updated.id);
          if (i < 0) return;
          books[i] = updated;
          if (coverUrls.has(updated.id)) {
            URL.revokeObjectURL(coverUrls.get(updated.id));
            coverUrls.delete(updated.id);
          }
          if (updated.coverBlob) {
            try { coverUrls.set(updated.id, URL.createObjectURL(updated.coverBlob)); } catch { /* ignore */ }
          }
          renderAll();
        },
      });
    } catch (err) {
      console.warn('Не удалось загрузить сведения облачных книг:', err);
    } finally {
      cloudPrefetchRunning = false;
      if (cloudPrefetchQueued && !destroyed) {
        cloudPrefetchQueued = false;
        scheduleCloudPrefetch(250);
      }
    }
  }

  /* ---------- Импорт ---------- */

  async function doImport(files) {
    if (importing || !files || !files.length) return;
    importing = true;
    const hide = showBusy(files.length > 1 ? 'Добавляю книги…' : 'Добавляю книгу…');
    try {
      const res = await importFiles(files);
      if (destroyed) return;
      if (res.added.length) {
        if (activeShelf !== 'all') activeShelf = 'all';
        await reload();
      }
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
        if (activeShelf !== 'all') activeShelf = 'all';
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

  async function handleOffloadCloud(id) {
    const book = books.find((b) => b.id === id);
    if (!book || !book.cloud || !book.cloud.path || !book.cloud.downloadedAt) return;
    const ok = await confirmDialog({
      title: 'Оставить книгу только в облаке?',
      message: `Файл книги «${book.title}» будет удалён с устройства, чтобы не занимать память. Прогресс, заметки, цитаты, закладки и полки останутся, а при следующем открытии книга снова скачается с Яндекс Диска — для этого нужен интернет.`,
      confirmLabel: 'Оставить в облаке',
      cancelLabel: 'Отмена',
      danger: false,
      theme: settings.theme,
    });
    if (!ok || destroyed) return;
    try {
      const res = await offloadCloudBook(id);
      if (destroyed) return;
      const i = books.findIndex((b) => b.id === id);
      if (i >= 0) books[i] = { ...books[i], cloud: res.cloud };
      fileIds.delete(id);
      renderAll();
      toast('Книга оставлена только в облаке', { iconName: 'cloudUp', duration: 3000 });
    } catch (err) {
      console.error('Не удалось оставить книгу в облаке:', err);
      toast('Не удалось оставить книгу в облаке', { iconName: 'alert' });
    }
  }

  async function handleDelete(id) {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    const isCloudBook = !!(book.cloud && book.cloud.path);
    const ok = await confirmDialog({
      title: 'Удалить книгу?',
      message: isCloudBook
        ? `«${book.title}» будет удалена с устройства. Файл на Яндекс Диске останется — при следующей синхронизации книга снова появится на полке, а заметки, цитаты и прогресс восстановятся из облака.`
        : `«${book.title}» будет удалена с устройства вместе с прогрессом чтения, закладками, заметками и цитатами.`,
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
    fileIds.delete(id);
    if (activeShelf === 'cloud' && !cloudBookCount()) activeShelf = 'all';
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
    const total = stats.highlights + stats.quotes + stats.bookmarks;
    const native = isNativeApp();
    const body = document.createElement('div');
    body.className = 'backup-panel';
    body.innerHTML = `
      <p class="backup-lead">Заметки, выделения, цитаты и закладки можно сохранить в один файл и перенести в «Freadly» на другом устройстве. Книги и полки в файл не входят — книги добавляют отдельно.</p>
      <div class="backup-stats backup-stats--three">
        <div class="backup-stat"><span>Заметки и выделения</span><b>${stats.highlights}</b></div>
        <div class="backup-stat"><span>Цитаты</span><b>${stats.quotes}</b></div>
        <div class="backup-stat"><span>Закладки</span><b>${stats.bookmarks}</b></div>
      </div>
      <div class="backup-actions">
        <button type="button" class="btn btn-primary" data-backup="export"${total ? '' : ' disabled'}>${icon('download')}<span>Экспортировать в файл</span></button>
        <button type="button" class="btn btn-secondary" data-backup="import">${icon('upload')}<span>Импортировать из файла</span></button>
      </div>
      <p class="backup-hint">${total
        ? 'При импорте записи добавляются к уже существующим, совпадения не дублируются.'
        : 'Экспортировать пока нечего: добавьте заметку или выделение, сохраните цитату или поставьте закладку.'}</p>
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
      if (!backup.stats.highlights && !backup.stats.quotes && !backup.stats.bookmarks) {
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
    scheduleCloudSync();
    openImportResultSheet(result, settings.theme);
  }

  /* ---------- Полки: создание, назначение книг, переименование ---------- */

  function shelfById(id) {
    return shelves.find((s) => s.id === id) || null;
  }

  function normalizeShelfName(raw) {
    return String(raw ?? '').replace(/\s+/g, ' ').trim();
  }

  async function createShelf(rawName) {
    const name = normalizeShelfName(rawName);
    if (!name) return { error: 'Введите название полки.' };
    if (name.length > 40) return { error: 'Название полки — не длиннее 40 символов.' };
    if (shelves.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      return { error: 'Полка с таким названием уже есть.' };
    }
    const now = Date.now();
    const shelf = { id: uid(), name, createdAt: now, updatedAt: now };
    try {
      await saveShelf(shelf);
    } catch (err) {
      console.error('Не удалось сохранить полку:', err);
      return { error: 'Не удалось сохранить полку. Попробуйте ещё раз.' };
    }
    shelves.push(shelf);
    scheduleCloudSync();
    return { shelf };
  }

  async function renameShelf(id, rawName) {
    const shelf = shelfById(id);
    if (!shelf) return { error: 'Полка не найдена.' };
    const name = normalizeShelfName(rawName);
    if (!name) return { error: 'Введите название полки.' };
    if (name.length > 40) return { error: 'Название полки — не длиннее 40 символов.' };
    if (name === shelf.name) return { shelf };
    if (shelves.some((s) => s.id !== id && s.name.toLowerCase() === name.toLowerCase())) {
      return { error: 'Полка с таким названием уже есть.' };
    }
    const next = { ...shelf, name, updatedAt: Date.now() };
    try {
      await saveShelf(next);
    } catch (err) {
      console.error('Не удалось переименовать полку:', err);
      return { error: 'Не удалось переименовать полку. Попробуйте ещё раз.' };
    }
    const i = shelves.findIndex((s) => s.id === id);
    if (i >= 0) shelves[i] = next;
    scheduleCloudSync();
    return { shelf: next };
  }

  async function handleDeleteShelf(id) {
    const shelf = shelfById(id);
    if (!shelf) return false;
    const ok = await confirmDialog({
      title: 'Удалить полку?',
      message: `Книги останутся в библиотеке, но пропадут с полки «${shelf.name}». Заметки, цитаты и закладки не тронутся.`,
      confirmLabel: 'Удалить',
      cancelLabel: 'Отмена',
      danger: true,
      theme: settings.theme,
    });
    if (!ok || destroyed) return false;
    try {
      await deleteShelf(id);
    } catch (err) {
      console.error('Не удалось удалить полку:', err);
      toast('Не удалось удалить полку', { iconName: 'alert' });
      return false;
    }
    recordShelfDeleted(id);
    shelves = shelves.filter((s) => s.id !== id);
    for (const b of books) {
      if (Array.isArray(b.shelfIds)) b.shelfIds = b.shelfIds.filter((x) => x !== id);
    }
    if (activeShelf === id) activeShelf = 'all';
    renderAll();
    scheduleCloudSync();
    toast('Полка удалена', { iconName: 'trash', duration: 2000 });
    return true;
  }

  function openShelvesManager() {
    const body = document.createElement('div');
    body.className = 'shelf-manager';
    body.innerHTML = `
      <p class="backup-lead">Создавайте полки и распределяйте по ним книги. Одна книга может быть на нескольких полках.</p>
      <form class="shelf-form" data-shelf-form="create" novalidate>
        <input type="text" class="shelf-input" name="name" maxlength="40" placeholder="Название новой полки" aria-label="Название новой полки" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="btn btn-primary">${icon('plus')}<span>Создать</span></button>
      </form>
      <p class="shelf-error" role="alert" hidden></p>
      <div class="shelf-manage-list"></div>`;
    const handle = openSheet({
      title: 'Полки', theme: settings.theme, body, labelledBy: 'sheetTitleShelves',
    });
    const form = body.querySelector('[data-shelf-form="create"]');
    const input = form.querySelector('.shelf-input');
    const errEl = body.querySelector('.shelf-error');
    const listEl = body.querySelector('.shelf-manage-list');
    let editingId = null;

    const showError = (msg) => {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    };

    const renderList = () => {
      if (!shelves.length) {
        listEl.innerHTML = `<div class="shelf-empty">${icon('shelf')}<span>Полок пока нет. Придумайте название и нажмите «Создать» — потом книги можно будет добавить на полку с карточки в библиотеке.</span></div>`;
        return;
      }
      listEl.innerHTML = shelves.map((s) => {
        const n = shelfCount(s.id);
        if (editingId === s.id) {
          return `<div class="shelf-row is-editing" data-shelf-row="${esc(s.id)}">
            <form class="shelf-rename" data-shelf-form="rename" data-id="${esc(s.id)}" novalidate>
              <input type="text" class="shelf-input" name="name" maxlength="40" value="${esc(s.name)}" aria-label="Новое название полки" autocomplete="off" enterkeyhint="done">
              <button type="submit" class="btn btn-primary btn-sm">${icon('check')}<span>Сохранить</span></button>
              <button type="button" class="btn btn-secondary btn-sm" data-shelf-cancel="1">Отмена</button>
            </form>
          </div>`;
        }
        return `<div class="shelf-row" data-shelf-row="${esc(s.id)}">
          <span class="shelf-row-icon" aria-hidden="true">${icon('shelf')}</span>
          <span class="shelf-row-main">
            <b class="shelf-row-name">${esc(s.name)}</b>
            <small>${pluralBooks(n)}</small>
          </span>
          <button type="button" class="icon-btn" data-shelf-act="filter" aria-label="Показать полку «${esc(s.name)}»" title="Показать книги">${icon('bookOpen')}</button>
          <button type="button" class="icon-btn" data-shelf-act="rename" aria-label="Переименовать полку «${esc(s.name)}»" title="Переименовать">${icon('notes')}</button>
          <button type="button" class="icon-btn is-danger" data-shelf-act="delete" aria-label="Удалить полку «${esc(s.name)}»" title="Удалить">${icon('trash')}</button>
        </div>`;
      }).join('');
    };

    renderList();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (handle.isClosed()) return;
      const res = await createShelf(input.value);
      if (handle.isClosed() || destroyed) return;
      if (res.error) {
        showError(res.error);
        input.focus();
        return;
      }
      input.value = '';
      showError('');
      renderList();
      renderAll();
      toast(`Полка «${res.shelf.name}» создана`, { iconName: 'check', duration: 2200 });
      input.focus({ preventScroll: true });
    });

    input.addEventListener('input', () => { if (!errEl.hidden) showError(''); });

    body.addEventListener('click', async (e) => {
      const cancel = e.target.closest('[data-shelf-cancel]');
      if (cancel) {
        editingId = null;
        showError('');
        renderList();
        return;
      }
      const actBtn = e.target.closest('[data-shelf-act]');
      if (!actBtn) return;
      const row = actBtn.closest('[data-shelf-row]');
      const id = row ? row.dataset.shelfRow : '';
      const shelf = shelfById(id);
      if (!shelf) { renderList(); return; }
      const act = actBtn.dataset.shelfAct;
      if (act === 'rename') {
        editingId = id;
        showError('');
        renderList();
        const renameInput = listEl.querySelector('.shelf-rename .shelf-input');
        if (renameInput) {
          renameInput.focus({ preventScroll: true });
          renameInput.select();
        }
      } else if (act === 'delete') {
        const deleted = await handleDeleteShelf(id);
        if (deleted && !handle.isClosed()) {
          if (editingId === id) editingId = null;
          renderList();
        }
      } else if (act === 'filter') {
        activeShelf = id;
        filter = '';
        searchEl.value = '';
        renderAll();
        handle.close('filter');
      }
    });

    body.addEventListener('submit', async (e) => {
      const f = e.target.closest('[data-shelf-form="rename"]');
      if (!f) return;
      e.preventDefault();
      if (handle.isClosed()) return;
      const id = f.dataset.id;
      const res = await renameShelf(id, f.querySelector('.shelf-input').value);
      if (handle.isClosed() || destroyed) return;
      if (res.error) {
        showError(res.error);
        const inp = f.querySelector('.shelf-input');
        if (inp) inp.focus();
        return;
      }
      editingId = null;
      showError('');
      renderList();
      renderAll();
      toast('Полка переименована', { iconName: 'check', duration: 2000 });
    });

    body.addEventListener('input', (e) => {
      if (e.target.closest('.shelf-rename') && !errEl.hidden) showError('');
    });
  }

  function openBookShelves(bookId) {
    const findBook = () => books.find((b) => b.id === bookId) || null;
    const initial = findBook();
    if (!initial) return;

    const body = document.createElement('div');
    body.className = 'shelf-manager';
    body.innerHTML = `
      <p class="backup-lead">Отметьте полки для книги «<span class="shelf-book-name"></span>». Одна книга может быть на нескольких полках.</p>
      <div class="shelf-toggle-list"></div>
      <form class="shelf-form" data-shelf-form="create-one" novalidate>
        <input type="text" class="shelf-input" name="name" maxlength="40" placeholder="Новая полка" aria-label="Название новой полки" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="btn btn-secondary">${icon('plus')}<span>Создать и добавить</span></button>
      </form>
      <p class="shelf-error" role="alert" hidden></p>`;
    body.querySelector('.shelf-book-name').textContent = initial.title;
    const handle = openSheet({
      title: 'Полки книги', theme: settings.theme, body, labelledBy: 'sheetTitleBookShelves',
    });
    const listEl = body.querySelector('.shelf-toggle-list');
    const form = body.querySelector('[data-shelf-form="create-one"]');
    const input = form.querySelector('.shelf-input');
    const errEl = body.querySelector('.shelf-error');

    const showError = (msg) => {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    };

    const renderToggles = () => {
      const b = findBook();
      if (!b) return;
      const ids = Array.isArray(b.shelfIds) ? b.shelfIds : [];
      if (!shelves.length) {
        listEl.innerHTML = `<div class="shelf-empty">${icon('shelf')}<span>Полок пока нет. Создайте первую полку ниже — и книга сразу добавится на неё.</span></div>`;
        return;
      }
      listEl.innerHTML = shelves.map((s) => {
        const on = ids.includes(s.id);
        return `<button type="button" class="shelf-toggle${on ? ' is-on' : ''}" data-shelf-toggle="${esc(s.id)}" aria-pressed="${on}">
          <span class="shelf-check" aria-hidden="true">${icon('check')}</span>
          <span class="shelf-toggle-name">${esc(s.name)}</span>
          <span class="shelf-toggle-count">${shelfCount(s.id)}</span>
        </button>`;
      }).join('');
    };

    renderToggles();

    listEl.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-shelf-toggle]');
      if (!btn || btn.disabled) return;
      const b = findBook();
      if (!b) { handle.close('gone'); return; }
      const id = btn.dataset.shelfToggle;
      if (!shelfById(id)) { renderToggles(); return; }
      const cur = Array.isArray(b.shelfIds) ? b.shelfIds : [];
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      btn.disabled = true;
      const stamp = Date.now();
      try {
        await updateBook(b.id, { shelfIds: next, shelfIdsAt: stamp });
      } catch (err) {
        console.error('Не удалось изменить полки книги:', err);
        btn.disabled = false;
        toast('Не удалось изменить полки книги', { iconName: 'alert' });
        return;
      }
      if (destroyed) return;
      const fresh = findBook();
      if (fresh) { fresh.shelfIds = next; fresh.shelfIdsAt = stamp; }
      renderToggles();
      renderAll();
      scheduleCloudSync();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (handle.isClosed()) return;
      const res = await createShelf(input.value);
      if (handle.isClosed() || destroyed) return;
      if (res.error) {
        showError(res.error);
        input.focus();
        return;
      }
      input.value = '';
      showError('');
      const b = findBook();
      if (b) {
        const cur = Array.isArray(b.shelfIds) ? b.shelfIds : [];
        const next = cur.includes(res.shelf.id) ? cur : [...cur, res.shelf.id];
        const stamp = Date.now();
        try {
          await updateBook(b.id, { shelfIds: next, shelfIdsAt: stamp });
          b.shelfIds = next;
          b.shelfIdsAt = stamp;
        } catch (err) {
          console.error('Не удалось добавить книгу на полку:', err);
          toast('Полка создана, но книгу добавить на неё не удалось', { iconName: 'alert', duration: 3200 });
        }
      }
      if (destroyed) return;
      renderToggles();
      renderAll();
      scheduleCloudSync();
      toast(`Книга добавлена на полку «${res.shelf.name}»`, { iconName: 'shelf', duration: 2200 });
      input.focus({ preventScroll: true });
    });

    input.addEventListener('input', () => { if (!errEl.hidden) showError(''); });
  }

  /* ---------- События ---------- */

  root.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]');
    if (action) {
      const act = action.dataset.action;
      if (act === 'add') fileInput.click();
      else if (act === 'sample') loadSample();
      else if (act === 'reset') { filter = ''; searchEl.value = ''; applyFilter(); searchEl.focus(); }
      else if (act === 'all') { activeShelf = 'all'; renderAll(); }
      return;
    }
    const chip = e.target.closest('[data-shelf-filter]');
    if (chip) {
      const id = chip.dataset.shelfFilter;
      if (id === 'all' || id === 'cloud' || id === 'device' || shelfById(id)) {
        if (activeShelf !== id) {
          activeShelf = id;
          renderAll();
          const next = Array.from(areaEl.querySelectorAll('.shelf-chip')).find((c) => c.dataset.shelfFilter === id);
          if (next) next.focus({ preventScroll: true });
        }
      }
      return;
    }
    if (e.target.closest('#shelfAdd')) { openShelvesManager(); return; }
    const shelfBtn = e.target.closest('.book-shelf-btn');
    if (shelfBtn) {
      const card = shelfBtn.closest('.book-card');
      if (card) openBookShelves(card.dataset.id);
      return;
    }
    if (e.target.closest('#libAdd')) { fileInput.click(); return; }
    if (e.target.closest('#libNotes')) { openNotesSheet(); return; }
    if (e.target.closest('#libCloud')) {
      openCloudSheet({
        theme: settings.theme,
        onLibraryChanged: async () => {
          if (destroyed) return;
          await reload();
          scheduleCloudPrefetch(250);
        },
      });
      return;
    }
    const offload = e.target.closest('.book-offload-btn');
    if (offload) {
      const card = offload.closest('.book-card');
      if (card) handleOffloadCloud(card.dataset.id);
      return;
    }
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

  if (cloudAvailable() && isCloudConfigured()) {
    scheduleCloudPrefetch(900);
    cloudAutoTimer = setTimeout(() => {
      cloudAutoTimer = null;
      runCloudSync({ silent: true });
    }, 500);
  }

  return function cleanup() {
    destroyed = true;
    if (cloudTimer) { clearTimeout(cloudTimer); cloudTimer = null; }
    if (cloudAutoTimer) { clearTimeout(cloudAutoTimer); cloudAutoTimer = null; }
    if (cloudPrefetchTimer) { clearTimeout(cloudPrefetchTimer); cloudPrefetchTimer = null; }
    hideVeil();
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    for (const url of coverUrls.values()) URL.revokeObjectURL(url);
    coverUrls.clear();
  };
}
