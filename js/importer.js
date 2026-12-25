// Импорт книг FB2 и EPUB в библиотеку (файлы, ZIP-архивы, демо-книга)

import { readBook } from './book.js';
import { listBooks, addBook, requestPersistence } from './db.js';
import { uid } from './ui.js';

async function sha256(buffer) {
  try {
    if (crypto && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* без crypto.subtle обойдёмся простым хешем */ }
  // Резервный вариант, если Web Crypto недоступен (например, http без localhost)
  const u8 = new Uint8Array(buffer);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < u8.length; i++) {
    h1 = Math.imul(h1 ^ u8[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 + u8[i] + (i & 255), 0x85ebca6b) >>> 0;
  }
  return 'fnv-' + u8.length.toString(16) + '-' + h1.toString(16) + h2.toString(16);
}

function friendlyError(err) {
  if (err && err.name === 'Fb2Error') return err.message;
  if (err && (err.name === 'QuotaExceededError' || /quota/i.test(String(err.message || '')))) {
    return 'Недостаточно места на устройстве для этой книги.';
  }
  if (err && /IndexedDB|открыть хранилище/i.test(String(err.message || ''))) {
    return 'Хранилище браузера недоступно (например, в режиме инкогнито).';
  }
  return 'Не удалось прочитать файл. Возможно, он повреждён.';
}

export async function analyzeBookBuffer(buffer, fileName) {
  const { parsed, source } = await readBook(buffer, fileName);
  const hash = await sha256(source.data);
  const now = Date.now();
  const m = parsed.meta;
  const fields = {
    title: m.title,
    authors: m.authors || [],
    series: m.series || '',
    genres: m.genres || [],
    lang: m.lang || '',
    annotation: m.annotation || '',
    coverBlob: m.coverBlob || null,
    fileName: source.name || fileName,
    fileSize: source.data.byteLength,
    hash,
    encoding: m.encoding || '',
    blocks: parsed.stats.blocks,
    chars: parsed.stats.chars,
  };
  return { parsed, source, hash, meta: m, fields, now };
}

async function addFromBuffer(buffer, fileName, existingHashes) {
  const info = await analyzeBookBuffer(buffer, fileName);
  if (existingHashes.has(info.hash)) return { status: 'duplicate', name: fileName };
  const book = {
    id: uid(),
    ...info.fields,
    addedAt: info.now,
    lastOpenedAt: 0,
  };
  await addBook(book, info.source.data);
  return { status: 'added', book };
}

/**
 * Импортирует выбранные пользователем файлы.
 * @param {File[]} files
 * @returns {Promise<{added: object[], duplicates: string[], errors: {name: string, message: string}[]}>}
 */
export async function importFiles(files, onProgress = null) {
  const existing = new Set((await listBooks()).map((b) => b.hash).filter(Boolean));
  const result = { added: [], duplicates: [], errors: [] };
  let index = 0;
  for (const file of files) {
    index++;
    if (onProgress) onProgress(index, files.length, file.name);
    try {
      const buffer = await file.arrayBuffer();
      const res = await addFromBuffer(buffer, file.name || 'book', existing);
      if (res.status === 'added') {
        result.added.push(res.book);
        existing.add(res.book.hash);
      } else {
        result.duplicates.push(file.name || 'Файл');
      }
    } catch (err) {
      console.warn('Импорт не удался:', file.name, err);
      result.errors.push({ name: file.name || 'Файл', message: friendlyError(err) });
    }
  }
  if (result.added.length) requestPersistence();
  return result;
}

/** Загружает встроенную демо-книгу. Возвращает {status:'added'|'duplicate', book?}. */
export async function importSample(url = 'assets/sample.fb2') {
  const existing = new Set((await listBooks()).map((b) => b.hash).filter(Boolean));
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('Не удалось загрузить пример книги. Проверьте соединение.');
  }
  if (!res.ok) throw new Error('Не удалось загрузить пример книги.');
  const buffer = await res.arrayBuffer();
  const out = await addFromBuffer(buffer, 'Маяк на краю карты.fb2', existing);
  if (out.status === 'added') requestPersistence();
  return out;
}

export function summarizeImport(result) {
  const parts = [];
  if (result.added.length) {
    parts.push(`Добавлено ${result.added.length}`);
  }
  if (result.duplicates.length) {
    parts.push(`уже в библиотеке: ${result.duplicates.length}`);
  }
  if (result.errors.length) {
    parts.push(`не удалось открыть: ${result.errors.length}`);
  }
  return parts.join(' · ');
}
