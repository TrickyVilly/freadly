// Экран чтения: рендер книги, прогресс, закладки, заметки, настройки, выделение текста

import { getBook, getBookFile, getState, saveState, updateBook } from './db.js';
import { parseBook } from './book.js';
import {
  icon, esc, toast, openSheet, confirmDialog, closeAllOverlays, hasOverlay, formatDate, uid,
} from './ui.js';
import { applyAppearance, saveSettings, FONT_SIZE_MIN, FONT_SIZE_MAX } from './settings.js';
import {
  HL_COLORS, HL_COLOR_VALUES, HL_COLOR_LABELS, QUOTE_DEFAULT_COLOR, applyHighlights, selectionAnchor,
  setActiveHighlight, setActiveQuote, escapeSelector,
} from './highlights.js';
import { shareText, copyText } from './share.js';
import { resolveCloudBook, cloudErrorMessage } from './cloud.js';

const THEME_LABELS = { light: 'Светлая', sepia: 'Сепия', dark: 'Тёмная', night: 'Ночь' };
const LINE_OPTIONS = [
  { v: 1.4, l: 'Компактный' },
  { v: 1.65, l: 'Обычный' },
  { v: 1.9, l: 'Просторный' },
];

const authorLine = (meta) => (meta.authors && meta.authors.length ? meta.authors.join(', ') : 'Автор не указан');

function goBack() {
  if (history.length > 1) history.back();
  else location.hash = '#/';
}

function clearNativeSelection() {
  try {
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
  } catch { /* ignore */ }
}

function emptyState(iconName, title, text) {
  const el = document.createElement('div');
  el.className = 'sheet-empty';
  el.innerHTML = `<span class="se-icon">${icon(iconName)}</span><b></b><span></span>`;
  el.querySelector('b').textContent = title;
  el.querySelector('span:last-child').textContent = text;
  return el;
}

export async function mountReader(app, bookId, settings) {
  app.innerHTML = `<div class="reader-loading"><span class="spinner"></span><p>Открываю книгу…</p></div>`;

  let book, bytes, stored, parsed;
  try {
    [book, bytes, stored] = await Promise.all([getBook(bookId), getBookFile(bookId), getState(bookId)]);
    if (!book) throw new Error('Книга не найдена в библиотеке.');
    if (book.cloud && book.cloud.path) {
      const needDownload = !bytes;
      if (needDownload || book.cloud.remoteChanged) {
        const loadingP = app.querySelector('.reader-loading p');
        if (loadingP) loadingP.textContent = needDownload ? 'Загружаю книгу с Диска…' : 'Обновляю книгу с Диска…';
        const res = await resolveCloudBook(book, bytes, {
          onStatus: (text) => {
            const p = app.querySelector('.reader-loading p');
            if (p) p.textContent = text;
          },
        });
        book = res.book;
        bytes = res.bytes;
      }
    }
    if (!bytes) throw new Error('Книга не найдена в библиотеке.');
    parsed = await parseBook(bytes, book.fileName || book.title || '');
  } catch (err) {
    console.error('Не удалось открыть книгу:', err);
    const msg = err && err.name === 'CloudError'
      ? cloudErrorMessage(err)
      : (err && err.name === 'Fb2Error' ? err.message : 'Файл книги не найден или повреждён.');
    app.innerHTML = `
      <div class="reader-loading">
        <div class="reader-error">
          <b>Не удалось открыть книгу</b>
          <p>${esc(msg)}</p>
          <button type="button" class="btn btn-primary" id="readerErrBack">Вернуться в библиотеку</button>
        </div>
      </div>`;
    const btn = app.querySelector('#readerErrBack');
    if (btn) btn.addEventListener('click', goBack);
    return () => {};
  }

  // Помечаем книгу как недавно открытую
  updateBook(bookId, { lastOpenedAt: Date.now() }).catch(() => {});

  const state = {
    bookId,
    percent: Number.isFinite(stored?.percent) ? stored.percent : 0,
    block: Number.isFinite(stored?.block) ? stored.block : 0,
    chapter: stored?.chapter || '',
    bookmarks: Array.isArray(stored?.bookmarks) ? stored.bookmarks : [],
    highlights: Array.isArray(stored?.highlights) ? stored.highlights : [],
    quotes: Array.isArray(stored?.quotes) ? stored.quotes : [],
    removed: stored?.removed && typeof stored.removed === 'object' ? stored.removed : {},
    progressAt: Number.isFinite(stored?.progressAt) ? stored.progressAt : (Number.isFinite(stored?.updatedAt) ? stored.updatedAt : 0),
  };
  let progressAt = state.progressAt;

  const meta = parsed.meta;
  const rawLang = String(meta.lang || '').trim();
  const lang = /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(rawLang) ? rawLang : 'ru';
  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const scrollBehavior = reduceMotion ? 'auto' : 'smooth';

  /* ---------- Каркас экрана ---------- */

  const readerEl = document.createElement('div');
  readerEl.className = 'reader chrome-on';
  readerEl.dataset.theme = settings.theme;
  readerEl.innerHTML = `
    <div class="reader-progress" aria-hidden="true"><i id="progressFill"></i></div>
    <div class="reader-scroll" id="readerScroll" tabindex="-1">
      <article class="book" id="bookContent" lang="${esc(lang)}">${parsed.html}</article>
    </div>
    <header class="reader-top">
      <button type="button" class="icon-btn" data-act="back" aria-label="Назад в библиотеку">${icon('arrowLeft')}</button>
      <div class="reader-title"><b></b><span></span></div>
      <button type="button" class="icon-btn" data-act="bookmark" id="bookmarkBtn" aria-label="Поставить закладку" aria-pressed="false">${icon('bookmark')}</button>
    </header>
    <footer class="reader-bottom">
      <div class="reader-status">
        <span class="reader-chapter" id="chapterLabel"></span>
        <span class="reader-pct" id="pctLabel">0%</span>
      </div>
      <nav class="reader-tools" aria-label="Инструменты чтения">
        <button type="button" class="tool" data-act="toc">${icon('toc')}<span>Оглавление</span></button>
        <button type="button" class="tool" data-act="bookmarks">${icon('bookmark')}<span>Закладки</span></button>
        <button type="button" class="tool" data-act="notes">${icon('notes')}<span>Заметки</span></button>
        <button type="button" class="tool" data-act="quotes">${icon('quote')}<span>Цитаты</span></button>
        <button type="button" class="tool" data-act="settings">${icon('settings')}<span>Настройки</span></button>
      </nav>
    </footer>
    <div class="sel-toolbar" id="selToolbar" hidden role="toolbar" aria-label="Действия с выделенным текстом">
      ${HL_COLORS.map((c) => `<button type="button" class="sel-swatch" data-color="${c}" aria-label="Выделить: ${HL_COLOR_LABELS[c]}" title="${HL_COLOR_LABELS[c]}"><i class="sw-${c}"></i></button>`).join('')}
      <span class="sel-divider" aria-hidden="true"></span>
      <button type="button" class="sel-note-btn sel-quote-btn" data-quote="1" title="Сохранить выделенное как цитату">${icon('quote')}<span>Цитата</span></button>
      <button type="button" class="sel-note-btn" data-note="1" title="Выделить и добавить заметку">${icon('notes')}<span>Заметка</span></button>
    </div>`;
  app.replaceChildren(readerEl);
  document.body.classList.add('is-reader');

  const $ = (sel) => readerEl.querySelector(sel);
  const scrollEl = $('#readerScroll');
  const content = $('#bookContent');
  const toolbar = $('#selToolbar');
  const progressFill = $('#progressFill');
  const pctLabel = $('#pctLabel');
  const chapterLabel = $('#chapterLabel');
  const bookmarkBtn = $('#bookmarkBtn');

  const titleB = readerEl.querySelector('.reader-title b');
  const titleS = readerEl.querySelector('.reader-title span');
  titleB.textContent = meta.title || book.title || 'Без названия';
  titleS.textContent = authorLine(meta);
  document.title = `${meta.title || book.title || 'Книга'} — Freadly`;

  /* ---------- Настройки чтения ---------- */

  function applyReaderSettings() {
    const slide = settings.pageMode === 'slide';
    readerEl.dataset.theme = settings.theme;
    readerEl.dataset.pageMode = slide ? 'slide' : 'scroll';
    readerEl.classList.toggle('slide-mode', slide);
    readerEl.style.setProperty('--book-size', settings.fontSize + 'px');
    readerEl.style.setProperty('--book-lh', String(settings.lineHeight));
    readerEl.style.setProperty('--book-font', settings.fontFamily === 'sans' ? 'var(--font-ui)' : 'var(--font-serif)');
    readerEl.style.setProperty('--book-align', settings.justify ? 'justify' : 'left');
    if (slide) updateSlideVars();
    applyAppearance(settings.theme);
  }
  applyReaderSettings();

  /* ---------- Геометрия и позиция ---------- */

  const blocks = Array.from(content.querySelectorAll('[data-b]'));
  const tocEls = parsed.toc.map((t) => ({ ...t, el: document.getElementById(t.id) }));
  let blockTops = [];
  let tocTops = [];
  let currentPercent = 0;
  let currentBlock = 0;
  let currentTocIndex = -2;
  let chromeOn = true;
  let restored = false;
  let destroyed = false;

  // Режим «Сдвиг»: книга разбивается на горизонтальные страницы-колонки.
  let slideSide = 24;
  let slidePadTop = 0;
  let slidePageH = 0;
  let slideStride = 0;
  let slidePages = 1;

  function isSlide() {
    return settings.pageMode === 'slide';
  }

  function updateSlideVars() {
    const W = scrollEl.clientWidth || window.innerWidth || 390;
    const side = Math.max(24, (W - 700) / 2);
    const col = Math.min(700, W - 48);
    readerEl.style.setProperty('--slide-side', side + 'px');
    readerEl.style.setProperty('--slide-col', col + 'px');
    readerEl.style.setProperty('--slide-gap', (2 * side) + 'px');
  }

  function slideMaxLeft() {
    return Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth);
  }

  function slideColFromScroll() {
    if (!isSlide()) return 0;
    const maxLeft = slideMaxLeft();
    const maxCol = Math.max(0, (slidePages || 1) - 1);
    if (maxLeft <= 0) return 0;
    const left = scrollEl.scrollLeft;
    if (left >= maxLeft - 1) return maxCol;
    return Math.max(0, Math.min(maxCol, Math.round(left / (slideStride || 1))));
  }

  function readingY() {
    if (!isSlide()) return scrollEl.scrollTop;
    return slideColFromScroll() * (slidePageH || 1);
  }

  function pageLeft(col) {
    const maxLeft = slideMaxLeft();
    const maxCol = Math.max(0, (slidePages || 1) - 1);
    const c = Math.max(0, Math.min(maxCol, col));
    return c >= maxCol ? maxLeft : Math.min(maxLeft, c * (slideStride || 1));
  }

  function elementTop(el) {
    const rect = el.getBoundingClientRect();
    const box = scrollEl.getBoundingClientRect();
    if (!isSlide()) return rect.top - box.top + scrollEl.scrollTop;
    const x = rect.left - box.left + scrollEl.scrollLeft - slideSide;
    const col = Math.max(0, Math.round(x / (slideStride || 1)));
    const y = rect.top - box.top - slidePadTop + scrollEl.scrollTop;
    return col * (slidePageH || 1) + y;
  }

  function recomputeLayout() {
    if (isSlide()) {
      updateSlideVars();
      const cs = getComputedStyle(scrollEl);
      slideSide = parseFloat(cs.paddingLeft) || 24;
      slidePadTop = parseFloat(cs.paddingTop) || 0;
      const cbox = content.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(content).columnGap) || 0;
      slidePageH = cbox.height || Math.max(1, scrollEl.clientHeight - slidePadTop - (parseFloat(cs.paddingBottom) || 0));
      slideStride = cbox.width + gap;
      if (!slideStride) slideStride = scrollEl.clientWidth || 1;
      slidePages = Math.max(1, Math.round((scrollEl.scrollWidth + slideSide) / slideStride));
      if (scrollEl.scrollTop) scrollEl.scrollTop = 0;
      blockTops = blocks.map((el) => elementTop(el));
      tocTops = tocEls.map((t) => (t.el ? elementTop(t.el) : Infinity));
      return;
    }
    const base = scrollEl.getBoundingClientRect().top;
    const st = scrollEl.scrollTop;
    blockTops = blocks.map((el) => el.getBoundingClientRect().top - base + st);
    tocTops = tocEls.map((t) => (t.el ? t.el.getBoundingClientRect().top - base + st : Infinity));
  }

  function threshold() {
    const h = isSlide() && slidePageH ? slidePageH : scrollEl.clientHeight;
    return Math.min(140, h * 0.3);
  }

  function findTopBlock(pos = readingY()) {
    const th = pos + threshold();
    let lo = 0, hi = blockTops.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (blockTops[mid] <= th) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function findTocIndex(pos = readingY()) {
    const th = pos + threshold();
    let lo = 0, hi = tocTops.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tocTops[mid] <= th) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function chapterForBlock(b) {
    const block = blocks[b];
    if (!block) return '';
    for (let i = tocEls.length - 1; i >= 0; i--) {
      const el = tocEls[i].el;
      if (!el) continue;
      if (el === block || el.contains(block)) return tocEls[i].title;
      // Для EPUB заголовок оглавления может быть отдельным элементом перед абзацами
      try {
        if (el.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) return tocEls[i].title;
      } catch { /* ignore */ }
    }
    return '';
  }

  function currentChapterTitle() {
    const ti = findTocIndex(readingY());
    if (ti >= 0) return tocEls[ti].title;
    return parsed.toc.length ? 'Начало книги' : (meta.title || '');
  }

  function updateBookmarkBtn() {
    const has = state.bookmarks.some((b) => b.block === currentBlock);
    bookmarkBtn.classList.toggle('gold', has);
    bookmarkBtn.classList.toggle('is-active', has);
    bookmarkBtn.setAttribute('aria-pressed', has ? 'true' : 'false');
    bookmarkBtn.setAttribute('aria-label', has ? 'Убрать закладку с этого места' : 'Поставить закладку на это место');
  }

  function updateView() {
    if (destroyed) return;
    const pos = readingY();
    let p = 0;
    if (isSlide()) {
      const max = slideMaxLeft();
      p = max > 4 ? Math.max(0, Math.min(1, scrollEl.scrollLeft / max)) : 0;
    } else {
      const max = scrollEl.scrollHeight - scrollEl.clientHeight;
      p = max > 4 ? Math.max(0, Math.min(1, scrollEl.scrollTop / max)) : 0;
    }
    currentPercent = p;
    progressFill.style.transform = `scaleX(${p})`;
    const pct = Math.round(p * 100) + '%';
    if (pctLabel.textContent !== pct) pctLabel.textContent = pct;

    const tb = findTopBlock(pos);
    if (tb !== currentBlock) currentBlock = tb;
    const ti = findTocIndex(pos);
    if (ti !== currentTocIndex) {
      currentTocIndex = ti;
      chapterLabel.textContent = ti >= 0 ? tocEls[ti].title : (parsed.toc.length ? 'Начало книги' : (meta.title || ''));
    }
    updateBookmarkBtn();
  }

  /* ---------- Сохранение состояния ---------- */

  let saveTimer = null;

  function markRemoved(type, id) {
    if (!state.removed || typeof state.removed !== 'object') state.removed = {};
    if (!state.removed[type] || typeof state.removed[type] !== 'object') state.removed[type] = {};
    state.removed[type][id] = Date.now();
  }

  function snapshotState() {
    return {
      bookId,
      percent: currentPercent,
      block: currentBlock,
      chapter: currentChapterTitle(),
      bookmarks: state.bookmarks,
      highlights: state.highlights,
      quotes: state.quotes,
      removed: state.removed,
      progressAt,
    };
  }

  function persistNow() {
    if (!restored) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    saveState(snapshotState()).catch((err) => console.warn('Не удалось сохранить состояние:', err));
  }

  function scheduleSave() {
    if (!restored || saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 450);
  }

  function captureAnchor() {
    if (!blocks.length) return null;
    const st = readingY();
    const idx = findTopBlock(st);
    return { idx, delta: st - (blockTops[idx] ?? 0) };
  }

  function restoreAnchor(a) {
    if (!a || !blocks.length) return;
    const idx = Math.max(0, Math.min(blocks.length - 1, a.idx));
    if (isSlide()) {
      const ph = slidePageH || 1;
      const col = Math.max(0, Math.min((slidePages || 1) - 1, Math.floor((blockTops[idx] ?? 0) / ph + 0.001)));
      scrollEl.scrollLeft = pageLeft(col);
      return;
    }
    scrollEl.scrollTop = Math.max(0, (blockTops[idx] ?? 0) + a.delta);
  }

  function withAnchor(fn) {
    const anchor = captureAnchor();
    fn();
    recomputeLayout();
    restoreAnchor(anchor);
    updateView();
    scheduleSave();
  }

  /* ---------- Прокрутка ---------- */

  let scrollRaf = 0;
  let snapTimer = 0;

  function snapSlide() {
    if (!isSlide() || !restored || destroyed) return;
    const maxLeft = slideMaxLeft();
    if (maxLeft <= 0) return;
    const target = pageLeft(slideColFromScroll());
    if (Math.abs(scrollEl.scrollLeft - target) > 1) {
      scrollEl.scrollTo({ left: target, behavior: scrollBehavior });
    }
  }

  function slideTurn(dir) {
    if (!isSlide() || !restored || destroyed) return;
    clearTimeout(snapTimer);
    const target = Math.max(0, Math.min((slidePages || 1) - 1, slideColFromScroll() + dir));
    scrollEl.scrollTo({ left: pageLeft(target), behavior: scrollBehavior });
  }

  function onScroll() {
    if (isSlide()) {
      clearTimeout(snapTimer);
      snapTimer = setTimeout(snapSlide, 170);
    }
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      updateView();
      if (restored) {
        progressAt = Date.now();
        scheduleSave();
      }
      if (toolbarVisible) evaluateSelection();
    });
  }

  /** Пересчёт геометрии с сохранением места чтения (при смене шрифта, повороте экрана и т.п.). */
  function reflow() {
    if (!restored) { recomputeLayout(); return; }
    const anchor = captureAnchor();
    recomputeLayout();
    restoreAnchor(anchor);
    updateView();
  }

  function onResize() {
    if (destroyed) return;
    reflow();
    if (toolbarVisible) evaluateSelection();
  }

  let ro = null;
  if ('ResizeObserver' in window) {
    ro = new ResizeObserver(() => {
      if (destroyed) return;
      reflow();
    });
    ro.observe(content);
  }

  /* ---------- Переходы внутри книги ---------- */

  function flashEl(el, ms = 1600) {
    if (!el) return;
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    setTimeout(() => { if (el.isConnected) el.classList.remove('flash'); }, ms);
  }

  /** Переход к виртуальной позиции книги (вертикальной или горизонтальной странице). */
  function jumpToVirtual(top, { offset = 0, behavior = scrollBehavior } = {}) {
    if (!isSlide()) {
      scrollEl.scrollTo({ top: Math.max(0, top - offset), behavior });
      return;
    }
    const ph = slidePageH || 1;
    const col = Math.max(0, Math.min((slidePages || 1) - 1, Math.floor(Math.max(0, top) / ph + 0.001)));
    scrollEl.scrollTo({ left: pageLeft(col), behavior });
  }

  function jumpToId(id, { offset = 82, flash = false } = {}) {
    const el = id ? document.getElementById(id) : null;
    if (!el || !content.contains(el)) return;
    recomputeLayout();
    jumpToVirtual(elementTop(el), { offset });
    if (flash) flashEl(el);
  }

  function jumpToBookmark(bm) {
    if (!bm) return;
    recomputeLayout();
    const hasBlocks = blocks.length > 0;
    const idx = hasBlocks ? Math.max(0, Math.min(blocks.length - 1, bm.block || 0)) : -1;
    // В режиме «Сдвиг» закладка хранит процент — возвращаемся на ту же страницу,
    // даже если абзац начинался на предыдущей.
    if (isSlide() && Number.isFinite(bm.percent) && bm.percent >= 0) {
      const max = slideMaxLeft();
      if (max > 0) {
        const maxCol = Math.max(0, (slidePages || 1) - 1);
        const col = Math.max(0, Math.min(maxCol, Math.round(bm.percent * max / (slideStride || 1))));
        scrollEl.scrollTo({ left: pageLeft(col), behavior: scrollBehavior });
        if (idx >= 0) flashEl(blocks[idx]);
        return;
      }
    }
    if (!hasBlocks) return;
    jumpToVirtual(elementTop(blocks[idx]), { offset: 86 });
    flashEl(blocks[idx]);
  }

  function jumpToMark(markSelector, item) {
    if (!item) return;
    const marks = Array.from(content.querySelectorAll(markSelector));
    recomputeLayout();
    if (marks.length) {
      jumpToVirtual(elementTop(marks[0]), { offset: Math.max(90, scrollEl.clientHeight * 0.34) });
      marks.forEach((m) => flashEl(m, 1800));
      return;
    }
    const el = blocks[Math.max(0, Math.min(blocks.length - 1, item.start.b))];
    if (el) {
      jumpToVirtual(elementTop(el), { offset: 86 });
      flashEl(el);
    }
  }

  function jumpToHighlight(hl) {
    if (!hl) return;
    jumpToMark(`mark.hl[data-hl="${escapeSelector(hl.id)}"]`, hl);
  }

  function jumpToQuote(q) {
    if (!q) return;
    jumpToMark(`mark.qt[data-qt="${escapeSelector(q.id)}"]`, q);
  }

  /* ---------- Верхние/нижние панели ---------- */

  function setChrome(on) {
    chromeOn = on;
    readerEl.classList.toggle('chrome-on', on);
    readerEl.classList.toggle('chrome-off', !on);
  }

  /* ---------- Закладки ---------- */

  function toggleBookmark() {
    const existing = state.bookmarks.find((b) => b.block === currentBlock);
    if (existing) {
      markRemoved('bookmarks', existing.id);
      state.bookmarks = state.bookmarks.filter((b) => b.id !== existing.id);
      updateBookmarkBtn();
      persistNow();
      toast('Закладка убрана', { iconName: 'bookmark', duration: 1900 });
      return;
    }
    const blockEl = blocks[currentBlock];
    const plain = (el) => ((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
    let sourceEl = blockEl;
    if (!sourceEl || sourceEl.matches('h1, h2, h3, h4, .fb2-title, .fb2-subtitle') || plain(sourceEl).length < 25) {
      const next = blocks.slice(currentBlock + 1).find((b) => plain(b).length >= 25);
      if (next) sourceEl = next;
    }
    const snippet = plain(sourceEl).slice(0, 140);
    const chapter = chapterForBlock(currentBlock) || currentChapterTitle();
    const created = Date.now();
    const bm = {
      id: uid(), block: currentBlock, percent: currentPercent, chapter, snippet, createdAt: created, updatedAt: created,
    };
    state.bookmarks.push(bm);
    updateBookmarkBtn();
    persistNow();
    toast('Закладка добавлена', { iconName: 'bookmark', duration: 1900 });
  }

  function openBookmarksSheet() {
    const listEl = document.createElement('div');
    listEl.className = 'bookmarks-panel';
    const handle = openSheet({
      title: 'Закладки', theme: settings.theme, body: listEl, labelledBy: 'sheetTitleBookmarks',
    });

    const render = () => {
      const items = [...state.bookmarks].sort((a, b) => a.block - b.block || a.createdAt - b.createdAt);
      handle.setCount(items.length || null);
      listEl.replaceChildren();
      if (!items.length) {
        listEl.append(emptyState('bookmark', 'Закладок пока нет', 'Нажмите на значок закладки вверху экрана, чтобы сохранить место, к которому хочется вернуться.'));
        return;
      }
      const ul = document.createElement('ul');
      ul.className = 'list';
      for (const bm of items) {
        const li = document.createElement('li');
        li.className = 'list-item';
        li.dataset.id = bm.id;
        li.innerHTML = `
          <button type="button" class="list-main" data-open="1">
            <span class="list-title"></span>
            <span class="list-snippet"></span>
            <span class="list-meta">${Math.round((bm.percent || 0) * 100)}%<i></i>${esc(formatDate(bm.createdAt))}</span>
          </button>
          <span class="list-actions">
            <button type="button" class="icon-btn del" data-del="1" aria-label="Удалить закладку" title="Удалить">${icon('trash')}</button>
          </span>`;
        li.querySelector('.list-title').textContent = bm.chapter || 'Закладка';
        const sn = li.querySelector('.list-snippet');
        if (bm.snippet) sn.textContent = bm.snippet; else sn.remove();
        ul.append(li);
      }
      listEl.append(ul);
    };

    render();

    listEl.addEventListener('click', (e) => {
      const li = e.target.closest('.list-item');
      if (!li) return;
      const id = li.dataset.id;
      const bm = state.bookmarks.find((b) => b.id === id);
      if (!bm) return;
      if (e.target.closest('[data-del]')) {
        markRemoved('bookmarks', id);
        state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
        persistNow();
        updateBookmarkBtn();
        render();
        toast('Закладка удалена', { iconName: 'trash', duration: 1800 });
        return;
      }
      jumpToBookmark(bm);
      handle.close('jump');
    });
  }

  /* ---------- Оглавление ---------- */

  function openTocSheet() {
    const body = document.createElement('div');
    const handle = openSheet({
      title: 'Оглавление', theme: settings.theme, body, labelledBy: 'sheetTitleToc',
    });
    if (!parsed.toc.length) {
      body.append(emptyState('toc', 'Оглавления нет', 'В этой книге не нашлось заголовков глав — читайте её подряд.'));
      return;
    }
    const cur = findTocIndex(readingY());
    const ul = document.createElement('ul');
    ul.className = 'toc-list';
    parsed.toc.forEach((entry, i) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toc-item' + (i === cur ? ' is-current' : '');
      btn.dataset.index = String(i);
      btn.dataset.level = String(Math.min(entry.level || 0, 4));
      btn.innerHTML = '<span class="toc-text"></span><span class="toc-dot" aria-hidden="true"></span>';
      btn.querySelector('.toc-text').textContent = entry.title;
      if (i === cur) btn.setAttribute('aria-current', 'true');
      li.append(btn);
      ul.append(li);
    });
    body.append(ul);
    ul.addEventListener('click', (e) => {
      const btn = e.target.closest('.toc-item');
      if (!btn) return;
      const entry = parsed.toc[Number(btn.dataset.index)];
      if (!entry) return;
      handle.close('jump');
      jumpToId(entry.id, { offset: 78 });
    });
    if (cur >= 0) {
      requestAnimationFrame(() => {
        if (handle.isClosed()) return;
        const c = ul.querySelector('.is-current');
        if (c) c.scrollIntoView({ block: 'center' });
      });
    }
  }

  /* ---------- Заметки и выделения ---------- */

  function openHighlightEditor(id, { focusNote = false, onClosed = null } = {}) {
    const hl = state.highlights.find((h) => h.id === id);
    if (!hl) {
      if (typeof onClosed === 'function') onClosed();
      return;
    }
    let closedByAction = false;
    let dirty = false;

    const box = document.createElement('div');
    box.className = 'hl-editor';
    box.innerHTML = `
      <div class="hl-swatches" role="group" aria-label="Цвет выделения">
        ${HL_COLORS.map((c) => `<button type="button" class="hl-swatch${c === hl.color ? ' is-active' : ''}" data-color="${c}" aria-label="${HL_COLOR_LABELS[c]}" aria-pressed="${c === hl.color}"><i class="sw-${c}">${icon('check')}</i></button>`).join('')}
      </div>
      <blockquote class="hl-quote"></blockquote>
      <textarea class="hl-note-field" rows="3" placeholder="Комментарий к фрагменту…" aria-label="Комментарий к фрагменту" maxlength="4000"></textarea>
      <div class="hl-actions">
        <button type="button" class="btn btn-danger-ghost" data-act="delete">${icon('trash')}<span>Удалить</span></button>
        <button type="button" class="btn btn-primary" data-act="save">${icon('check')}<span>Сохранить</span></button>
      </div>`;
    const quoteEl = box.querySelector('.hl-quote');
    quoteEl.textContent = hl.text;
    quoteEl.style.setProperty('--hl-c', HL_COLOR_VALUES[hl.color] || '#f2bd1d');
    const ta = box.querySelector('.hl-note-field');
    ta.value = hl.note || '';
    ta.addEventListener('input', () => { dirty = true; });
    setActiveHighlight(content, hl.id);

    const sheet = openSheet({
      title: focusNote ? 'Заметка' : 'Выделение',
      theme: settings.theme,
      body: box,
      labelledBy: 'sheetTitleHighlight',
      onClose: () => {
        if (!closedByAction) {
          const val = ta.value.trim();
          if (val !== (hl.note || '')) { hl.note = val; hl.updatedAt = Date.now(); dirty = true; }
        }
        if (dirty && state.highlights.some((h) => h.id === hl.id)) {
          applyHighlights(content, state.highlights, state.quotes);
          persistNow();
        } else if (!state.highlights.some((h) => h.id === hl.id)) {
          applyHighlights(content, state.highlights, state.quotes);
        }
        setActiveHighlight(content, null);
        if (typeof onClosed === 'function') onClosed();
      },
    });

    if (focusNote) {
      setTimeout(() => {
        if (sheet.isClosed()) return;
        try { ta.focus({ preventScroll: true }); } catch { /* ignore */ }
      }, 360);
    }

    box.addEventListener('click', async (e) => {
      const sw = e.target.closest('.hl-swatch');
      if (sw) {
        const c = sw.dataset.color;
        if (c && c !== hl.color) {
          hl.color = c;
          hl.updatedAt = Date.now();
          dirty = true;
          quoteEl.style.setProperty('--hl-c', HL_COLOR_VALUES[c] || '#f2bd1d');
          box.querySelectorAll('.hl-swatch').forEach((b) => {
            const on = b.dataset.color === c;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
          applyHighlights(content, state.highlights, state.quotes);
          setActiveHighlight(content, hl.id);
        }
        return;
      }
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'save') {
        if (sheet.isClosed()) return;
        closedByAction = true;
        const val = ta.value.trim();
        if (val !== (hl.note || '')) { hl.note = val; hl.updatedAt = Date.now(); }
        dirty = true;
        sheet.close('save');
        persistNow();
        toast(val ? 'Заметка сохранена' : 'Выделение сохранено', { iconName: 'check', duration: 1800 });
      } else if (btn.dataset.act === 'delete') {
        if (sheet.isClosed()) return;
        const ok = await confirmDialog({
          title: 'Удалить заметку?',
          message: hl.note ? 'Выделенный фрагмент и комментарий будут удалены.' : 'Выделенный фрагмент будет удалён.',
          confirmLabel: 'Удалить',
          cancelLabel: 'Отмена',
          danger: true,
          theme: settings.theme,
        });
        if (!ok || sheet.isClosed()) return;
        closedByAction = true;
        markRemoved('highlights', hl.id);
        state.highlights = state.highlights.filter((h) => h.id !== hl.id);
        dirty = true;
        sheet.close('delete');
        persistNow();
        toast('Удалено', { iconName: 'trash', duration: 1800 });
      }
    });
  }

  /* ---------- Цитаты ---------- */

  function quoteSourceLine() {
    const authors = (meta.authors && meta.authors.length ? meta.authors.join(', ') : '')
      || (book.authors && book.authors.length ? book.authors.join(', ') : '');
    const bookTitle = meta.title || book.title || '';
    if (authors && bookTitle) return `${authors} — «${bookTitle}»`;
    if (bookTitle) return `«${bookTitle}»`;
    return authors;
  }

  function quoteShareText(q) {
    const parts = [`«${q.text}»`];
    const source = quoteSourceLine();
    if (source) parts.push(`— ${source}`);
    return parts.join('\n\n');
  }

  function quoteShareTitle() {
    const bookTitle = meta.title || book.title || '';
    return bookTitle ? `Цитата из книги «${bookTitle}»` : 'Цитата';
  }

  async function shareQuote(q) {
    try {
      const res = await shareText({
        title: quoteShareTitle(),
        text: quoteShareText(q),
        dialogTitle: 'Поделиться цитатой',
      });
      if (res.mode === 'copy' && !res.canceled) {
        toast('Цитата скопирована', { iconName: 'check', duration: 2200 });
      }
    } catch (err) {
      console.warn('Не удалось поделиться цитатой:', err);
      toast('Не удалось поделиться цитатой', { iconName: 'alert', duration: 2800 });
    }
  }

  async function copyQuote(q) {
    const ok = await copyText(quoteShareText(q));
    toast(ok ? 'Цитата скопирована' : 'Не удалось скопировать цитату', {
      iconName: ok ? 'check' : 'alert', duration: 2000,
    });
  }

  function openQuoteSheet(id) {
    const q = state.quotes.find((x) => x.id === id);
    if (!q) return;

    const box = document.createElement('div');
    box.className = 'hl-editor qt-viewer';
    box.innerHTML = `
      <div class="hl-swatches" role="group" aria-label="Цвет цитаты">
        ${HL_COLORS.map((c) => `<button type="button" class="hl-swatch${c === q.color ? ' is-active' : ''}" data-color="${c}" aria-label="${HL_COLOR_LABELS[c]}" aria-pressed="${c === q.color}"><i class="sw-${c}">${icon('check')}</i></button>`).join('')}
      </div>
      <blockquote class="hl-quote"></blockquote>
      <p class="qt-source"></p>
      <div class="qt-actions">
        <button type="button" class="btn btn-primary" data-act="share">${icon('share')}<span>Поделиться</span></button>
        <div class="qt-actions-row">
          <button type="button" class="btn btn-secondary" data-act="copy">${icon('copy')}<span>Копировать</span></button>
          <button type="button" class="btn btn-danger-ghost" data-act="delete">${icon('trash')}<span>Удалить</span></button>
        </div>
      </div>`;
    const quoteEl = box.querySelector('.hl-quote');
    quoteEl.textContent = q.text;
    quoteEl.style.setProperty('--hl-c', HL_COLOR_VALUES[q.color] || '#f2bd1d');
    const chapter = chapterForBlock(q.start.b) || currentChapterTitle();
    box.querySelector('.qt-source').textContent = [chapter, formatDate(q.createdAt)].filter(Boolean).join(' · ');
    setActiveQuote(content, q.id);

    const sheet = openSheet({
      title: 'Цитата',
      theme: settings.theme,
      body: box,
      labelledBy: 'sheetTitleQuote',
      onClose: () => {
        setActiveQuote(content, null);
        if (!state.quotes.some((x) => x.id === q.id)) {
          applyHighlights(content, state.highlights, state.quotes);
        }
      },
    });

    box.addEventListener('click', async (e) => {
      const sw = e.target.closest('.hl-swatch');
      if (sw) {
        const c = sw.dataset.color;
        if (c && c !== q.color) {
          q.color = c;
          q.updatedAt = Date.now();
          quoteEl.style.setProperty('--hl-c', HL_COLOR_VALUES[c] || '#f2bd1d');
          box.querySelectorAll('.hl-swatch').forEach((b) => {
            const on = b.dataset.color === c;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
          });
          applyHighlights(content, state.highlights, state.quotes);
          setActiveQuote(content, q.id);
          persistNow();
        }
        return;
      }
      const btn = e.target.closest('[data-act]');
      if (!btn || sheet.isClosed()) return;
      const act = btn.dataset.act;
      if (act === 'share') {
        shareQuote(q);
      } else if (act === 'copy') {
        copyQuote(q);
      } else if (act === 'delete') {
        const ok = await confirmDialog({
          title: 'Удалить цитату?',
          message: 'Цитата исчезнет из книги и из коллекции «Цитаты». Заметки и закладки останутся.',
          confirmLabel: 'Удалить',
          cancelLabel: 'Отмена',
          danger: true,
          theme: settings.theme,
        });
        if (!ok || sheet.isClosed()) return;
        markRemoved('quotes', q.id);
        state.quotes = state.quotes.filter((x) => x.id !== q.id);
        applyHighlights(content, state.highlights, state.quotes);
        persistNow();
        sheet.close('delete');
        toast('Цитата удалена', { iconName: 'trash', duration: 1800 });
      }
    });
  }

  function openQuotesSheet() {
    const listEl = document.createElement('div');
    listEl.className = 'notes-panel';
    const handle = openSheet({
      title: 'Цитаты', theme: settings.theme, body: listEl, labelledBy: 'sheetTitleQuotes',
    });

    const render = () => {
      const items = [...state.quotes].sort((a, b) => a.start.b - b.start.b || a.start.o - b.start.o);
      handle.setCount(items.length || null);
      listEl.replaceChildren();
      if (!items.length) {
        listEl.append(emptyState('quote', 'Пока нет цитат', 'Выделите фрагмент текста в книге и нажмите «Цитата» на панели выделения — он сохранится с цветным подчёркиванием, и им можно будет поделиться.'));
        return;
      }
      const ul = document.createElement('ul');
      ul.className = 'list';
      for (const q of items) {
        const li = document.createElement('li');
        li.className = 'list-item quote-item';
        li.dataset.id = q.id;
        li.innerHTML = `
          <span class="quote-glyph" style="--hl-c:${HL_COLOR_VALUES[q.color] || '#f2bd1d'}" aria-hidden="true">${icon('quote')}</span>
          <button type="button" class="list-main" data-open="1">
            <span class="note-quote"></span>
            <span class="list-meta">${esc(chapterForBlock(q.start.b) || currentChapterTitle() || 'Книга')}<i></i>${esc(formatDate(q.createdAt))}</span>
          </button>
          <span class="list-actions">
            <button type="button" class="icon-btn" data-share="1" aria-label="Поделиться цитатой" title="Поделиться">${icon('share')}</button>
            <button type="button" class="icon-btn del" data-del="1" aria-label="Удалить цитату" title="Удалить">${icon('trash')}</button>
          </span>`;
        li.querySelector('.note-quote').textContent = q.text;
        ul.append(li);
      }
      listEl.append(ul);
    };

    render();

    listEl.addEventListener('click', async (e) => {
      const li = e.target.closest('.quote-item');
      if (!li) return;
      const id = li.dataset.id;
      const q = state.quotes.find((x) => x.id === id);
      if (!q) { render(); return; }
      if (e.target.closest('[data-share]')) {
        shareQuote(q);
        return;
      }
      if (e.target.closest('[data-del]')) {
        const ok = await confirmDialog({
          title: 'Удалить цитату?',
          message: 'Цитата исчезнет из книги и из коллекции «Цитаты». Заметки и закладки останутся.',
          confirmLabel: 'Удалить',
          cancelLabel: 'Отмена',
          danger: true,
          theme: settings.theme,
        });
        if (!ok || handle.isClosed()) return;
        markRemoved('quotes', id);
        state.quotes = state.quotes.filter((x) => x.id !== id);
        applyHighlights(content, state.highlights, state.quotes);
        persistNow();
        render();
        toast('Цитата удалена', { iconName: 'trash', duration: 1800 });
        return;
      }
      jumpToQuote(q);
      handle.close('jump');
    });
  }

  function openNotesSheet() {
    const listEl = document.createElement('div');
    listEl.className = 'notes-panel';
    const handle = openSheet({
      title: 'Заметки', theme: settings.theme, body: listEl, labelledBy: 'sheetTitleNotes',
    });

    const render = () => {
      const items = [...state.highlights].sort((a, b) => a.start.b - b.start.b || a.start.o - b.start.o);
      handle.setCount(items.length || null);
      listEl.replaceChildren();
      if (!items.length) {
        listEl.append(emptyState('notes', 'Пока нет заметок', 'Выделите фрагмент текста в книге, чтобы добавить заметку или комментарий.'));
        return;
      }
      const ul = document.createElement('ul');
      ul.className = 'list';
      for (const hl of items) {
        const li = document.createElement('li');
        li.className = 'list-item note-item';
        li.dataset.id = hl.id;
        li.innerHTML = `
          <span class="note-mark" style="--hl-c:${HL_COLOR_VALUES[hl.color] || '#f2bd1d'}"></span>
          <button type="button" class="list-main" data-open="1">
            <span class="note-quote"></span>
            <span class="note-comment${hl.note ? '' : ' note-comment--empty'}"></span>
            <span class="list-meta">${esc(chapterForBlock(hl.start.b) || currentChapterTitle() || 'Книга')}<i></i>${esc(formatDate(hl.createdAt))}</span>
          </button>
          <span class="list-actions">
            <button type="button" class="icon-btn" data-edit="1" aria-label="Редактировать заметку" title="Редактировать">${icon('notes')}</button>
            <button type="button" class="icon-btn del" data-del="1" aria-label="Удалить заметку" title="Удалить">${icon('trash')}</button>
          </span>`;
        li.querySelector('.note-quote').textContent = hl.text;
        li.querySelector('.note-comment').textContent = hl.note || 'Без комментария';
        ul.append(li);
      }
      listEl.append(ul);
    };

    render();

    listEl.addEventListener('click', async (e) => {
      const li = e.target.closest('.note-item');
      if (!li) return;
      const id = li.dataset.id;
      const hl = state.highlights.find((h) => h.id === id);
      if (!hl) { render(); return; }
      if (e.target.closest('[data-del]')) {
        const ok = await confirmDialog({
          title: 'Удалить заметку?',
          message: hl.note ? 'Выделенный фрагмент и комментарий будут удалены.' : 'Выделенный фрагмент будет удалён.',
          confirmLabel: 'Удалить',
          cancelLabel: 'Отмена',
          danger: true,
          theme: settings.theme,
        });
        if (!ok || handle.isClosed()) return;
        markRemoved('highlights', id);
        state.highlights = state.highlights.filter((h) => h.id !== id);
        applyHighlights(content, state.highlights, state.quotes);
        persistNow();
        render();
        toast('Удалено', { iconName: 'trash', duration: 1800 });
        return;
      }
      if (e.target.closest('[data-edit]')) {
        openHighlightEditor(id, {
          onClosed: () => { if (!handle.isClosed()) render(); },
        });
        return;
      }
      jumpToHighlight(hl);
      handle.close('jump');
    });
  }

  /* ---------- Панель выделения текста ---------- */

  let pendingSelection = null;
  let selTimer = null;
  let toolbarVisible = false;
  let suppressClickUntil = 0;

  function hideSelectionToolbar() {
    pendingSelection = null;
    if (!toolbarVisible) return;
    toolbarVisible = false;
    toolbar.hidden = true;
  }

  function showSelectionToolbar(range) {
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    const r = rects[0] || range.getBoundingClientRect();
    toolbar.hidden = false;
    toolbarVisible = true;
    const tw = toolbar.offsetWidth;
    const th = toolbar.offsetHeight;
    const margin = 8;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(margin, Math.min(window.innerWidth - tw - margin, left));
    let top = r.top - th - 14;
    let origin = 'center bottom';
    if (top < margin + 4) {
      top = Math.min(window.innerHeight - th - margin, r.bottom + 14);
      origin = 'center top';
    }
    toolbar.style.left = Math.round(left) + 'px';
    toolbar.style.top = Math.round(top) + 'px';
    toolbar.style.transformOrigin = origin;
  }

  function evaluateSelection() {
    if (destroyed) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) { hideSelectionToolbar(); return; }
    const range = sel.getRangeAt(0);
    if (!content.contains(range.commonAncestorContainer)) { hideSelectionToolbar(); return; }
    const anchor = selectionAnchor(range, content);
    if (!anchor) { hideSelectionToolbar(); return; }
    pendingSelection = anchor;
    showSelectionToolbar(range);
  }

  function onSelectionChange() {
    if (!restored || destroyed) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(evaluateSelection, 110);
  }

  function createHighlightFromSelection(anchor, color) {
    const hl = {
      id: uid(),
      color,
      start: anchor.start,
      end: anchor.end,
      text: anchor.text,
      note: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.highlights.push(hl);
    applyHighlights(content, state.highlights, state.quotes);
    persistNow();
    return hl;
  }

  function createQuoteFromSelection(anchor, color = QUOTE_DEFAULT_COLOR) {
    const quote = {
      id: uid(),
      color: HL_COLORS.includes(color) ? color : QUOTE_DEFAULT_COLOR,
      start: anchor.start,
      end: anchor.end,
      text: anchor.text,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.quotes.push(quote);
    applyHighlights(content, state.highlights, state.quotes);
    persistNow();
    return quote;
  }

  toolbar.addEventListener('pointerdown', (e) => { e.preventDefault(); });
  toolbar.addEventListener('mousedown', (e) => { e.preventDefault(); });
  toolbar.addEventListener('click', (e) => {
    const sw = e.target.closest('.sel-swatch');
    const quoteBtn = e.target.closest('[data-quote]');
    const noteBtn = e.target.closest('[data-note]');
    if (!sw && !quoteBtn && !noteBtn) return;
    e.preventDefault();
    e.stopPropagation();
    if (!pendingSelection) return;
    const anchor = pendingSelection;
    pendingSelection = null;
    hideSelectionToolbar();
    suppressClickUntil = Date.now() + 600;
    clearNativeSelection();
    if (quoteBtn) {
      createQuoteFromSelection(anchor);
      toast('Цитата сохранена', { iconName: 'quote', duration: 2000 });
      return;
    }
    const color = sw ? sw.dataset.color : 'yellow';
    const hl = createHighlightFromSelection(anchor, color);
    openHighlightEditor(hl.id, { focusNote: true });
  });

  /* ---------- Настройки ---------- */

  let settingsSheetHandle = null;

  function openSettingsSheet() {
    const body = document.createElement('div');
    body.innerHTML = `
      <div class="set-preview" id="setPreview">Так будет выглядеть текст книги, когда вы вернётесь к чтению.</div>
      <div class="set-group">
        <p class="set-label">Тема</p>
        <div class="themes" role="group" aria-label="Тема оформления">
          ${Object.entries(THEME_LABELS).map(([k, label]) => `<button type="button" class="theme-opt" data-theme-opt="${k}" aria-pressed="false"><span class="swatch sw-${k}">Аа</span><span>${label}</span></button>`).join('')}
        </div>
      </div>
      <div class="set-group">
        <p class="set-label">Шрифт</p>
        <div class="seg" role="group" aria-label="Шрифт">
          <button type="button" data-font="serif">С засечками</button>
          <button type="button" data-font="sans">Без засечек</button>
        </div>
      </div>
      <div class="set-group">
        <p class="set-label">Размер шрифта</p>
        <div class="stepper">
          <button type="button" class="step-btn" data-size="-1" aria-label="Уменьшить шрифт">${icon('minus')}</button>
          <span class="step-val" id="sizeVal" aria-live="polite"></span>
          <button type="button" class="step-btn" data-size="1" aria-label="Увеличить шрифт">${icon('plus')}</button>
        </div>
      </div>
      <div class="set-group">
        <p class="set-label">Межстрочный интервал</p>
        <div class="seg" role="group" aria-label="Межстрочный интервал">
          ${LINE_OPTIONS.map((o) => `<button type="button" data-lh="${o.v}">${o.l}</button>`).join('')}
        </div>
      </div>
      <div class="set-group">
        <p class="set-label">Смена страницы</p>
        <div class="seg" role="group" aria-label="Смена страницы">
          <button type="button" data-page-mode="scroll">Прокрутка</button>
          <button type="button" data-page-mode="slide">Сдвиг</button>
        </div>
      </div>
      <div class="set-group">
        <button type="button" class="switch-row" id="justifyToggle" role="switch" aria-checked="false">
          <span>Выравнивание по ширине<small>Ровный правый край строк, как в печатной книге</small></span>
          <span class="switch" aria-hidden="true"></span>
        </button>
      </div>`;
    const preview = body.querySelector('#setPreview');
    const sizeVal = body.querySelector('#sizeVal');
    const justifyToggle = body.querySelector('#justifyToggle');

    function syncControls() {
      body.querySelectorAll('[data-theme-opt]').forEach((b) => {
        const on = b.dataset.themeOpt === settings.theme;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      body.querySelectorAll('[data-font]').forEach((b) => {
        const on = b.dataset.font === settings.fontFamily;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      body.querySelectorAll('[data-lh]').forEach((b) => {
        const on = Math.abs(Number(b.dataset.lh) - settings.lineHeight) < 0.02;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      body.querySelectorAll('[data-page-mode]').forEach((b) => {
        const on = b.dataset.pageMode === (settings.pageMode || 'scroll');
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      body.querySelector('[data-size="-1"]').disabled = settings.fontSize <= FONT_SIZE_MIN;
      body.querySelector('[data-size="1"]').disabled = settings.fontSize >= FONT_SIZE_MAX;
      sizeVal.innerHTML = `${settings.fontSize}<small>px</small>`;
      justifyToggle.setAttribute('aria-checked', settings.justify ? 'true' : 'false');
      preview.style.fontFamily = settings.fontFamily === 'sans' ? 'var(--font-ui)' : 'var(--font-serif)';
      preview.style.fontSize = Math.min(22, Math.max(15, settings.fontSize - 2)) + 'px';
      preview.style.lineHeight = String(settings.lineHeight);
      preview.style.textAlign = settings.justify ? 'justify' : 'left';
    }

    function applyChange(mutator) {
      withAnchor(() => {
        mutator();
        saveSettings(settings);
        applyReaderSettings();
      });
      if (settingsSheetHandle) settingsSheetHandle.wrap.dataset.theme = settings.theme;
      syncControls();
    }

    body.addEventListener('click', (e) => {
      const themeBtn = e.target.closest('[data-theme-opt]');
      if (themeBtn) {
        const t = themeBtn.dataset.themeOpt;
        if (t !== settings.theme) applyChange(() => { settings.theme = t; });
        return;
      }
      const fontBtn = e.target.closest('[data-font]');
      if (fontBtn) {
        const f = fontBtn.dataset.font;
        if (f !== settings.fontFamily) applyChange(() => { settings.fontFamily = f; });
        return;
      }
      const lhBtn = e.target.closest('[data-lh]');
      if (lhBtn) {
        const v = Number(lhBtn.dataset.lh);
        if (Math.abs(v - settings.lineHeight) > 0.01) applyChange(() => { settings.lineHeight = v; });
        return;
      }
      const sizeBtn = e.target.closest('[data-size]');
      if (sizeBtn) {
        const next = Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, settings.fontSize + Number(sizeBtn.dataset.size)));
        if (next !== settings.fontSize) applyChange(() => { settings.fontSize = next; });
        return;
      }
      const pageBtn = e.target.closest('[data-page-mode]');
      if (pageBtn) {
        const mode = pageBtn.dataset.pageMode;
        if ((mode === 'scroll' || mode === 'slide') && mode !== settings.pageMode) {
          applyChange(() => { settings.pageMode = mode; });
        }
        return;
      }
      if (e.target.closest('#justifyToggle')) {
        applyChange(() => { settings.justify = !settings.justify; });
      }
    });

    syncControls();
    settingsSheetHandle = openSheet({
      title: 'Настройки чтения', theme: settings.theme, body, labelledBy: 'sheetTitleSettings',
      onClose: () => {
        settingsSheetHandle = null;
        if (destroyed) return;
        // После закрытия настроек возвращаем фокус в текст, чтобы стрелки и пробел снова листали книгу.
        setTimeout(() => {
          if (!destroyed && !hasOverlay() && scrollEl.isConnected) scrollEl.focus({ preventScroll: true });
        }, 360);
      },
    });
  }

  /* ---------- События ---------- */

  readerEl.addEventListener('click', (e) => {
    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    const act = actEl.dataset.act;
    if (act === 'back') { e.preventDefault(); goBack(); }
    else if (act === 'bookmark') toggleBookmark();
    else if (act === 'toc') openTocSheet();
    else if (act === 'bookmarks') openBookmarksSheet();
    else if (act === 'notes') openNotesSheet();
    else if (act === 'quotes') openQuotesSheet();
    else if (act === 'settings') openSettingsSheet();
  });

  content.addEventListener('click', (e) => {
    const mark = e.target.closest('mark.hl, mark.qt');
    if (mark) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = Date.now() + 450;
      if (mark.matches('mark.qt')) {
        const id = mark.dataset.qt;
        setActiveQuote(content, id);
        openQuoteSheet(id);
        return;
      }
      const id = mark.dataset.hl;
      setActiveHighlight(content, id);
      openHighlightEditor(id);
      return;
    }
    const jump = e.target.closest('a[data-jump]');
    if (jump) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = Date.now() + 450;
      if (jump.dataset.jump) jumpToId(jump.dataset.jump, { offset: 86, flash: true });
      return;
    }
    if (e.target.closest('a[href]')) {
      suppressClickUntil = Date.now() + 450; // внешняя ссылка откроется в новой вкладке
    }
  });

  content.addEventListener('error', (e) => {
    const t = e.target;
    if (t && t.tagName === 'IMG') t.remove();
  }, true);

  let slideTap = null;
  let suppressSlideClick = null;

  function slideEdgeAt(x) {
    const w = window.innerWidth || scrollEl.clientWidth || 0;
    if (!w) return 0;
    const zone = Math.max(44, Math.min(88, w * 0.18));
    if (x <= zone) return -1;
    if (x >= w - zone) return 1;
    return 0;
  }

  function canTapSlide() {
    if (!isSlide() || !restored || destroyed) return false;
    if (hasOverlay() || toolbarVisible) return false;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && String(sel).trim()) return false;
    return true;
  }

  function onSlidePointerDown(e) {
    if (e.pointerType !== 'touch' || e.isPrimary === false) return;
    slideTap = null;
    if (!canTapSlide()) return;
    const edge = slideEdgeAt(e.clientX);
    if (!edge) return;
    const target = e.target;
    if (target && target.closest && target.closest('a, mark.hl, mark.qt, button, input, textarea, select, [contenteditable="true"]')) return;
    slideTap = {
      id: e.pointerId, x: e.clientX, y: e.clientY, edge,
      left: scrollEl.scrollLeft, t: performance.now(),
    };
  }

  function onSlidePointerUp(e) {
    const tap = slideTap;
    if (!tap || tap.id !== e.pointerId) return;
    slideTap = null;
    if (!canTapSlide()) return;
    if (performance.now() - tap.t > 600) return;
    if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 14) return;
    if (Math.abs(scrollEl.scrollLeft - tap.left) > 4) return;
    const edge = slideEdgeAt(e.clientX) || tap.edge;
    if (!edge) return;
    // Подавляем только тот click, который браузер сгенерирует от этого же касания,
    // чтобы не мешать следующему тапу по центру (он должен скрывать/показывать панели).
    suppressSlideClick = { x: e.clientX, y: e.clientY, t: Date.now() };
    slideTurn(edge);
  }

  function onSlidePointerCancel(e) {
    if (slideTap && slideTap.id === e.pointerId) slideTap = null;
  }

  scrollEl.addEventListener('click', (e) => {
    const sup = suppressSlideClick;
    if (sup) {
      suppressSlideClick = null;
      if (Date.now() - sup.t < 900 && Math.abs(e.clientX - sup.x) <= 20 && Math.abs(e.clientY - sup.y) <= 20) return;
    }
    if (e.target.closest('a, mark.hl, mark.qt')) return;
    if (Date.now() < suppressClickUntil) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && String(sel).trim()) return;
    setChrome(!chromeOn);
  });
  scrollEl.addEventListener('pointerdown', onSlidePointerDown, { passive: true });
  window.addEventListener('pointerup', onSlidePointerUp, { passive: true });
  window.addEventListener('pointercancel', onSlidePointerCancel, { passive: true });

  let wheelAcc = 0;
  let wheelAt = 0;
  function onWheel(e) {
    if (!isSlide() || hasOverlay() || e.ctrlKey) return;
    // Горизонтальную прокрутку (трекпад, Shift+колесо) обрабатывает сам контейнер.
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || !e.deltaY) return;
    e.preventDefault();
    const now = Date.now();
    if (now - wheelAt > 220) wheelAcc = 0;
    wheelAt = now;
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) >= 30) {
      const dir = wheelAcc > 0 ? 1 : -1;
      wheelAcc = 0;
      slideTurn(dir);
    }
  }

  scrollEl.addEventListener('scroll', onScroll, { passive: true });
  scrollEl.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('resize', onResize);
  document.addEventListener('selectionchange', onSelectionChange);

  function onKeyDown(e) {
    if (e.defaultPrevented) return;
    if (isSlide() && !hasOverlay() && !toolbarVisible) {
      const target = e.target;
      const field = target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]');
      // Поля ввода не трогаем. Пробел на кнопке/ссылке оставляем для их активации,
      // а стрелки и PageUp/PageDown листают страницы, даже если фокус остался на кнопке.
      const activates = e.key === ' '
        && target && target.closest && target.closest('button, a[href], [role="button"], [role="switch"]');
      if (!field && !activates) {
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
          e.preventDefault();
          slideTurn(1);
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          slideTurn(-1);
          return;
        }
      }
    }
    if (e.key !== 'Escape') return;
    if (hasOverlay()) return; // листы и диалоги обрабатываются в ui.js
    if (toolbarVisible) { hideSelectionToolbar(); clearNativeSelection(); return; }
    if (!chromeOn) { setChrome(true); return; }
    goBack();
  }
  window.addEventListener('keydown', onKeyDown);

  function onVisibility() {
    if (document.visibilityState === 'hidden') persistNow();
  }
  function onPageHide() { persistNow(); }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  /* ---------- Первичная отрисовка ---------- */

  applyHighlights(content, state.highlights, state.quotes);
  recomputeLayout();
  scrollEl.focus({ preventScroll: true });

  async function waitForImages() {
    const imgs = Array.from(content.querySelectorAll('img'));
    if (!imgs.length) return;
    const each = imgs.map((img) => new Promise((resolve) => {
      if (img.complete) { resolve(); return; }
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    }));
    await Promise.race([Promise.all(each), new Promise((r) => setTimeout(r, 2500))]);
  }

  await waitForImages();
  if (destroyed || !readerEl.isConnected) return () => {};

  recomputeLayout();
  if (state.percent > 0) {
    if (isSlide()) {
      const max = slideMaxLeft();
      if (max > 0) {
        const maxCol = Math.max(0, (slidePages || 1) - 1);
        const col = Math.max(0, Math.min(maxCol, Math.round(state.percent * max / (slideStride || 1))));
        scrollEl.scrollLeft = pageLeft(col);
      }
    } else {
      const max = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (max > 0) scrollEl.scrollTop = state.percent * max;
    }
  }
  restored = true;
  updateView();
  scrollEl.focus({ preventScroll: true });

  /* ---------- Очистка ---------- */

  return function cleanup() {
    if (destroyed) return;
    persistNow();
    destroyed = true;
    clearTimeout(saveTimer);
    clearTimeout(selTimer);
    clearTimeout(snapTimer);
    if (scrollRaf) cancelAnimationFrame(scrollRaf);
    closeAllOverlays('route');
    document.removeEventListener('selectionchange', onSelectionChange);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onResize);
    scrollEl.removeEventListener('wheel', onWheel);
    scrollEl.removeEventListener('pointerdown', onSlidePointerDown);
    window.removeEventListener('pointerup', onSlidePointerUp);
    window.removeEventListener('pointercancel', onSlidePointerCancel);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    if (ro) ro.disconnect();
    clearNativeSelection();
    document.body.classList.remove('is-reader');
    document.title = 'Freadly — читалка книг';
  };
}
