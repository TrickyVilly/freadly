// Облако (только Android-приложение): Яндекс Диск по WebDAV.
// Книги читаются из выбранной папки на Диске, а прогресс, заметки, цитаты, закладки
// и полки синхронизируются через один JSON-файл в папке синхронизации (/Freadly).

import {
  listBooks, listStates, listShelves, saveState, updateBook, putBook, putBookFile, deleteBook,
  saveShelf, deleteShelf, getBook, clearBookFile,
} from './db.js';
import { analyzeBookBuffer } from './importer.js';
import { cleanBookmark, cleanHighlight, cleanQuote } from './backup.js';
import { isNativeApp } from './platform.js';
import { uid } from './ui.js';

const CONFIG_KEY = 'stranica.cloud.v1';
const META_KEY = 'stranica.cloud.meta.v1';
const SYNC_FILE = 'freadly-sync.json';
const DEFAULT_SERVER = 'https://webdav.yandex.ru';
const DEFAULT_SYNC_DIR = '/Freadly';
const SYNC_KIND = 'freadly-sync';
const SYNC_VERSION = 1;
const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?>'
  + '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/>'
  + '<d:getlastmodified/><d:getetag/><d:getcontenttype/><d:displayname/></d:prop></d:propfind>';
const TOMBSTONE_MAX_AGE = 365 * 24 * 60 * 60 * 1000;
const MAX_SYNC_BOOKS = 5000;
const MAX_ITEMS = 20000;
const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_FOLDERS = 300;
const MAX_REMOTE_BOOKS = 2000;
const MARK_TYPES = ['bookmarks', 'highlights', 'quotes'];

export class CloudError extends Error {
  constructor(message, code = '') {
    super(message);
    this.name = 'CloudError';
    this.code = code;
  }
}

/* ---------- Кодировки и пути ---------- */

function base64FromBytes(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToArrayBuffer(b64) {
  const bin = atob(String(b64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function normalizeFolderPath(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  s = s.replace(/\\/g, '/');
  if (!s.startsWith('/')) s = '/' + s;
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}

function normalizeServer(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return DEFAULT_SERVER;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new CloudError('Некорректный адрес WebDAV.');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new CloudError('Адрес WebDAV должен начинаться с https://');
  }
  if (u.username || u.password) throw new CloudError('Логин и пароль укажите в отдельных полях.');
  return u.origin + u.pathname.replace(/\/+$/, '');
}

function encodePath(path) {
  const parts = String(path || '/').split('/');
  return parts.map((seg, i) => (i === 0 ? '' : encodeURIComponent(seg))).join('/') || '/';
}

function buildUrl(server, path, trailingSlash = false) {
  const base = normalizeServer(server);
  let p = path || '/';
  if (!p.startsWith('/')) p = '/' + p;
  if (p === '/') return base + '/';
  let url = base + encodePath(p);
  if (trailingSlash && !url.endsWith('/')) url += '/';
  return url;
}

function nameFromPath(p) {
  if (!p || p === '/') return '/';
  const parts = p.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

function titleFromFileName(name) {
  return String(name || '')
    .replace(/\.(fb2\.zip|zip|fb2|epub)$/i, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || String(name || 'Книга');
}

function isBookFile(name) {
  return /\.(fb2|epub|zip)$/i.test(String(name || ''));
}

const META_RETRY_MS = 6 * 60 * 60 * 1000;

function cloudSignature(cloud) {
  return `${(cloud && cloud.etag) || ''}|${Number(cloud && cloud.size) || 0}|${(cloud && cloud.modified) || ''}`;
}

/** Нужно ли подтянуть название, автора и обложку облачной книги, не сохраняя её файл на устройстве. */
function needsCloudMetadata(book) {
  const c = book && book.cloud;
  if (!c || !c.path) return false;
  // Скачанные книги уже имеют сведения и обложку; обновление придёт при открытии.
  if (c.downloadedAt) return false;
  const sig = cloudSignature(c);
  if (c.metaAt) return c.metaSig !== sig;
  // Книги, скачанные до появления фоновой загрузки сведений, уже имеют название, автора и обложку.
  if (c.metaFailedKey === sig && Number(c.metaFailedAt) > 0 && Date.now() - Number(c.metaFailedAt) < META_RETRY_MS) return false;
  return true;
}

/* ---------- Настройки и метаданные (только на устройстве) ---------- */

export function loadCloudConfig() {
  const cfg = {
    server: DEFAULT_SERVER, login: '', password: '', bookFolder: '', syncDir: DEFAULT_SYNC_DIR,
    lastSyncAt: 0, lastSyncError: '',
  };
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (typeof raw.server === 'string' && raw.server) cfg.server = raw.server;
      if (typeof raw.login === 'string') cfg.login = raw.login;
      if (typeof raw.password === 'string') cfg.password = raw.password;
      if (typeof raw.bookFolder === 'string') cfg.bookFolder = normalizeFolderPath(raw.bookFolder);
      if (typeof raw.syncDir === 'string' && raw.syncDir) cfg.syncDir = normalizeFolderPath(raw.syncDir) || DEFAULT_SYNC_DIR;
      if (Number.isFinite(raw.lastSyncAt)) cfg.lastSyncAt = raw.lastSyncAt;
      if (typeof raw.lastSyncError === 'string') cfg.lastSyncError = raw.lastSyncError;
    }
  } catch { /* повреждённые настройки — значения по умолчанию */ }
  return cfg;
}

function saveCloudConfig(cfg) {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      server: cfg.server, login: cfg.login, password: cfg.password, bookFolder: cfg.bookFolder || '',
      syncDir: cfg.syncDir || DEFAULT_SYNC_DIR, lastSyncAt: cfg.lastSyncAt || 0, lastSyncError: cfg.lastSyncError || '',
    }));
  } catch { /* ignore */ }
}

export function updateCloudConfig(patch) {
  const cfg = { ...loadCloudConfig(), ...patch };
  saveCloudConfig(cfg);
  return cfg;
}

export function isCloudConfigured(cfg = loadCloudConfig()) {
  return !!(cfg && cfg.server && cfg.login && cfg.password);
}

export function cloudAvailable() {
  if (isNativeApp()) return true;
  try {
    return !!(typeof window !== 'undefined' && window.StranicaNative && typeof window.StranicaNative.webdav === 'function');
  } catch {
    return false;
  }
}

function clearCloudConfig() {
  try {
    localStorage.removeItem(CONFIG_KEY);
    localStorage.removeItem(META_KEY);
  } catch { /* ignore */ }
}

function loadMeta() {
  const meta = { deviceId: '', shelfDeleted: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(META_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (typeof raw.deviceId === 'string' && raw.deviceId) meta.deviceId = raw.deviceId;
      if (raw.shelfDeleted && typeof raw.shelfDeleted === 'object') {
        for (const [id, ts] of Object.entries(raw.shelfDeleted)) {
          if (typeof id === 'string' && id && Number.isFinite(ts) && ts > 0) meta.shelfDeleted[id] = ts;
        }
      }
    }
  } catch { /* ignore */ }
  if (!meta.deviceId) {
    meta.deviceId = uid();
    saveMeta(meta);
  }
  return meta;
}

function saveMeta(meta) {
  try {
    localStorage.setItem(META_KEY, JSON.stringify({ deviceId: meta.deviceId, shelfDeleted: meta.shelfDeleted || {} }));
  } catch { /* ignore */ }
}

/** Запоминает удаление полки, чтобы оно дошло до других устройств при синхронизации. */
export function recordShelfDeleted(shelfId) {
  if (!shelfId) return;
  const meta = loadMeta();
  meta.shelfDeleted[String(shelfId)] = Date.now();
  saveMeta(meta);
}

/* ---------- Транспорт WebDAV ---------- */

let bridgePromise = null;

async function getBridge() {
  if (typeof window !== 'undefined' && window.StranicaNative && typeof window.StranicaNative.webdav === 'function') {
    return window.StranicaNative;
  }
  if (!isNativeApp()) return null;
  if (!bridgePromise) {
    bridgePromise = import('./native-bridge.js')
      .then(() => (window.StranicaNative && typeof window.StranicaNative.webdav === 'function') ? window.StranicaNative : null)
      .catch((err) => {
        console.warn('Нативный мост не загружен:', err);
        return null;
      });
  }
  return bridgePromise;
}

async function rawRequest(cfg, method, path, {
  headers = {}, body = null, responseType = 'text', trailingSlash = false,
} = {}) {
  const url = buildUrl(cfg.server, path, trailingSlash);
  const auth = 'Basic ' + base64FromBytes(new TextEncoder().encode(`${cfg.login}:${cfg.password}`));
  const allHeaders = { Authorization: auth, ...headers };
  const bridge = await getBridge();
  if (bridge) {
    try {
      const res = await bridge.webdav({ url, method, headers: allHeaders, body, responseType });
      return {
        status: Number(res && res.status) || 0,
        headers: (res && res.headers) || {},
        body: res && res.body != null ? res.body : '',
      };
    } catch (err) {
      console.warn('WebDAV запрос не удался:', method, path, err);
      throw new CloudError('Нет связи с сервером WebDAV. Проверьте интернет и адрес сервера.', 'network');
    }
  }
  // Запасной путь для браузера и тестов (в Android используется нативный мост).
  let res;
  try {
    res = await fetch(url, { method, headers: allHeaders, body: body == null ? undefined : body });
  } catch {
    throw new CloudError('Нет связи с сервером WebDAV. Проверьте интернет и адрес сервера.', 'network');
  }
  const out = { status: res.status, headers: {} };
  res.headers.forEach((v, k) => { out.headers[k.toLowerCase()] = v; });
  if (method === 'HEAD') out.body = '';
  else if (responseType === 'base64') out.body = base64FromBytes(new Uint8Array(await res.arrayBuffer()));
  else out.body = await res.text();
  return out;
}

function statusError(status, notFoundMessage = '') {
  if (status === 401) return new CloudError('Неверный логин или пароль приложения.', 'auth');
  if (status === 403) return new CloudError('Доступ к Яндекс Диску запрещён. Проверьте пароль приложения и права доступа.', 'forbidden');
  if (status === 404) return new CloudError(notFoundMessage || 'Ресурс не найден на Диске.', 'notfound');
  if (status === 409) return new CloudError('Папка не найдена на Диске.', 'conflict');
  if (status === 423) return new CloudError('Яндекс Диск временно недоступен для записи. Попробуйте позже.', 'locked');
  if (status === 429) return new CloudError('Слишком много запросов к Яндекс Диску. Попробуйте через минуту.', 'rate');
  if (status === 507) return new CloudError('На Яндекс Диске закончилось место.', 'quota');
  if (status >= 500) return new CloudError('Сервер Яндекс Диска временно недоступен. Попробуйте позже.', 'server');
  return new CloudError(`Сервер WebDAV ответил ошибкой ${status}.`, 'http');
}

export function cloudErrorMessage(err) {
  if (err && err.name === 'CloudError') return err.message;
  return 'Не удалось связаться с Яндекс Диском. Проверьте интернет и настройки облака.';
}

/* ---------- Разбор PROPFIND ---------- */

function localName(el) {
  return String((el && (el.localName || el.nodeName)) || '').split(':').pop();
}

function childByLocal(el, name) {
  for (const c of Array.from(el.children || [])) {
    if (localName(c) === name) return c;
  }
  return null;
}

function parsePropfindXml(xml) {
  let doc;
  try {
    doc = new DOMParser().parseFromString(String(xml || ''), 'application/xml');
  } catch {
    throw new CloudError('Сервер WebDAV вернул некорректный ответ.', 'badxml');
  }
  if (!doc || doc.getElementsByTagName('parsererror').length) {
    throw new CloudError('Сервер WebDAV вернул некорректный ответ.', 'badxml');
  }
  const responses = Array.from(doc.getElementsByTagName('*')).filter((el) => localName(el) === 'response');
  return responses.map((resp) => {
    const children = Array.from(resp.children || []);
    const hrefEl = children.find((c) => localName(c) === 'href');
    const href = hrefEl ? hrefEl.textContent.trim() : '';
    const propstats = children.filter((c) => localName(c) === 'propstat');
    const props = {};
    let isDir = false;
    let ok = false;
    for (const ps of propstats) {
      const statusEl = childByLocal(ps, 'status');
      const status = statusEl ? statusEl.textContent : '';
      if (status && !/\s200\s/.test(' ' + status + ' ')) continue;
      const prop = childByLocal(ps, 'prop');
      if (!prop) continue;
      ok = true;
      for (const p of Array.from(prop.children || [])) {
        const name = localName(p);
        if (name === 'resourcetype') {
          if (Array.from(p.getElementsByTagName('*')).some((c) => localName(c) === 'collection')) isDir = true;
        } else if (!(name in props)) {
          props[name] = (p.textContent || '').trim();
        }
      }
    }
    if (!ok) {
      const all = Array.from(resp.getElementsByTagName('*'));
      const rt = all.find((c) => localName(c) === 'resourcetype');
      if (rt) isDir = Array.from(rt.getElementsByTagName('*')).some((c) => localName(c) === 'collection');
      for (const name of ['getcontentlength', 'getlastmodified', 'getetag', 'getcontenttype', 'displayname']) {
        const el = all.find((c) => localName(c) === name);
        if (el) props[name] = (el.textContent || '').trim();
      }
    }
    return { href, isDir, props };
  });
}

function hrefToPath(href, server) {
  let pathname = String(href || '');
  try {
    pathname = new URL(pathname, normalizeServer(server) + '/').pathname;
  } catch { /* оставляем как есть */ }
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch { /* оставляем как есть */ }
  let basePath = '';
  try {
    basePath = new URL(normalizeServer(server)).pathname.replace(/\/+$/, '');
  } catch { /* ignore */ }
  if (basePath && (decoded === basePath || decoded.startsWith(basePath + '/'))) {
    decoded = decoded.slice(basePath.length) || '/';
  }
  if (!decoded.startsWith('/')) decoded = '/' + decoded;
  decoded = decoded.replace(/\/{2,}/g, '/');
  if (decoded.length > 1) decoded = decoded.replace(/\/+$/, '');
  return decoded;
}

async function listWebDav(cfg, folderPath, { depth = '1' } = {}) {
  const path = normalizeFolderPath(folderPath) || '/';
  const res = await rawRequest(cfg, 'PROPFIND', path, {
    headers: { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
    trailingSlash: true,
  });
  if (res.status === 404) throw statusError(404, 'Папка не найдена на Диске.');
  if (res.status !== 207 && res.status !== 200) throw statusError(res.status);
  const entries = parsePropfindXml(res.body || '');
  const folders = [];
  const files = [];
  for (const item of entries) {
    if (!item.href) continue;
    const p = hrefToPath(item.href, cfg.server);
    if (p === path) continue;
    const name = nameFromPath(p);
    const etag = String(item.props.getetag || '').replace(/^W\//, '').replace(/^"|"$/g, '');
    if (item.isDir) {
      folders.push({ name, path: p });
    } else {
      files.push({
        name, path: p,
        size: Number(item.props.getcontentlength) || 0,
        etag,
        modified: String(item.props.getlastmodified || ''),
        mime: String(item.props.getcontenttype || ''),
      });
    }
  }
  return { path, folders, files };
}

/** Проверяет адрес, логин и пароль приложения, не сохраняя настройки. */
export async function testWebDavConnection({ server, login, password }) {
  const cfg = {
    server: normalizeServer(server),
    login: String(login ?? '').trim(),
    password: String(password ?? ''),
  };
  if (!cfg.login) throw new CloudError('Введите логин.');
  if (!cfg.password) throw new CloudError('Введите пароль приложения.');
  const res = await rawRequest(cfg, 'PROPFIND', '/', {
    headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body: PROPFIND_BODY,
    trailingSlash: true,
  });
  if (res.status !== 207 && res.status !== 200) throw statusError(res.status);
  return cfg;
}

/** Список подпапок внутри указанной папки (для выбора папки с книгами). */
export async function listWebDavFolders(path = '/') {
  const cfg = loadCloudConfig();
  const data = await listWebDav(cfg, path, { depth: '1' });
  return {
    path: data.path,
    folders: data.folders.slice().sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    booksHere: data.files.filter((f) => isBookFile(f.name)).length,
  };
}

/* ---------- Книги из папки на Диске ---------- */

async function scanBookFolder(cfg, onProgress = null) {
  const root = normalizeFolderPath(cfg.bookFolder) || '/';
  const syncDir = normalizeFolderPath(cfg.syncDir) || DEFAULT_SYNC_DIR;
  const out = [];
  const seen = new Set();
  let folders = 0;

  async function walk(path, depth) {
    if (depth > MAX_SCAN_DEPTH || folders >= MAX_SCAN_FOLDERS || out.length >= MAX_REMOTE_BOOKS) return;
    if (path === syncDir) return;
    folders++;
    if (typeof onProgress === 'function') onProgress({ stage: 'books', folders, books: out.length, path });
    const data = await listWebDav(cfg, path, { depth: '1' });
    for (const f of data.files) {
      if (!isBookFile(f.name) || seen.has(f.path)) continue;
      if (out.length >= MAX_REMOTE_BOOKS) break;
      seen.add(f.path);
      out.push(f);
    }
    for (const dir of data.folders) {
      if (!dir.name || dir.name.startsWith('.')) continue;
      await walk(dir.path, depth + 1);
    }
  }

  await walk(root, 0);
  return { root, files: out, folders };
}

async function syncCloudBooks(cfg) {
  const folder = normalizeFolderPath(cfg.bookFolder);
  if (!folder) return { skipped: true, changed: false, added: 0, removed: 0, updated: 0, remote: 0, folder: '' };
  const scan = await scanBookFolder(cfg);
  const remoteByPath = new Map(scan.files.map((f) => [f.path, f]));
  const books = await listBooks();
  const cloudBooks = books.filter((b) => b.cloud && typeof b.cloud.path === 'string' && b.cloud.path);
  const byPath = new Map(cloudBooks.map((b) => [b.cloud.path, b]));
  let added = 0;
  let removed = 0;
  let updated = 0;
  let changed = false;
  const now = Date.now();

  // Книги, пропавшие с Диска.
  for (const b of cloudBooks) {
    if (remoteByPath.has(b.cloud.path)) continue;
    if (b.cloud.downloadedAt) {
      // Скачанная книга остаётся в библиотеке как локальная.
      await updateBook(b.id, { cloud: null });
      updated++;
      changed = true;
    } else {
      await deleteBook(b.id);
      removed++;
      changed = true;
    }
  }

  // Новые и изменившиеся файлы.
  for (const r of scan.files) {
    const existing = byPath.get(r.path);
    if (!existing) {
      const book = {
        id: uid(),
        title: titleFromFileName(r.name),
        authors: [],
        fileName: r.name,
        fileSize: r.size || 0,
        addedAt: now,
        lastOpenedAt: 0,
        shelfIds: [],
        shelfIdsAt: 0,
        cloud: {
          path: r.path, etag: r.etag || '', modified: r.modified || '', size: r.size || 0, mime: r.mime || '',
        },
      };
      await putBook(book);
      added++;
      changed = true;
      continue;
    }
    const c = existing.cloud;
    const next = { etag: r.etag || '', modified: r.modified || '', size: r.size || 0, mime: r.mime || '' };
    const metaChanged = (c.etag || '') !== next.etag || (c.size || 0) !== next.size || (c.modified || '') !== next.modified;
    if (!metaChanged) continue;
    const downloaded = !!c.downloadedAt;
    const remoteChanged = downloaded && (
      (c.localEtag || '') !== next.etag || (c.localSize || 0) !== next.size || (c.localModified || '') !== next.modified
    );
    await updateBook(existing.id, {
      fileSize: next.size || existing.fileSize || 0,
      cloud: { ...c, ...next, remoteChanged: !!remoteChanged },
    });
    updated++;
    changed = true;
  }

  return { skipped: false, changed, added, removed, updated, remote: scan.files.length, folder: scan.root };
}

/** Скачивает (или обновляет) облачную книгу и сохраняет её в локальном хранилище. */
export async function resolveCloudBook(book, bytes, { onStatus } = {}) {
  const cloud = book && book.cloud;
  if (!cloud || !cloud.path) return { book, bytes };
  const hasBytes = !!bytes;
  if (hasBytes && !cloud.remoteChanged) return { book, bytes };
  const cfg = loadCloudConfig();
  if (!isCloudConfigured(cfg)) {
    if (hasBytes) return { book, bytes };
    throw new CloudError('Облако не подключено. Подключите Яндекс Диск в библиотеке, чтобы открыть книгу.', 'notconfigured');
  }
  if (typeof onStatus === 'function') onStatus(hasBytes ? 'Обновляю книгу с Диска…' : 'Загружаю книгу с Диска…');
  let res;
  try {
    res = await rawRequest(cfg, 'GET', cloud.path, { responseType: 'base64' });
    if (res.status === 404) throw new CloudError('Книга не найдена на Диске. Возможно, файл переместили или удалили.', 'notfound');
    if (res.status !== 200) throw statusError(res.status);
  } catch (err) {
    if (hasBytes) return { book, bytes };
    throw err && err.name === 'CloudError' ? err : new CloudError(cloudErrorMessage(err), 'network');
  }
  const buffer = base64ToArrayBuffer(res.body);
  if (!buffer || !buffer.byteLength) {
    if (hasBytes) return { book, bytes };
    throw new CloudError('На Диске пустой файл книги.', 'badfile');
  }
  let info;
  try {
    info = await analyzeBookBuffer(buffer, book.fileName || nameFromPath(cloud.path) || 'book');
  } catch {
    if (hasBytes) return { book, bytes };
    throw new CloudError('Не удалось прочитать книгу с Диска — возможно, файл повреждён.', 'badfile');
  }
  const now = Date.now();
  const newCloud = {
    ...cloud,
    downloadedAt: now,
    localEtag: cloud.etag || '',
    localSize: cloud.size || info.fields.fileSize || buffer.byteLength,
    localModified: cloud.modified || '',
    remoteChanged: false,
    metaAt: now,
    metaSig: cloudSignature(cloud),
    metaFailedAt: 0,
    metaFailedKey: '',
  };
  const patch = { ...info.fields, cloud: newCloud };
  await putBookFile(book.id, info.source.data);
  await updateBook(book.id, patch);
  return { book: { ...book, ...patch }, bytes: info.source.data };
}

/** Убирает скачанный файл облачной книги с устройства, оставляя карточку, заметки и полки. */
export async function offloadCloudBook(bookId) {
  const book = await getBook(bookId);
  if (!book) throw new CloudError('Книга не найдена.', 'notfound');
  const c = book.cloud;
  if (!c || !c.path) throw new CloudError('Эта книга не из облака.', 'notcloud');
  if (!c.downloadedAt) return { book, cloud: c };
  const now = Date.now();
  // Для книги, скачанной до появления metaAt, запоминаем, какая версия файла была на устройстве.
  const localSig = c.metaAt
    ? c.metaSig
    : cloudSignature({ etag: c.localEtag || c.etag, size: c.localSize || c.size, modified: c.localModified || c.modified });
  const nextCloud = {
    ...c,
    downloadedAt: 0,
    localEtag: '',
    localSize: 0,
    localModified: '',
    remoteChanged: false,
    offloadedAt: now,
    metaAt: c.metaAt || c.downloadedAt || now,
    metaSig: localSig,
    metaFailedAt: 0,
    metaFailedKey: '',
  };
  await clearBookFile(bookId, nextCloud);
  return { book: { ...book, cloud: nextCloud }, cloud: nextCloud };
}

async function markCloudMetaFailed(bookId, snapshotCloud) {
  try {
    const fresh = await getBook(bookId);
    if (!fresh || !fresh.cloud || fresh.cloud.path !== snapshotCloud.path) return;
    await updateBook(bookId, {
      cloud: { ...fresh.cloud, metaFailedAt: Date.now(), metaFailedKey: cloudSignature(snapshotCloud) },
    });
  } catch { /* не критично: попробуем в следующий раз */ }
}

/**
 * В фоне скачивает ещё не сохранённые на устройстве облачные книги, чтобы взять из них
 * название, автора и обложку. Байты книг при этом не сохраняются.
 */
export async function prefetchCloudMetadata({
  limit = 0, shouldStop = null, onBookUpdated = null, onProgress = null,
} = {}) {
  const cfg = loadCloudConfig();
  if (!isCloudConfigured(cfg)) return { skipped: true, total: 0, updated: 0, failed: 0, remaining: 0 };
  const books = await listBooks();
  const candidates = books.filter(needsCloudMetadata).sort((a, b) => (
    (Number(a.cloud.size) || 0) - (Number(b.cloud.size) || 0)
    || String(a.title || '').localeCompare(String(b.title || ''), 'ru')
  ));
  const total = candidates.length;
  let processed = 0;
  let updated = 0;
  let failed = 0;
  for (const candidate of candidates) {
    if (typeof shouldStop === 'function' && shouldStop()) break;
    if (limit > 0 && processed >= limit) break;
    processed++;
    const snapCloud = { ...candidate.cloud };
    if (typeof onProgress === 'function') {
      onProgress({ index: processed, total, book: candidate });
    }
    let res;
    try {
      res = await rawRequest(cfg, 'GET', snapCloud.path, { responseType: 'base64' });
    } catch (err) {
      // Нет сети — не помечаем книги ошибкой и не пытаемся качать остальные прямо сейчас.
      console.warn('Не удалось загрузить сведения облачной книги:', err);
      failed++;
      break;
    }
    if (res.status === 404) {
      // Файла на Диске уже нет — при синхронизации книга уберётся или станет локальной.
      continue;
    }
    if (res.status !== 200) {
      const err = statusError(res.status);
      if (err.code === 'auth' || err.code === 'forbidden' || err.code === 'rate' || err.code === 'server') {
        failed++;
        break;
      }
      await markCloudMetaFailed(candidate.id, snapCloud);
      failed++;
      continue;
    }
    const buffer = base64ToArrayBuffer(res.body);
    if (!buffer || !buffer.byteLength) {
      await markCloudMetaFailed(candidate.id, snapCloud);
      failed++;
      continue;
    }
    let info;
    try {
      info = await analyzeBookBuffer(buffer, candidate.fileName || nameFromPath(snapCloud.path) || 'book');
    } catch {
      await markCloudMetaFailed(candidate.id, snapCloud);
      failed++;
      continue;
    }
    if (typeof shouldStop === 'function' && shouldStop()) break;
    const fresh = await getBook(candidate.id);
    if (!fresh || !fresh.cloud || fresh.cloud.path !== snapCloud.path) continue;
    const f = info.fields;
    const patch = {
      title: f.title || fresh.title || titleFromFileName(snapCloud.path),
      authors: Array.isArray(f.authors) ? f.authors : [],
      series: f.series || '',
      genres: Array.isArray(f.genres) ? f.genres : [],
      lang: f.lang || '',
      annotation: f.annotation || '',
      coverBlob: f.coverBlob || null,
      encoding: f.encoding || '',
      blocks: f.blocks || 0,
      chars: f.chars || 0,
      hash: f.hash || fresh.hash || '',
      cloud: {
        ...fresh.cloud,
        metaAt: Date.now(),
        metaSig: cloudSignature(snapCloud),
        metaFailedAt: 0,
        metaFailedKey: '',
      },
    };
    await updateBook(candidate.id, patch);
    updated++;
    if (typeof onBookUpdated === 'function') {
      try { onBookUpdated({ ...fresh, ...patch }); } catch (err) { console.warn('Обновление карточки книги:', err); }
    }
  }
  return { skipped: false, total, updated, failed, remaining: Math.max(0, total - processed) };
}

/* ---------- Синхронизация ---------- */

function cleanId(v) {
  return typeof v === 'string' ? v.trim().slice(0, 100) : '';
}

function tsOf(type, item) {
  const u = Number(item && item.updatedAt);
  const c = Number(item && item.createdAt);
  return Math.max(Number.isFinite(u) ? u : 0, Number.isFinite(c) ? c : 0) || 0;
}

function cleanRemovedMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const now = Date.now();
  const entries = [];
  for (const [id, ts] of Object.entries(raw)) {
    const cid = cleanId(id);
    const t = Number(ts);
    if (!cid || !Number.isFinite(t) || t <= 0) continue;
    if (now - t > TOMBSTONE_MAX_AGE) continue;
    entries.push([cid, t]);
  }
  entries.sort((a, b) => b[1] - a[1]);
  for (const [id, t] of entries.slice(0, MAX_ITEMS)) out[id] = t;
  return out;
}

function cleanRemovedBundle(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') {
    for (const type of MARK_TYPES) out[type] = {};
    return out;
  }
  for (const type of MARK_TYPES) out[type] = cleanRemovedMap(raw[type]);
  return out;
}

function cleanSyncItem(type, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanId(raw.id);
  if (!id) return null;
  let base;
  if (type === 'highlights') base = cleanHighlight(raw);
  else if (type === 'quotes') base = cleanQuote(raw);
  else base = cleanBookmark(raw);
  if (!base) return null;
  if (type === 'bookmarks') {
    const u = Number(raw.updatedAt);
    return { id, ...base, updatedAt: Number.isFinite(u) && u > 0 ? u : base.createdAt };
  }
  return { id, ...base };
}

function localItemId(type, item, index) {
  const id = cleanId(item && item.id);
  if (id) return id;
  if (type === 'bookmarks') return `b-${Number(item && item.block) || 0}-${Number(item && item.createdAt) || index}`;
  const s = (item && item.start) || {};
  const e = (item && item.end) || {};
  return `m-${Number(s.b) || 0}:${Number(s.o) || 0}-${Number(e.b) || 0}:${Number(e.o) || 0}-${Number(item && item.createdAt) || index}`;
}

function localItemsForSync(type, items) {
  const out = [];
  const list = Array.isArray(items) ? items : [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const id = localItemId(type, raw, i);
    const clean = cleanSyncItem(type, { ...raw, id });
    if (clean) out.push(clean);
  }
  return out;
}

function cleanProgress(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const percent = Number(raw.percent);
  const block = Number(raw.block);
  const updatedAt = Number(raw.updatedAt);
  if (!Number.isFinite(percent) || !Number.isFinite(block) || !Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  return {
    percent: Math.max(0, Math.min(1, percent)),
    block: Math.max(0, Math.floor(block)),
    chapter: typeof raw.chapter === 'string' ? raw.chapter.slice(0, 300) : '',
    updatedAt,
  };
}

function cleanShelf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanId(raw.id);
  if (!id) return null;
  const updatedAt = Number(raw.updatedAt) || Number(raw.createdAt) || 0;
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null;
  if (raw.deleted) return { id, deleted: true, updatedAt };
  const name = String(raw.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!name) return null;
  const createdAt = Number(raw.createdAt) > 0 ? Number(raw.createdAt) : updatedAt;
  return { id, name, createdAt, updatedAt, deleted: false };
}

function cleanBookEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let cloudPath = typeof raw.cloudPath === 'string' ? raw.cloudPath.trim().slice(0, 1000) : '';
  if (cloudPath && !cloudPath.startsWith('/')) cloudPath = '/' + cloudPath;
  const hash = typeof raw.hash === 'string' ? raw.hash.trim().slice(0, 128) : '';
  if (!cloudPath && !hash) return null;
  const entry = {
    cloudPath,
    hash,
    title: typeof raw.title === 'string' ? raw.title.slice(0, 500) : '',
    authors: Array.isArray(raw.authors)
      ? raw.authors.map((a) => String(a).slice(0, 200)).filter(Boolean).slice(0, 20)
      : [],
    progress: cleanProgress(raw.progress),
    bookmarks: [],
    highlights: [],
    quotes: [],
    removed: cleanRemovedBundle(raw.removed),
    shelfIds: Array.isArray(raw.shelfIds)
      ? [...new Set(raw.shelfIds.map(cleanId).filter(Boolean))].slice(0, 500)
      : [],
    shelfIdsAt: Number.isFinite(Number(raw.shelfIdsAt)) && Number(raw.shelfIdsAt) > 0 ? Number(raw.shelfIdsAt) : 0,
  };
  for (const type of MARK_TYPES) {
    const seen = new Set();
    const list = Array.isArray(raw[type]) ? raw[type].slice(0, MAX_ITEMS) : [];
    for (const item of list) {
      const c = cleanSyncItem(type, item);
      if (c && !seen.has(c.id)) {
        seen.add(c.id);
        entry[type].push(c);
      }
    }
  }
  return entry;
}

function bookKey(entry) {
  return entry.cloudPath ? 'cloud:' + entry.cloudPath : 'hash:' + entry.hash;
}

function cleanSyncDoc(raw) {
  if (!raw || typeof raw !== 'object' || raw.kind !== SYNC_KIND) {
    throw new CloudError('Файл синхронизации на Диске повреждён или создан другой программой.', 'badfile');
  }
  const version = Number(raw.version);
  if (!Number.isInteger(version) || version < 1) throw new CloudError('Неизвестная версия файла синхронизации.', 'badfile');
  if (version > SYNC_VERSION) {
    throw new CloudError('Файл синхронизации создан более новой версией Freadly. Обновите приложение.', 'badfile');
  }
  const shelves = [];
  const shelfSeen = new Set();
  for (const s of Array.isArray(raw.shelves) ? raw.shelves.slice(0, 5000) : []) {
    const c = cleanShelf(s);
    if (c && !shelfSeen.has(c.id)) {
      shelfSeen.add(c.id);
      shelves.push(c);
    }
  }
  const books = [];
  const keySeen = new Set();
  for (const b of Array.isArray(raw.books) ? raw.books.slice(0, MAX_SYNC_BOOKS) : []) {
    const c = cleanBookEntry(b);
    if (!c) continue;
    const k = bookKey(c);
    if (keySeen.has(k)) continue;
    keySeen.add(k);
    books.push(c);
  }
  return {
    app: 'freadly', kind: SYNC_KIND, version: SYNC_VERSION,
    updatedAt: Number(raw.updatedAt) || 0,
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId.slice(0, 100) : '',
    books, shelves,
  };
}

function sortedRemoved(map) {
  const out = {};
  for (const id of Object.keys(map || {}).sort()) out[id] = map[id];
  return out;
}

function serializeEntry(e) {
  const byId = (a, b) => String(a.id).localeCompare(String(b.id));
  return {
    cloudPath: e.cloudPath || '',
    hash: e.hash || '',
    title: e.title || '',
    authors: Array.isArray(e.authors) ? e.authors : [],
    progress: e.progress || null,
    bookmarks: (e.bookmarks || []).slice().sort(byId),
    highlights: (e.highlights || []).slice().sort(byId),
    quotes: (e.quotes || []).slice().sort(byId),
    removed: {
      bookmarks: sortedRemoved(e.removed && e.removed.bookmarks),
      highlights: sortedRemoved(e.removed && e.removed.highlights),
      quotes: sortedRemoved(e.removed && e.removed.quotes),
    },
    shelfIds: [...new Set(e.shelfIds || [])].sort(),
    shelfIdsAt: Number(e.shelfIdsAt) || 0,
  };
}

function serializeDoc(doc) {
  return {
    app: 'freadly',
    kind: SYNC_KIND,
    version: SYNC_VERSION,
    updatedAt: Number(doc.updatedAt) || Date.now(),
    deviceId: doc.deviceId || '',
    books: (doc.books || []).map(serializeEntry).sort((a, b) => bookKey(a).localeCompare(bookKey(b))),
    shelves: (doc.shelves || []).map((s) => (
      s.deleted
        ? { id: s.id, deleted: true, updatedAt: s.updatedAt || 0 }
        : { id: s.id, name: s.name, createdAt: s.createdAt || 0, updatedAt: s.updatedAt || 0, deleted: false }
    )).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function docSignature(doc) {
  const s = serializeDoc(doc);
  delete s.updatedAt;
  delete s.deviceId;
  return JSON.stringify(s);
}

function mergeMarkType(type, local, remote) {
  const map = new Map();
  const put = (id, state, ts, item) => {
    const cur = map.get(id);
    if (!cur || ts > cur.ts || (ts === cur.ts && cur.state === 'removed' && state === 'active')) {
      map.set(id, { state, ts, item });
    }
  };
  for (const item of local.items) put(item.id, 'active', tsOf(type, item), item);
  for (const [id, ts] of Object.entries(local.removed || {})) put(id, 'removed', ts);
  for (const item of remote.items) put(item.id, 'active', tsOf(type, item), item);
  for (const [id, ts] of Object.entries(remote.removed || {})) put(id, 'removed', ts);
  const items = [];
  const removed = {};
  for (const [id, v] of map) {
    if (v.state === 'active') items.push(v.item);
    else removed[id] = v.ts;
  }
  items.sort((a, b) => {
    if (type === 'bookmarks') {
      return ((a.block || 0) - (b.block || 0)) || ((a.createdAt || 0) - (b.createdAt || 0)) || a.id.localeCompare(b.id);
    }
    const ab = (a.start && a.start.b) || 0;
    const bb = (b.start && b.start.b) || 0;
    if (ab !== bb) return ab - bb;
    const ao = (a.start && a.start.o) || 0;
    const bo = (b.start && b.start.o) || 0;
    if (ao !== bo) return ao - bo;
    return a.id.localeCompare(b.id);
  });
  return { items, removed: sortedRemoved(removed) };
}

function baseEntryForBook(b) {
  return {
    cloudPath: b.cloud && typeof b.cloud.path === 'string' && b.cloud.path ? b.cloud.path : '',
    hash: typeof b.hash === 'string' ? b.hash : '',
    title: String(b.title || ''),
    authors: Array.isArray(b.authors) ? b.authors.map(String) : [],
    progress: null, bookmarks: [], highlights: [], quotes: [],
    removed: cleanRemovedBundle(null), shelfIds: [], shelfIdsAt: 0,
    _localBookId: b.id,
  };
}

async function collectLocalSnapshot() {
  const [books, states, shelfRows] = await Promise.all([listBooks(), listStates(), listShelves()]);
  const meta = loadMeta();
  const stateByBook = new Map(states.map((s) => [s.bookId, s]));
  const activeShelves = shelfRows.filter((s) => s && s.id && !s.deleted);
  const activeIds = new Set(activeShelves.map((s) => s.id));
  const shelves = activeShelves.map((s) => ({
    id: s.id,
    name: String(s.name || '').slice(0, 40),
    createdAt: Number(s.createdAt) || 0,
    updatedAt: Number(s.updatedAt) || Number(s.createdAt) || 0,
    deleted: false,
  }));
  for (const [id, ts] of Object.entries(meta.shelfDeleted || {})) {
    shelves.push({ id, deleted: true, updatedAt: ts });
  }
  const entries = [];
  const entriesByBookId = new Map();
  const localBooks = new Map(books.map((b) => [b.id, b]));
  for (const b of books) {
    const cloudPath = b.cloud && typeof b.cloud.path === 'string' && b.cloud.path ? b.cloud.path : '';
    const hash = typeof b.hash === 'string' ? b.hash : '';
    if (!cloudPath && !hash) continue;
    const st = stateByBook.get(b.id);
    const removed = cleanRemovedBundle(st && st.removed);
    const bookmarks = localItemsForSync('bookmarks', st && st.bookmarks);
    const highlights = localItemsForSync('highlights', st && st.highlights);
    const quotes = localItemsForSync('quotes', st && st.quotes);
    const progressAt = Number(st && st.progressAt) || Number(st && st.updatedAt) || 0;
    const progress = Number.isFinite(progressAt) && progressAt > 0 ? {
      percent: Math.max(0, Math.min(1, Number(st.percent) || 0)),
      block: Math.max(0, Math.floor(Number(st.block) || 0)),
      chapter: String(st.chapter || '').slice(0, 300),
      updatedAt: progressAt,
    } : null;
    const shelfIds = (Array.isArray(b.shelfIds) ? b.shelfIds : []).filter((id) => activeIds.has(id));
    const hasRemoved = MARK_TYPES.some((t) => Object.keys(removed[t]).length > 0);
    if (!progress && !bookmarks.length && !highlights.length && !quotes.length && !hasRemoved && !shelfIds.length) continue;
    const entry = {
      cloudPath, hash,
      title: String(b.title || ''),
      authors: Array.isArray(b.authors) ? b.authors.map(String) : [],
      progress, bookmarks, highlights, quotes, removed, shelfIds,
      shelfIdsAt: Number.isFinite(Number(b.shelfIdsAt)) && Number(b.shelfIdsAt) > 0 ? Number(b.shelfIdsAt) : 0,
      _localBookId: b.id,
    };
    entries.push(entry);
    entriesByBookId.set(b.id, entry);
  }
  entries.sort((a, b) => bookKey(a).localeCompare(bookKey(b)));
  return {
    doc: {
      app: 'freadly', kind: SYNC_KIND, version: SYNC_VERSION, updatedAt: Date.now(),
      deviceId: meta.deviceId, books: entries, shelves,
    },
    meta, books, localBooks, entriesByBookId, stateByBook, activeShelves,
  };
}

function mergeSyncDocs(local, remoteDoc) {
  const shelfMap = new Map();
  const putShelf = (s) => {
    const cur = shelfMap.get(s.id);
    if (!cur || s.updatedAt > cur.updatedAt || (s.updatedAt === cur.updatedAt && cur.deleted && !s.deleted)) {
      shelfMap.set(s.id, s);
    }
  };
  for (const s of local.doc.shelves) putShelf(s);
  for (const s of (remoteDoc && remoteDoc.shelves) || []) putShelf(s);
  const shelves = Array.from(shelfMap.values()).sort((a, b) => a.id.localeCompare(b.id));
  const activeShelfIds = new Set(shelves.filter((s) => !s.deleted).map((s) => s.id));

  const byCloud = new Map();
  const byHash = new Map();
  for (const b of local.books) {
    const cp = b.cloud && typeof b.cloud.path === 'string' && b.cloud.path ? b.cloud.path : '';
    const h = typeof b.hash === 'string' ? b.hash : '';
    if (cp) byCloud.set(cp, b);
    if (h && !byHash.has(h)) byHash.set(h, b);
  }
  const localEntryMap = local.entriesByBookId || new Map(local.doc.books.map((e) => [e._localBookId, e]));
  const localEntryForBook = (b) => localEntryMap.get(b.id) || baseEntryForBook(b);
  const matched = new Set();
  const mergedByKey = new Map();

  const emptyMarks = () => ({ items: [], removed: {} });

  const mergePair = (le, re) => {
    const r = re || {
      cloudPath: '', hash: '', title: '', authors: [], progress: null,
      bookmarks: [], highlights: [], quotes: [], removed: cleanRemovedBundle(null), shelfIds: [], shelfIdsAt: 0,
    };
    const cloudPath = le.cloudPath || r.cloudPath || '';
    const hash = le.hash || r.hash || '';
    let progress = le.progress || null;
    if (r.progress && (!progress || r.progress.updatedAt > progress.updatedAt)) progress = r.progress;
    const marks = {};
    for (const type of MARK_TYPES) {
      marks[type] = mergeMarkType(
        type,
        { items: le[type] || [], removed: (le.removed && le.removed[type]) || {} },
        { items: r[type] || [], removed: (r.removed && r.removed[type]) || {} },
      );
    }
    const localAt = Number(le.shelfIdsAt) || 0;
    const remoteAt = Number(r.shelfIdsAt) || 0;
    const takeRemoteShelves = remoteAt > localAt;
    const shelfIdsAt = takeRemoteShelves ? remoteAt : localAt;
    const shelfIds = (takeRemoteShelves ? r.shelfIds : le.shelfIds) || [];
    return {
      cloudPath, hash,
      title: le.title || r.title || '',
      authors: (le.authors && le.authors.length ? le.authors : r.authors) || [],
      progress,
      bookmarks: marks.bookmarks.items,
      highlights: marks.highlights.items,
      quotes: marks.quotes.items,
      removed: {
        bookmarks: marks.bookmarks.removed,
        highlights: marks.highlights.removed,
        quotes: marks.quotes.removed,
      },
      shelfIds: [...new Set(shelfIds.filter((id) => activeShelfIds.has(id)))],
      shelfIdsAt,
      _localBookId: le._localBookId,
    };
  };

  for (const re of (remoteDoc && remoteDoc.books) || []) {
    let b = null;
    if (re.cloudPath && byCloud.has(re.cloudPath)) b = byCloud.get(re.cloudPath);
    else if (re.hash && byHash.has(re.hash)) b = byHash.get(re.hash);
    if (b && !matched.has(b.id)) {
      matched.add(b.id);
      const m = mergePair(localEntryForBook(b), re);
      mergedByKey.set(bookKey(m), m);
    } else if (!b) {
      const clean = { ...re, _localBookId: null };
      mergedByKey.set(bookKey(clean), clean);
    }
  }
  for (const le of local.doc.books) {
    if (matched.has(le._localBookId)) continue;
    const m = mergePair(le, null);
    mergedByKey.set(bookKey(m), m);
  }
  const books = Array.from(mergedByKey.values()).sort((a, b) => bookKey(a).localeCompare(bookKey(b)));
  return { shelves, books, doc: { ...local.doc, books, shelves } };
}

function marksSignature(items, removed) {
  const sortedItems = (items || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const keys = Object.keys(removed || {}).sort();
  return JSON.stringify({ items: sortedItems, removed: keys.map((k) => [k, removed[k]]) });
}

async function applySyncToLocal(merge, local) {
  let changed = false;
  const meta = local.meta;
  let metaChanged = false;
  const localActive = new Map(local.activeShelves.map((s) => [s.id, s]));
  for (const s of merge.shelves) {
    const cur = localActive.get(s.id);
    if (s.deleted) {
      if (cur) {
        await deleteShelf(s.id);
        localActive.delete(s.id);
        changed = true;
      }
      if (meta.shelfDeleted[s.id] !== s.updatedAt) {
        meta.shelfDeleted[s.id] = s.updatedAt;
        metaChanged = true;
      }
    } else {
      if (meta.shelfDeleted[s.id] != null) {
        delete meta.shelfDeleted[s.id];
        metaChanged = true;
      }
      if (!cur) {
        const rec = { id: s.id, name: s.name, createdAt: s.createdAt || s.updatedAt || Date.now(), updatedAt: s.updatedAt || s.createdAt || Date.now() };
        await saveShelf(rec);
        localActive.set(s.id, rec);
        changed = true;
      } else if (cur.name !== s.name || (Number(cur.updatedAt) || Number(cur.createdAt) || 0) !== s.updatedAt) {
        const rec = { ...cur, name: s.name, createdAt: cur.createdAt || s.createdAt || Date.now(), updatedAt: s.updatedAt || Date.now() };
        await saveShelf(rec);
        localActive.set(s.id, rec);
        changed = true;
      }
    }
  }
  if (metaChanged) saveMeta(meta);
  const activeShelfSet = new Set(localActive.keys());

  for (const entry of merge.books) {
    const bookId = entry._localBookId;
    if (!bookId) continue;
    const book = local.localBooks.get(bookId);
    if (!book) continue;

    const wantShelfIds = (entry.shelfIds || []).filter((id) => activeShelfSet.has(id));
    const curShelfIds = (Array.isArray(book.shelfIds) ? book.shelfIds : []).filter((id) => activeShelfSet.has(id));
    const curAt = Number(book.shelfIdsAt) || 0;
    const wantAt = Number(entry.shelfIdsAt) || 0;
    const sameList = wantShelfIds.length === curShelfIds.length && wantShelfIds.every((id) => curShelfIds.includes(id));
    if (!sameList || curAt !== wantAt) {
      await updateBook(bookId, { shelfIds: wantShelfIds, shelfIdsAt: wantAt });
      book.shelfIds = wantShelfIds;
      book.shelfIdsAt = wantAt;
      changed = true;
    }

    const cur = local.stateByBook.get(bookId);
    const base = cur || {
      bookId, percent: 0, block: 0, chapter: '', bookmarks: [], highlights: [], quotes: [],
      removed: { bookmarks: {}, highlights: {}, quotes: {} }, progressAt: 0,
    };
    const nextState = {
      ...base,
      bookmarks: Array.isArray(base.bookmarks) ? base.bookmarks : [],
      highlights: Array.isArray(base.highlights) ? base.highlights : [],
      quotes: Array.isArray(base.quotes) ? base.quotes : [],
      removed: base.removed && typeof base.removed === 'object' ? { ...base.removed } : {},
    };
    let stateChanged = false;
    const curProgAt = Number(base.progressAt) || 0;
    if (entry.progress && entry.progress.updatedAt > curProgAt) {
      nextState.percent = entry.progress.percent;
      nextState.block = entry.progress.block;
      nextState.chapter = entry.progress.chapter;
      nextState.progressAt = entry.progress.updatedAt;
      stateChanged = true;
    }
    for (const type of MARK_TYPES) {
      const mergedItems = entry[type] || [];
      const mergedRemoved = (entry.removed && entry.removed[type]) || {};
      const curRemoved = (nextState.removed && nextState.removed[type]) || {};
      if (marksSignature(nextState[type], curRemoved) !== marksSignature(mergedItems, mergedRemoved)) {
        nextState[type] = mergedItems.map((it) => ({ ...it }));
        nextState.removed[type] = { ...mergedRemoved };
        stateChanged = true;
      }
    }
    if (stateChanged) {
      await saveState(nextState);
      local.stateByBook.set(bookId, nextState);
      changed = true;
    }
  }
  return { changed };
}

function syncFilePath(cfg) {
  const dir = normalizeFolderPath(cfg.syncDir) || DEFAULT_SYNC_DIR;
  return dir === '/' ? '/' + SYNC_FILE : dir + '/' + SYNC_FILE;
}

async function readSyncFile(cfg) {
  const res = await rawRequest(cfg, 'GET', syncFilePath(cfg), {
    headers: { Accept: 'application/json' }, responseType: 'text',
  });
  if (res.status === 404) return null;
  if (res.status !== 200) throw statusError(res.status);
  let data;
  try {
    data = JSON.parse(String(res.body || '').replace(/^\uFEFF/, ''));
  } catch {
    throw new CloudError('Файл синхронизации на Диске повреждён.', 'badfile');
  }
  return cleanSyncDoc(data);
}

async function ensureSyncDir(cfg) {
  const dir = normalizeFolderPath(cfg.syncDir) || DEFAULT_SYNC_DIR;
  if (!dir || dir === '/') return;
  const segs = dir.split('/').filter(Boolean);
  let cur = '';
  for (const seg of segs) {
    cur += '/' + seg;
    const res = await rawRequest(cfg, 'MKCOL', cur, { trailingSlash: true });
    if (![200, 201, 204, 301, 405, 409].includes(res.status)) throw statusError(res.status);
  }
}

async function writeSyncFile(cfg, doc) {
  const path = syncFilePath(cfg);
  const body = JSON.stringify(doc);
  const put = () => rawRequest(cfg, 'PUT', path, {
    headers: { 'Content-Type': 'application/json; charset=utf-8' }, body,
  });
  let res = await put();
  if (res.status === 409 || res.status === 404) {
    await ensureSyncDir(cfg);
    res = await put();
  }
  if (res.status !== 200 && res.status !== 201 && res.status !== 204) throw statusError(res.status);
}

async function doSyncCloud(options = {}) {
  const cfg = loadCloudConfig();
  if (!isCloudConfigured(cfg)) {
    throw new CloudError('Облако не настроено: укажите адрес, логин и пароль приложения.', 'notconfigured');
  }
  try {
    if (typeof options.onProgress === 'function') options.onProgress({ stage: 'books' });
    const bookRes = await syncCloudBooks(cfg);
    if (typeof options.onProgress === 'function') options.onProgress({ stage: 'sync' });
    const remote = await readSyncFile(cfg);
    const local = await collectLocalSnapshot();
    const merge = mergeSyncDocs(local, remote);
    const apply = await applySyncToLocal(merge, local);
    const toSave = serializeDoc({
      app: 'freadly', kind: SYNC_KIND, version: SYNC_VERSION,
      updatedAt: Date.now(), deviceId: local.meta.deviceId,
      books: merge.books, shelves: merge.shelves,
    });
    const dirty = !remote || docSignature(toSave) !== docSignature(remote);
    if (dirty) await writeSyncFile(cfg, toSave);
    const at = Date.now();
    updateCloudConfig({ lastSyncAt: at, lastSyncError: '' });
    return {
      ok: true,
      at,
      changed: !!(bookRes.changed || apply.changed || dirty),
      books: {
        skipped: !!bookRes.skipped,
        folder: bookRes.folder || cfg.bookFolder || '',
        remote: bookRes.remote || 0,
        added: bookRes.added || 0,
        removed: bookRes.removed || 0,
        updated: bookRes.updated || 0,
      },
      pushed: dirty,
      pulled: apply.changed,
      shelves: merge.shelves.filter((s) => !s.deleted).length,
    };
  } catch (err) {
    const nice = err && err.name === 'CloudError' ? err : new CloudError(cloudErrorMessage(err), 'unknown');
    updateCloudConfig({ lastSyncError: nice.message });
    throw nice;
  }
}

let syncChain = Promise.resolve();

/** Синхронизирует книги из папки и общий файл синхронизации. Вызовы выполняются по очереди. */
export function syncCloud(options = {}) {
  const run = syncChain.then(() => doSyncCloud(options), () => doSyncCloud(options));
  syncChain = run.then(() => {}, () => {});
  return run;
}

/** Отключает облако: скачанные облачные книги остаются локальными, недоскачанные — удаляются. */
export async function disconnectCloud() {
  const books = await listBooks();
  for (const b of books) {
    if (!b.cloud) continue;
    if (b.cloud.downloadedAt) await updateBook(b.id, { cloud: null });
    else await deleteBook(b.id);
  }
  clearCloudConfig();
}
