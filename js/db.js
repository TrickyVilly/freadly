// Хранилище: IndexedDB (книги, исходные файлы, прогресс/закладки/заметки, полки)

const DB_NAME = 'stranica-db';
const DB_VERSION = 2;

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('Браузер не поддерживает IndexedDB'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('states')) db.createObjectStore('states', { keyPath: 'bookId' });
        if (!db.objectStoreNames.contains('shelves')) db.createObjectStore('shelves', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Не удалось открыть хранилище'));
      req.onblocked = () => reject(new Error('Хранилище занято другой вкладкой'));
    });
  }
  return dbPromise;
}

function reqPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Ошибка транзакции'));
    tx.onabort = () => reject(tx.error || new Error('Транзакция прервана'));
  });
}

export async function listBooks() {
  const db = await openDb();
  return reqPromise(db.transaction('books', 'readonly').objectStore('books').getAll());
}

/** Идентификаторы книг, файлы которых реально сохранены на устройстве. */
export async function listBookFileIds() {
  const db = await openDb();
  return reqPromise(db.transaction('files', 'readonly').objectStore('files').getAllKeys());
}

export async function listStates() {
  const db = await openDb();
  return reqPromise(db.transaction('states', 'readonly').objectStore('states').getAll());
}

export async function listShelves() {
  const db = await openDb();
  return reqPromise(db.transaction('shelves', 'readonly').objectStore('shelves').getAll());
}

export async function saveShelf(shelf) {
  const db = await openDb();
  const tx = db.transaction('shelves', 'readwrite');
  tx.objectStore('shelves').put(shelf);
  await txDone(tx);
}

/** Удаляет полку и убирает её из книг, не трогая сами книги и заметки. */
export async function deleteShelf(shelfId) {
  const db = await openDb();
  const tx = db.transaction(['shelves', 'books'], 'readwrite');
  tx.objectStore('shelves').delete(shelfId);
  const booksStore = tx.objectStore('books');
  const all = await reqPromise(booksStore.getAll());
  for (const book of all) {
    if (Array.isArray(book.shelfIds) && book.shelfIds.includes(shelfId)) {
      booksStore.put({ ...book, shelfIds: book.shelfIds.filter((id) => id !== shelfId) });
    }
  }
  await txDone(tx);
}

export async function getBook(id) {
  const db = await openDb();
  return reqPromise(db.transaction('books', 'readonly').objectStore('books').get(id));
}

export async function getBookFile(id) {
  const db = await openDb();
  const rec = await reqPromise(db.transaction('files', 'readonly').objectStore('files').get(id));
  return rec ? rec.data : null;
}

export async function addBook(book, sourceBytes) {
  const db = await openDb();
  const tx = db.transaction(['books', 'files'], 'readwrite');
  tx.objectStore('books').put(book);
  tx.objectStore('files').put({ id: book.id, data: sourceBytes });
  await txDone(tx);
}

export async function updateBook(id, patch) {
  const db = await openDb();
  const tx = db.transaction('books', 'readwrite');
  const store = tx.objectStore('books');
  const cur = await reqPromise(store.get(id));
  if (cur) store.put({ ...cur, ...patch });
  await txDone(tx);
}

/** Сохраняет только запись книги (без файла) — для облачных книг до загрузки. */
export async function putBook(book) {
  const db = await openDb();
  const tx = db.transaction('books', 'readwrite');
  tx.objectStore('books').put(book);
  await txDone(tx);
}

/** Сохраняет байты книги в хранилище files, не меняя запись books. */
export async function putBookFile(id, data) {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').put({ id, data });
  await txDone(tx);
}

/** Убирает с устройства только файл книги и обновляет запись (например, «оставить только в облаке»). */
export async function clearBookFile(id, cloud) {
  const db = await openDb();
  const tx = db.transaction(['books', 'files'], 'readwrite');
  tx.objectStore('files').delete(id);
  const store = tx.objectStore('books');
  const cur = await reqPromise(store.get(id));
  if (cur) store.put({ ...cur, cloud });
  await txDone(tx);
}

export async function deleteBook(id) {
  const db = await openDb();
  const tx = db.transaction(['books', 'files', 'states'], 'readwrite');
  tx.objectStore('books').delete(id);
  tx.objectStore('files').delete(id);
  tx.objectStore('states').delete(id);
  await txDone(tx);
}

export async function getState(bookId) {
  const db = await openDb();
  return reqPromise(db.transaction('states', 'readonly').objectStore('states').get(bookId));
}

export async function saveState(state) {
  const db = await openDb();
  const tx = db.transaction('states', 'readwrite');
  tx.objectStore('states').put({ ...state, updatedAt: Date.now() });
  await txDone(tx);
}

export async function estimateUsage() {
  try {
    if (navigator.storage && navigator.storage.estimate) return await navigator.storage.estimate();
  } catch { /* не поддерживается */ }
  return null;
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch { /* не поддерживается */ }
  return false;
}
