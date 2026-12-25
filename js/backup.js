// Экспорт и импорт заметок, выделений и закладок в JSON-файл.
// Формат: { app: 'stranica', kind: 'stranica-notes', version: 1, exportedAt, books: [...] }
// Книги в файл не входят: записи привязываются к книге по SHA-256 файла FB2,
// а если хеш не совпал — по названию и авторам с проверкой текста выделения.

import { listBooks, listStates, saveState, getBookFile } from './db.js';
import { parseBook } from './book.js';
import { HL_COLORS } from './highlights.js';
import { uid } from './ui.js';
import { isNativeApp } from './platform.js';

export const NOTES_BACKUP_KIND = 'stranica-notes';
export const NOTES_BACKUP_VERSION = 1;

const MAX_BOOKS = 10000;
const MAX_ITEMS_PER_TYPE = 100000;
const MAX_HIGHLIGHT_BLOCKS = 200; // выделение через большее число блоков нереально
const MAX_LISTED_MISSING = 50;

/* ---------- Санитизация и проверка данных ---------- */

function normSpace(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function textField(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function intField(v) {
  return Number.isInteger(v) && v >= 0 ? v : null;
}

function numField(v, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export function cleanBookmark(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const block = intField(raw.block);
  if (block === null) return null;
  const createdAt = numField(raw.createdAt, 0);
  return {
    block,
    percent: clamp01(numField(raw.percent, 0)),
    chapter: textField(raw.chapter, 300).trim(),
    snippet: textField(raw.snippet, 400).trim(),
    createdAt: createdAt > 0 ? createdAt : Date.now(),
  };
}

function cleanPoint(p) {
  if (!p || typeof p !== 'object') return null;
  const b = intField(p.b);
  const o = intField(p.o);
  return b === null || o === null ? null : { b, o };
}

export function cleanHighlight(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const start = cleanPoint(raw.start);
  const end = cleanPoint(raw.end);
  if (!start || !end) return null;
  if (!(start.b < end.b || (start.b === end.b && start.o < end.o))) return null;
  if (end.b - start.b > MAX_HIGHLIGHT_BLOCKS) return null;
  if (!HL_COLORS.includes(raw.color)) return null;
  const text = textField(raw.text, 6000).trim();
  if (!text) return null;
  const note = textField(raw.note, 4000).trim();
  const createdAt = numField(raw.createdAt, 0);
  const updatedAt = numField(raw.updatedAt, 0);
  return {
    color: raw.color,
    start,
    end,
    text,
    note,
    createdAt: createdAt > 0 ? createdAt : Date.now(),
    updatedAt: updatedAt > 0 ? updatedAt : (createdAt > 0 ? createdAt : Date.now()),
  };
}

export function cleanQuote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const start = cleanPoint(raw.start);
  const end = cleanPoint(raw.end);
  if (!start || !end) return null;
  if (!(start.b < end.b || (start.b === end.b && start.o < end.o))) return null;
  if (end.b - start.b > MAX_HIGHLIGHT_BLOCKS) return null;
  if (!HL_COLORS.includes(raw.color)) return null;
  const text = textField(raw.text, 6000).trim();
  if (!text) return null;
  const createdAt = numField(raw.createdAt, 0);
  const updatedAt = numField(raw.updatedAt, 0);
  return {
    color: raw.color,
    start,
    end,
    text,
    createdAt: createdAt > 0 ? createdAt : Date.now(),
    updatedAt: updatedAt > 0 ? updatedAt : (createdAt > 0 ? createdAt : Date.now()),
  };
}

/* ---------- Экспорт ---------- */

/** Собирает данные всех книг, у которых есть заметки/выделения, цитаты или закладки. */
export async function collectNotesBackup() {
  const [books, states] = await Promise.all([listBooks(), listStates()]);
  const stateByBook = new Map(states.map((s) => [s.bookId, s]));
  const stats = { books: 0, bookmarks: 0, highlights: 0, notes: 0, quotes: 0 };
  const entries = [];

  for (const book of books) {
    const st = stateByBook.get(book.id);
    if (!st) continue;
    const bookmarks = (Array.isArray(st.bookmarks) ? st.bookmarks : [])
      .map(cleanBookmark).filter(Boolean).slice(0, MAX_ITEMS_PER_TYPE);
    const highlights = (Array.isArray(st.highlights) ? st.highlights : [])
      .map(cleanHighlight).filter(Boolean).slice(0, MAX_ITEMS_PER_TYPE);
    const quotes = (Array.isArray(st.quotes) ? st.quotes : [])
      .map(cleanQuote).filter(Boolean).slice(0, MAX_ITEMS_PER_TYPE);
    if (!bookmarks.length && !highlights.length && !quotes.length) continue;

    entries.push({
      title: String(book.title || ''),
      authors: Array.isArray(book.authors) ? book.authors.map(String) : [],
      hash: String(book.hash || ''),
      fileName: String(book.fileName || ''),
      bookmarks,
      highlights,
      quotes,
    });
    stats.books++;
    stats.bookmarks += bookmarks.length;
    stats.highlights += highlights.length;
    stats.notes += highlights.filter((h) => h.note).length;
    stats.quotes += quotes.length;
  }

  return {
    data: {
      app: 'stranica',
      kind: NOTES_BACKUP_KIND,
      version: NOTES_BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      books: entries,
    },
    stats,
  };
}

export function notesBackupFileName(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `freadly-zametki-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}.json`;
}

let nativeBridgePromise = null;

async function getNativeBridge() {
  if (!isNativeApp()) return null;
  if (window.StranicaNative) return window.StranicaNative;
  if (!nativeBridgePromise) {
    nativeBridgePromise = import('./native-bridge.js')
      .then(() => window.StranicaNative || null)
      .catch((err) => {
        console.warn('Нативный мост не загружен:', err);
        return null;
      });
  }
  return nativeBridgePromise;
}

/**
 * Сохраняет JSON в файл. В браузере — скачивание, в Android-приложении — запись
 * во временную папку и системное меню «Поделиться» (сохранить в «Файлы», Drive и т.п.).
 * @returns {Promise<{mode: 'native'|'download', canceled: boolean}>}
 */
export async function saveNotesBackup(fileName, data) {
  const text = JSON.stringify(data, null, 2);

  if (isNativeApp()) {
    const bridge = await getNativeBridge();
    if (!bridge || typeof bridge.saveTextFile !== 'function') {
      throw new Error('Нативный модуль сохранения файлов недоступен.');
    }
    const res = await bridge.saveTextFile(fileName, text);
    return { mode: 'native', canceled: !!(res && res.canceled) };
  }

  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return { mode: 'download', canceled: false };
}

/* ---------- Импорт ---------- */

export function parseNotesBackupText(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('Не удалось прочитать файл: это не JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.kind !== NOTES_BACKUP_KIND) {
    throw new Error('Это не файл заметок и закладок Freadly.');
  }
  const version = Number(data.version);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error('Неизвестная версия файла заметок.');
  }
  if (version > NOTES_BACKUP_VERSION) {
    throw new Error('Файл создан более новой версией приложения. Обновите Freadly и повторите импорт.');
  }
  if (!Array.isArray(data.books)) {
    throw new Error('В файле нет списка книг с заметками.');
  }
  if (data.books.length > MAX_BOOKS) {
    throw new Error('Файл слишком большой для импорта.');
  }
  return data;
}

function normKey(title, authors) {
  const clean = (s) => normSpace(s).toLowerCase().replace(/ё/g, 'е');
  const t = clean(title);
  const a = (Array.isArray(authors) ? authors : []).map(clean).filter(Boolean).join(',');
  return `${t}|${a}`;
}

function anchorKey(h) {
  return `${h.start.b}:${h.start.o}-${h.end.b}:${h.end.o}`;
}

/** Тексты блоков книги (как в читалке) — для проверки якорей выделений. */
async function loadBlockTexts(book) {
  const bytes = await getBookFile(book.id);
  if (!bytes) return null;
  const parsed = await parseBook(bytes, book.fileName || book.title || '');
  const doc = new DOMParser().parseFromString(
    `<!doctype html><html><body>${parsed.html}</body></html>`, 'text/html',
  );
  return Array.from(doc.querySelectorAll('[data-b]')).map((el) => el.textContent || '');
}

function highlightFits(hl, blockTexts) {
  if (!Array.isArray(blockTexts) || !blockTexts.length) return false;
  const { start, end } = hl;
  if (start.b >= blockTexts.length || end.b >= blockTexts.length) return false;
  let raw = '';
  for (let b = start.b; b <= end.b; b++) {
    const full = blockTexts[b] || '';
    const s = b === start.b ? start.o : 0;
    const e = b === end.b ? end.o : full.length;
    if (s < 0 || e < s || e > full.length) return false;
    raw += full.slice(s, e);
  }
  // Пробелы не сравниваем: переносы между блоками и внутри текста могут отличаться,
  // а позиционные смещения выше уже проверены по границам блоков.
  const squash = (s) => String(s).replace(/\s+/g, '');
  const a = squash(raw);
  return a.length > 0 && a === squash(hl.text);
}

function countFitting(highlights, blockTexts) {
  if (!Array.isArray(blockTexts)) return -1;
  let n = 0;
  for (const hl of highlights) if (highlightFits(hl, blockTexts)) n++;
  return n;
}

/** Проверяет, что закладка указывает на существующий блок и её фрагмент совпадает с текстом. */
function bookmarkFits(bm, blockTexts) {
  if (!Array.isArray(blockTexts) || !blockTexts.length) return true;
  if (bm.block >= blockTexts.length) return false;
  const snippet = normSpace(bm.snippet);
  if (!snippet) return true;
  // В читалке подпись — первые 140 символов блока (в файле они уже обрезаны по краям).
  const piece = (i) => normSpace(blockTexts[i] || '').slice(0, 140).trim();
  if (snippet === piece(bm.block)) return true;
  // Для короткого блока или заголовка подпись берётся из следующего абзаца.
  for (let i = bm.block + 1; i < blockTexts.length; i++) {
    const t = normSpace(blockTexts[i] || '');
    if (t.length >= 25) return snippet === t.slice(0, 140).trim();
  }
  return false;
}

/**
 * Добавляет записи из разобранного файла к существующим (без дублей).
 * @param {object} data — результат parseNotesBackupText
 */
export async function importNotesData(data) {
  const [books, states] = await Promise.all([listBooks(), listStates()]);

  const byHash = new Map();
  const byTitle = new Map();
  for (const b of books) {
    if (b.hash) byHash.set(String(b.hash).toLowerCase(), b);
    const key = normKey(b.title, b.authors);
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(b);
  }

  const result = {
    booksMatched: 0,
    booksTouched: 0,
    missing: [],
    bookmarksAdded: 0,
    bookmarksExisting: 0,
    bookmarksMismatch: 0,
    highlightsAdded: 0,
    highlightsExisting: 0,
    highlightsMismatch: 0,
    quotesAdded: 0,
    quotesExisting: 0,
    quotesMismatch: 0,
    invalidItems: 0,
    notesAdded: 0,
  };

  const statesByBook = new Map(states.map((s) => [s.bookId, s]));
  const dirtyBooks = new Set();
  const dictionaries = new Map();
  const blockTextsFor = async (book) => {
    if (!dictionaries.has(book.id)) {
      let texts = null;
      try {
        texts = await loadBlockTexts(book);
      } catch (err) {
        console.warn('Не удалось разобрать книгу для проверки заметок:', book.title, err);
      }
      dictionaries.set(book.id, texts);
    }
    return dictionaries.get(book.id);
  };

  for (const entry of data.books) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      result.invalidItems++;
      continue;
    }
    const rawBookmarks = Array.isArray(entry.bookmarks) ? entry.bookmarks : [];
    const rawHighlights = Array.isArray(entry.highlights) ? entry.highlights : [];
    const rawQuotes = Array.isArray(entry.quotes) ? entry.quotes : [];
    if (
      rawBookmarks.length > MAX_ITEMS_PER_TYPE
      || rawHighlights.length > MAX_ITEMS_PER_TYPE
      || rawQuotes.length > MAX_ITEMS_PER_TYPE
    ) {
      throw new Error('Файл слишком большой для импорта.');
    }
    if (!rawBookmarks.length && !rawHighlights.length && !rawQuotes.length) continue;

    const bookmarks = [];
    for (const raw of rawBookmarks) {
      const c = cleanBookmark(raw);
      if (c) bookmarks.push(c); else result.invalidItems++;
    }
    const highlights = [];
    for (const raw of rawHighlights) {
      const c = cleanHighlight(raw);
      if (c) highlights.push(c); else result.invalidItems++;
    }
    const quotes = [];
    for (const raw of rawQuotes) {
      const c = cleanQuote(raw);
      if (c) quotes.push(c); else result.invalidItems++;
    }
    if (!bookmarks.length && !highlights.length && !quotes.length) continue;

    const hash = typeof entry.hash === 'string' ? entry.hash.toLowerCase() : '';
    let candidates = [];
    if (hash && byHash.has(hash)) candidates = [byHash.get(hash)];
    else candidates = (byTitle.get(normKey(entry.title, entry.authors)) || []).slice(0, 5);

    if (!candidates.length) {
      const title = normSpace(entry.title) || 'Без названия';
      const key = normKey(entry.title, entry.authors);
      let item = result.missing.find((m) => m.key === key);
      if (!item) {
        item = {
          key,
          title,
          authors: Array.isArray(entry.authors) ? entry.authors.map(String).filter(Boolean) : [],
          bookmarks: 0,
          highlights: 0,
          quotes: 0,
        };
        result.missing.push(item);
      }
      item.bookmarks += bookmarks.length;
      item.highlights += highlights.length;
      item.quotes += quotes.length;
      continue;
    }

    // Если совпадение только по названию (хеш не совпал) и книг несколько,
    // выбираем ту, к тексту которой подходит больше выделений и цитат.
    let book = candidates[0];
    if (candidates.length > 1 && (highlights.length || quotes.length)) {
      let bestScore = -1;
      for (const cand of candidates) {
        const texts = await blockTextsFor(cand);
        const score = countFitting([...highlights, ...quotes], texts);
        if (score > bestScore) { bestScore = score; book = cand; }
      }
    }

    result.booksMatched++;
    let state = statesByBook.get(book.id);
    if (!state) {
      state = { bookId: book.id, percent: 0, block: 0, chapter: '', bookmarks: [], highlights: [], quotes: [] };
      statesByBook.set(book.id, state);
    }
    if (!Array.isArray(state.bookmarks)) state.bookmarks = [];
    if (!Array.isArray(state.highlights)) state.highlights = [];
    if (!Array.isArray(state.quotes)) state.quotes = [];
    let touched = false;

    // Закладки: в книге не может быть двух закладок на один блок.
    const existingBlocks = new Set();
    for (const b of state.bookmarks) {
      const n = b && Number.isInteger(b.block) ? b.block : null;
      if (n !== null) existingBlocks.add(n);
    }
    if (bookmarks.length) {
      const blockTexts = await blockTextsFor(book);
      for (const bm of bookmarks) {
        if (!bookmarkFits(bm, blockTexts)) { result.bookmarksMismatch++; continue; }
        if (existingBlocks.has(bm.block)) { result.bookmarksExisting++; continue; }
        state.bookmarks.push({ id: uid(), ...bm });
        existingBlocks.add(bm.block);
        result.bookmarksAdded++;
        touched = true;
      }
    }

    // Заметки и выделения: проверяем, что якорь действительно указывает на этот текст.
    if (highlights.length) {
      const blockTexts = await blockTextsFor(book);
      const existingAnchors = new Set();
      for (const h of state.highlights) {
        if (h && h.start && h.end && Number.isInteger(h.start.b) && Number.isInteger(h.end.b)) {
          existingAnchors.add(anchorKey(h));
        }
      }
      for (const hl of highlights) {
        if (!highlightFits(hl, blockTexts)) { result.highlightsMismatch++; continue; }
        const key = anchorKey(hl);
        if (existingAnchors.has(key)) { result.highlightsExisting++; continue; }
        state.highlights.push({ id: uid(), ...hl });
        existingAnchors.add(key);
        result.highlightsAdded++;
        if (hl.note) result.notesAdded++;
        touched = true;
      }
    }

    // Цитаты: отдельная коллекция, но проверяем якоря так же, как у выделений.
    if (quotes.length) {
      const blockTexts = await blockTextsFor(book);
      const existingAnchors = new Set();
      for (const q of state.quotes) {
        if (q && q.start && q.end && Number.isInteger(q.start.b) && Number.isInteger(q.end.b)) {
          existingAnchors.add(anchorKey(q));
        }
      }
      for (const q of quotes) {
        if (!highlightFits(q, blockTexts)) { result.quotesMismatch++; continue; }
        const key = anchorKey(q);
        if (existingAnchors.has(key)) { result.quotesExisting++; continue; }
        state.quotes.push({ id: uid(), ...q });
        existingAnchors.add(key);
        result.quotesAdded++;
        touched = true;
      }
    }

    if (touched) {
      await saveState(state);
      dirtyBooks.add(book.id);
    }
  }

  result.booksTouched = dirtyBooks.size;
  if (result.missing.length > MAX_LISTED_MISSING) {
    result.missingTruncated = result.missing.length;
    result.missing = result.missing.slice(0, MAX_LISTED_MISSING);
  }
  return result;
}

/** Читает выбранный пользователем файл и импортирует записи. */
export async function importNotesFromFile(file) {
  if (!file) throw new Error('Файл не выбран.');
  if (file.size > 30 * 1024 * 1024) throw new Error('Файл слишком большой для импорта заметок.');
  const text = await file.text();
  const data = parseNotesBackupText(text);
  return importNotesData(data);
}
