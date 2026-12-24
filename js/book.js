// Единая точка чтения книги: FB2 (в том числе в ZIP) и EPUB.

import { readFb2, Fb2Error } from './fb2.js';
import { parseEpub, isEpubFile } from './epub.js';

export { Fb2Error };

/**
 * Читает файл книги и возвращает разобранную книгу и исходные байты.
 * @returns {Promise<{parsed: object, source: {data: ArrayBuffer|Uint8Array, name: string}}>}
 */
export async function readBook(buffer, fileName = '') {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (isEpubFile(u8, fileName)) {
    const parsed = await parseEpub(u8, fileName);
    return { parsed, source: { data: u8, name: fileName || 'book.epub' } };
  }
  // unzipFirstFb2 в fb2.js ожидает ArrayBuffer целиком
  const fb2Buffer = buffer instanceof Uint8Array ? u8.slice().buffer : buffer;
  return readFb2(fb2Buffer, fileName);
}

/** Разбирает сохранённые байты книги (используется читалкой и проверкой заметок). */
export async function parseBook(buffer, fileName = '') {
  return (await readBook(buffer, fileName)).parsed;
}
