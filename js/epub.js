// Парсер книг EPUB (ZIP + OPF + XHTML) → метаданные, оглавление, безопасный HTML
// для читалки. Использует те же блоки [data-b], что и FB2, поэтому выделения,
// закладки, заметки и экспорт работают одинаково для обоих форматов.

import { Fb2Error } from './fb2.js';

const IMAGE_MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
};
const IMAGE_MIME_RE = /^image\/(png|jpeg|gif|webp|svg\+xml|bmp|avif)$/i;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_TOC_ENTRIES = 5000;

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link', 'base',
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'canvas', 'audio', 'video',
  'source', 'track', 'map', 'area', 'form', 'input', 'button', 'select', 'option', 'optgroup',
  'textarea', 'dialog', 'slot', 'svg', 'math', 'nav', 'rt', 'rp',
]);

const INLINE_TAGS = new Set([
  'a', 'abbr', 'acronym', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'code', 'data', 'del', 'dfn',
  'em', 'font', 'i', 'img', 'image', 'ins', 'kbd', 'label', 'mark', 'q', 'rb', 'ruby', 's',
  'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr',
  'nobr', 'blink',
]);

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'blockquote', 'pre',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'figure', 'figcaption', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'hr', 'address', 'center', 'details', 'summary', 'fieldset', 'legend',
  'hgroup', 'menu', 'dir', 'picture',
]);

function toU8(buffer) {
  if (buffer instanceof Uint8Array) return buffer;
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return new Uint8Array(0);
}

function isZipMagic(u8) {
  return u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B
    && (u8[2] === 0x03 || u8[2] === 0x05 || u8[2] === 0x07);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function normSpace(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function collapseText(s) {
  return String(s ?? '').replace(/[\t\n\r\f ]+/g, ' ');
}

function stripTagsForCount(html) {
  return String(html).replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
}

/* ============================ ZIP ============================ */

function decodeZipName(bytes, utf8Flag) {
  if (utf8Flag) return new TextDecoder('utf-8').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* не UTF-8 */ }
  try { return new TextDecoder('ibm866').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

function normalizeZipPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

function normalizeKey(p) {
  let s = String(p || '').replace(/\\/g, '/');
  try { s = decodeURIComponent(s); } catch { /* ignore */ }
  return normalizeZipPath(s).toLowerCase();
}

function openZip(u8) {
  if (u8.length < 22 || !isZipMagic(u8)) throw new Fb2Error('Файл EPUB повреждён или пуст.');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  const min = Math.max(0, u8.length - 22 - 65535);
  for (let i = u8.length - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Fb2Error('Не удалось прочитать архив EPUB.');
  const total = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (total === 0xFFFF || cdOffset === 0xFFFFFFFF) {
    throw new Fb2Error('ZIP-архивы EPUB такого размера не поддерживаются.');
  }
  const entries = [];
  const byKey = new Map();
  let off = cdOffset;
  for (let i = 0; i < total; i++) {
    if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
    const flags = dv.getUint16(off + 8, true);
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const uncompSize = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const rawName = u8.subarray(off + 46, off + 46 + nameLen);
    const name = normalizeZipPath(decodeZipName(rawName, (flags & 0x800) !== 0));
    const entry = { name, flags, method, compSize, uncompSize, localOff, key: normalizeKey(name) };
    entries.push(entry);
    if (name && !name.endsWith('/')) {
      const key = entry.key;
      if (!byKey.has(key)) byKey.set(key, entry);
    }
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (!entries.length) throw new Fb2Error('Не удалось прочитать архив EPUB.');
  const cache = new Map();
  const zip = {
    u8, dv, entries, byKey, cache,
    has(path) { return byKey.has(normalizeKey(path)); },
    getEntry(path) { return byKey.get(normalizeKey(path)) || null; },
    async getBytes(path) {
      const entry = zip.getEntry(path);
      if (!entry) return null;
      if (cache.has(entry.key)) return cache.get(entry.key);
      const bytes = await readZipEntry(zip, entry);
      cache.set(entry.key, bytes);
      return bytes;
    },
  };
  return zip;
}

async function readZipEntry(zip, entry) {
  const { u8, dv } = zip;
  if (entry.flags & 1) throw new Fb2Error('Файл EPUB защищён паролем — такие книги не поддерживаются.');
  if (entry.compSize === 0xFFFFFFFF || entry.uncompSize === 0xFFFFFFFF || entry.localOff === 0xFFFFFFFF) {
    throw new Fb2Error('ZIP-архивы EPUB такого размера не поддерживаются.');
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Fb2Error('Этот способ сжатия ZIP в EPUB не поддерживается.');
  }
  if (entry.localOff + 30 > u8.length || dv.getUint32(entry.localOff, true) !== 0x04034b50) {
    throw new Fb2Error('Файл EPUB повреждён: неверный заголовок архива.');
  }
  const lName = dv.getUint16(entry.localOff + 26, true);
  const lExtra = dv.getUint16(entry.localOff + 28, true);
  const start = entry.localOff + 30 + lName + lExtra;
  const end = start + entry.compSize;
  if (start < 0 || end > u8.length || end < start) {
    throw new Fb2Error('Файл EPUB повреждён: данные выходят за пределы архива.');
  }
  const data = u8.subarray(start, end);
  if (entry.method === 0) return data.slice();
  if (typeof DecompressionStream === 'undefined') {
    throw new Fb2Error('Браузер не умеет распаковывать EPUB. Обновите браузер или приложение.');
  }
  try {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const out = await new Response(stream).arrayBuffer();
    return new Uint8Array(out);
  } catch (err) {
    console.warn('Не удалось распаковать файл EPUB:', entry.name, err);
    throw new Fb2Error('Не удалось распаковать EPUB: архив повреждён.');
  }
}

/** Быстрая проверка по расширению или по наличию META-INF/container.xml внутри ZIP. */
export function isEpubFile(buffer, fileName = '') {
  if (/\.epub$/i.test(String(fileName || ''))) return true;
  const u8 = toU8(buffer);
  if (!isZipMagic(u8)) return false;
  try {
    const zip = openZip(u8);
    return zip.has('META-INF/container.xml');
  } catch {
    return false;
  }
}

/* ============================ Кодировки и XML ============================ */

function decodeText(bytes) {
  if (!bytes || !bytes.length) return '';
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  }
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes).replace(/^\uFEFF/, '');
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes).replace(/^\uFEFF/, '');
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 2048)));
  const m = head.match(/<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i)
    || head.match(/<meta[^>]+charset\s*=\s*["']?([A-Za-z0-9_.:-]+)/i);
  let declared = m ? m[1].trim().toLowerCase() : '';
  if (declared === 'gb2312') declared = 'gbk';
  const tryDecode = (enc, fatal) => {
    if (!enc) return null;
    try { return new TextDecoder(enc, { fatal: !!fatal }).decode(bytes); } catch { return null; }
  };
  const clean = (s) => String(s).replace(/^\uFEFF/, '');
  if (declared && !/^utf-?8$/.test(declared)) {
    const t = tryDecode(declared, true) ?? tryDecode(declared, false);
    if (t != null) return clean(t);
  }
  const utf8 = tryDecode('utf-8', true);
  if (utf8 != null) return clean(utf8);
  const fallback = tryDecode('windows-1251', false) ?? tryDecode(declared, false);
  if (fallback != null) return clean(fallback);
  return clean(new TextDecoder('utf-8').decode(bytes));
}

function parseXml(text) {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (!doc || !doc.documentElement) return null;
    if (localName(doc.documentElement) === 'parsererror') return null;
    if (doc.getElementsByTagName('parsererror').length) return null;
    return doc;
  } catch {
    return null;
  }
}

function parseXhtml(text) {
  return parseXml(text) || new DOMParser().parseFromString(text, 'text/html');
}

function localName(el) {
  const n = el && (el.localName || el.tagName || el.nodeName || '');
  return String(n).split(':').pop().toLowerCase();
}

function attrByLocal(el, name) {
  if (!el || !el.attributes) return '';
  const target = String(name).toLowerCase();
  for (const a of Array.from(el.attributes)) {
    if (String(a.localName || a.name || '').toLowerCase() === target) return a.value;
  }
  return '';
}

function byLocal(root, name) {
  const out = [];
  if (!root || !root.getElementsByTagName) return out;
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) if (localName(all[i]) === name) out.push(all[i]);
  return out;
}

function firstByLocal(root, name) {
  if (!root || !root.getElementsByTagName) return null;
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) if (localName(all[i]) === name) return all[i];
  return null;
}

function childrenByLocal(el, name) {
  const out = [];
  if (!el) return out;
  for (const c of Array.from(el.children || [])) if (localName(c) === name) out.push(c);
  return out;
}

function findBody(doc) {
  if (!doc) return null;
  if (doc.body) return doc.body;
  const all = doc.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) if (localName(all[i]) === 'body') return all[i];
  return doc.documentElement;
}

/* ============================ Пути, картинки, метаданные ============================ */

function dirname(path) {
  const s = String(path || '');
  const i = s.lastIndexOf('/');
  return i < 0 ? '' : s.slice(0, i);
}

function resolvePath(baseDir, href) {
  let p = String(href || '').trim().replace(/\\/g, '/');
  if (!p) return '';
  try { p = decodeURIComponent(p); } catch { /* ignore */ }
  const parts = (p.startsWith('/') ? p.slice(1) : (baseDir ? baseDir + '/' : '') + p).split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') { if (out.length) out.pop(); continue; }
    out.push(part);
  }
  return out.join('/');
}

function splitHrefParts(href) {
  const s = String(href || '').trim();
  const hashIdx = s.indexOf('#');
  const beforeHash = hashIdx >= 0 ? s.slice(0, hashIdx) : s;
  let frag = hashIdx >= 0 ? s.slice(hashIdx + 1) : '';
  const qIdx = beforeHash.indexOf('?');
  const pathPart = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
  try { frag = decodeURIComponent(frag); } catch { /* ignore */ }
  return { pathPart, frag };
}

function bytesToBase64(u8) {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + CHUNK)));
  }
  return btoa(s);
}

function imageMime(path, manifestByKey) {
  const item = manifestByKey && manifestByKey.get(normalizeKey(path));
  let mt = item && item.mediaType ? String(item.mediaType).toLowerCase() : '';
  if (mt === 'image/jpg') mt = 'image/jpeg';
  if (mt === 'image/svg') mt = 'image/svg+xml';
  if (!IMAGE_MIME_RE.test(mt)) {
    const ext = String(path || '').split('.').pop().toLowerCase();
    mt = IMAGE_MIME_BY_EXT[ext] || '';
  }
  return IMAGE_MIME_RE.test(mt) ? mt : '';
}

function isImageItem(item) {
  if (!item) return false;
  const mt = String(item.mediaType || '').toLowerCase();
  if (mt.startsWith('image/')) return true;
  return !!IMAGE_MIME_BY_EXT[String(item.path || '').split('.').pop().toLowerCase()];
}

function stripHtmlToText(input) {
  const raw = String(input || '');
  if (!raw.trim()) return '';
  try {
    const doc = new DOMParser().parseFromString(`<!doctype html><body>${raw}</body>`, 'text/html');
    const text = doc && doc.body ? doc.body.textContent || '' : '';
    return text.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  } catch {
    return normSpace(raw.replace(/<[^>]*>/g, ' '));
  }
}

function makeUniqueId(used, base) {
  let root = String(base || 'ep').replace(/[^A-Za-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (!root) root = 'ep';
  if (/^[^A-Za-z_]/.test(root)) root = 'ep-' + root;
  root = root.slice(0, 120);
  let id = root;
  let n = 2;
  while (used.has(id)) id = `${root}-${n++}`;
  used.add(id);
  return id;
}

function resolveDocTarget(basePath, href, ctx) {
  const raw = String(href || '').trim();
  if (!raw || raw === '#') return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return null;
  const { pathPart, frag } = splitHrefParts(raw);
  let targetKey = basePath ? normalizeKey(basePath) : '';
  if (pathPart) targetKey = normalizeKey(resolvePath(dirname(basePath), pathPart));
  const info = ctx.docByPath.get(targetKey);
  if (!info) return null;
  if (!frag) return info.wrapperId;
  let id = info.origToNew.get(frag);
  if (!id) id = info.origToNewLower.get(frag.toLowerCase());
  if (id) return id;
  return info.wrapperId;
}

/* ============================ Оглавление EPUB ============================ */

function buildTocFromNav(navPath, navText, ctx) {
  const doc = parseXhtml(navText);
  const navs = byLocal(doc, 'nav');
  let nav = null;
  for (const n of navs) {
    const type = (attrByLocal(n, 'type') || '').toLowerCase().split(/\s+/);
    if (type.includes('toc')) { nav = n; break; }
  }
  if (!nav) nav = navs[0] || findBody(doc);
  if (!nav) return [];
  const entries = [];
  const seen = new Set();
  for (const a of byLocal(nav, 'a')) {
    const href = attrByLocal(a, 'href');
    if (!href) continue;
    const title = normSpace(a.textContent);
    if (!title) continue;
    const target = resolveDocTarget(navPath, href, ctx);
    if (!target || seen.has(target)) continue;
    seen.add(target);
    let depth = 0;
    let p = a.parentElement;
    while (p && p !== nav) {
      const t = localName(p);
      if (t === 'ol' || t === 'ul') depth++;
      p = p.parentElement;
    }
    entries.push({ id: target, title: title.slice(0, 300), level: Math.min(4, Math.max(0, depth - 1)) });
    if (entries.length >= MAX_TOC_ENTRIES) break;
  }
  return entries;
}

function buildTocFromNcx(ncxPath, ncxText, ctx) {
  const doc = parseXml(ncxText);
  if (!doc) return [];
  const navMap = firstByLocal(doc, 'navmap');
  if (!navMap) return [];
  const entries = [];
  const seen = new Set();
  const walk = (parent, depth) => {
    for (const child of Array.from(parent.children || [])) {
      const t = localName(child);
      if (t !== 'navpoint') continue;
      const labelEl = childrenByLocal(child, 'navlabel')[0];
      const textEl = labelEl ? childrenByLocal(labelEl, 'text')[0] : null;
      const title = normSpace((textEl || labelEl || {}).textContent || '');
      const contentEl = childrenByLocal(child, 'content')[0];
      const src = contentEl ? attrByLocal(contentEl, 'src') : '';
      if (title && src) {
        const target = resolveDocTarget(ncxPath, src, ctx);
        if (target && !seen.has(target)) {
          seen.add(target);
          entries.push({ id: target, title: title.slice(0, 300), level: Math.min(4, depth) });
        }
      }
      walk(child, depth + 1);
      if (entries.length >= MAX_TOC_ENTRIES) return;
    }
  };
  walk(navMap, 0);
  return entries;
}

/* ============================ Рендеринг XHTML → HTML читалки ============================ */

function idAttrFor(el, ctx) {
  const id = ctx.assigned.get(el);
  return id ? ` id="${esc(id)}"` : '';
}

function isInlineInBlockFlow(el) {
  const tag = localName(el);
  if (tag === 'img' || tag === 'image') return false;
  if (SKIP_TAGS.has(tag)) return true;
  if (INLINE_TAGS.has(tag)) return true;
  if (BLOCK_TAGS.has(tag)) return false;
  for (const c of Array.from(el.children || [])) {
    if (!isInlineInBlockFlow(c)) return false;
  }
  return true;
}

function imageTag(el, ctx, block) {
  const raw = String(attrByLocal(el, 'src') || attrByLocal(el, 'href') || '').trim();
  if (!raw) return '';
  let url = '';
  if (/^data:/i.test(raw)) {
    if (/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i.test(raw)) url = raw.replace(/\s+/g, '');
  } else if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && !raw.startsWith('//')) {
    const { pathPart } = splitHrefParts(raw);
    const resolved = resolvePath(dirname(ctx.path), pathPart);
    url = ctx.images.get(normalizeKey(resolved)) || '';
  }
  if (!url) return '';
  const alt = String(attrByLocal(el, 'alt') || '').slice(0, 300);
  const cls = block ? '' : ' class="fb2-inline-img"';
  return `<img${cls} src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async">`;
}

function renderImageFigure(el, ctx) {
  const tag = imageTag(el, ctx, true);
  if (!tag) return '';
  return `<figure class="fb2-figure"${idAttrFor(el, ctx)}>${tag}</figure>`;
}

function renderInline(el, ctx) {
  let out = '';
  for (const node of Array.from(el.childNodes || [])) {
    if (node.nodeType === 3) {
      out += esc(collapseText(node.nodeValue || ''));
    } else if (node.nodeType === 1) {
      const tag = localName(node);
      if (SKIP_TAGS.has(tag)) continue;
      if (INLINE_TAGS.has(tag) || tag === 'img' || tag === 'image') {
        out += renderInlineElement(node, ctx);
      } else {
        // Блочный элемент внутри строчного контекста (например, в ячейке таблицы)
        const inner = renderInline(node, ctx).replace(/\s+/g, ' ').trim();
        if (!inner) continue;
        out += (out && !/\s$/.test(out) ? ' ' : '') + inner + ' ';
      }
    }
  }
  return out;
}

function renderInlineElement(el, ctx) {
  const tag = localName(el);
  if (SKIP_TAGS.has(tag)) return '';
  if (tag === 'br') return '<br>';
  if (tag === 'wbr') return '';
  if (tag === 'img' || tag === 'image') {
    const img = imageTag(el, ctx, false);
    if (!img) return '';
    const id = ctx.assigned.get(el);
    return id && !img.includes(' id="') ? img.replace('<img', `<img id="${esc(id)}"`) : img;
  }
  if (tag === 'a') return renderAnchor(el, ctx);
  const idAttr = idAttrFor(el, ctx);
  let outTag = '';
  if (tag === 'em' || tag === 'i' || tag === 'cite' || tag === 'dfn' || tag === 'var') outTag = 'em';
  else if (tag === 'strong' || tag === 'b') outTag = 'strong';
  else if (tag === 's' || tag === 'strike' || tag === 'del') outTag = 's';
  else if (tag === 'u' || tag === 'ins') outTag = 'u';
  else if (tag === 'sub') outTag = 'sub';
  else if (tag === 'sup') outTag = 'sup';
  else if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') outTag = 'code';
  else if (tag === 'small') outTag = 'small';
  else if (tag === 'q') outTag = 'q';
  else if (['span', 'font', 'big', 'label', 'abbr', 'acronym', 'time', 'data', 'ruby', 'rb',
    'bdi', 'bdo', 'mark'].includes(tag)) outTag = 'span';
  const inner = renderInline(el, ctx);
  if (!inner) return idAttr ? `<span${idAttr}></span>` : '';
  if (outTag) return `<${outTag}${idAttr}>${inner}</${outTag}>`;
  return idAttr ? `<span${idAttr}>${inner}</span>` : inner;
}

function renderAnchor(el, ctx) {
  const href = String(attrByLocal(el, 'href') || '').trim();
  const idAttr = idAttrFor(el, ctx);
  const inner = renderInline(el, ctx).trim();
  const label = inner || (href ? esc(href) : '');
  if (!href) return idAttr ? `<span${idAttr}>${inner}</span>` : inner;
  if (/^https?:\/\//i.test(href)) {
    return `<a class="fb2-link"${idAttr} href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;
  }
  if (/^mailto:/i.test(href)) {
    return `<a class="fb2-link"${idAttr} href="${esc(href)}">${label}</a>`;
  }
  const target = resolveDocTarget(ctx.path, href, ctx);
  if (target) {
    return `<a class="fb2-link"${idAttr} href="#${esc(target)}" data-jump="${esc(target)}">${label}</a>`;
  }
  return idAttr ? `<span${idAttr}>${inner}</span>` : inner;
}

function renderParagraph(el, ctx) {
  const tag = localName(el);
  const idAttr = idAttrFor(el, ctx);
  const text = normSpace(el.textContent || '');
  const imgs = Array.from(el.querySelectorAll('img, image'));
  if (!text && imgs.length) {
    const figs = imgs.map((img) => renderImageFigure(img, ctx)).filter(Boolean).join('');
    if (!figs) return '';
    return idAttr ? `<div class="epub-block"${idAttr}>${figs}</div>` : figs;
  }
  if (!text) {
    const raw = renderInline(el, ctx).trim();
    if (!raw) return idAttr ? `<span${idAttr}></span>` : '';
    const plain = stripTagsForCount(raw.replace(/<br\s*\/?>/gi, ' '));
    if (!plain) {
      if (/\bid="/.test(raw)) return idAttr ? `<div class="epub-block"${idAttr}>${raw}</div>` : raw;
      return idAttr ? `<span${idAttr}></span>` : '';
    }
    if (tag === 'figcaption') return `<figcaption class="fb2-subtitle" data-b="${ctx.block++}"${idAttr}>${raw}</figcaption>`;
    if (tag === 'dt') return `<p class="fb2-p" data-b="${ctx.block++}"${idAttr}><strong>${raw}</strong></p>`;
    return `<p class="fb2-p" data-b="${ctx.block++}"${idAttr}>${raw}</p>`;
  }
  const inner = renderInline(el, ctx).trim();
  if (!inner) return '';
  if (tag === 'figcaption') return `<figcaption class="fb2-subtitle" data-b="${ctx.block++}"${idAttr}>${inner}</figcaption>`;
  if (tag === 'dt') return `<p class="fb2-p" data-b="${ctx.block++}"${idAttr}><strong>${inner}</strong></p>`;
  if (tag === 'dd') return `<p class="fb2-p epub-dd" data-b="${ctx.block++}"${idAttr}>${inner}</p>`;
  return `<p class="fb2-p" data-b="${ctx.block++}"${idAttr}>${inner}</p>`;
}

function renderHeading(el, ctx) {
  const tag = localName(el);
  const origLevel = Number(tag.slice(1)) || 1;
  const outLevel = origLevel === 1 ? 2 : origLevel === 2 ? 3 : 4;
  const inner = renderInline(el, ctx).trim();
  if (!inner) return '';
  return `<h${outLevel} class="fb2-title" data-b="${ctx.block++}"${idAttrFor(el, ctx)}>${inner}</h${outLevel}>`;
}

function renderBlocks(parent, ctx) {
  let out = '';
  let buf = '';
  let hasBuf = false;
  const flush = () => {
    if (!hasBuf) return;
    let inner = buf.trim();
    buf = '';
    hasBuf = false;
    inner = inner.replace(/^(?:<br\s*\/?>\s*)+/i, '').replace(/(?:\s*<br\s*\/?>)+$/i, '').trim();
    if (!inner) return;
    const plain = stripTagsForCount(inner);
    if (!plain && !/<img\b/i.test(inner)) {
      if (/\bid="/.test(inner)) out += inner;
      return;
    }
    out += `<p class="fb2-p" data-b="${ctx.block++}">${inner}</p>`;
  };
  for (const node of Array.from(parent.childNodes || [])) {
    if (node.nodeType === 3) {
      const txt = collapseText(node.nodeValue || '');
      if (!txt.trim()) {
        if (hasBuf) buf += ' ';
        continue;
      }
      buf += esc(txt);
      hasBuf = true;
    } else if (node.nodeType === 1) {
      const tag = localName(node);
      if (SKIP_TAGS.has(tag)) continue;
      if (isInlineInBlockFlow(node)) {
        const html = renderInlineElement(node, ctx);
        if (html) { buf += html; hasBuf = true; }
      } else {
        flush();
        out += renderBlockElement(node, ctx);
      }
    }
  }
  flush();
  return out;
}

function renderContainer(el, ctx) {
  const tag = localName(el);
  const idAttr = idAttrFor(el, ctx);
  const inner = renderBlocks(el, ctx);
  if (!inner) return '';
  if (tag === 'center') return `<div class="epub-center"${idAttr}>${inner}</div>`;
  if (idAttr) return `<div class="epub-block"${idAttr}>${inner}</div>`;
  return inner;
}

function renderBlockquote(el, ctx) {
  const idAttr = idAttrFor(el, ctx);
  const inner = renderBlocks(el, ctx);
  if (!inner) return '';
  return `<blockquote class="fb2-cite"${idAttr}>${inner}</blockquote>`;
}

function renderPre(el, ctx) {
  const text = String(el.textContent || '').replace(/^\n+/, '').replace(/\s+$/, '');
  if (!text.trim()) return '';
  return `<pre class="epub-pre" data-b="${ctx.block++}"${idAttrFor(el, ctx)}>${esc(text)}</pre>`;
}

function renderList(el, ctx, ordered) {
  const idAttr = idAttrFor(el, ctx);
  const tag = ordered ? 'ol' : 'ul';
  let inner = '';
  for (const child of Array.from(el.children || [])) {
    const t = localName(child);
    if (t !== 'li') {
      inner += renderBlockElement(child, ctx);
      continue;
    }
    const liId = idAttrFor(child, ctx);
    const liInner = renderBlocks(child, ctx);
    if (!liInner && !liId) continue;
    inner += `<li${liId}>${liInner}</li>`;
  }
  if (!inner) return '';
  return `<${tag} class="epub-list"${idAttr}>${inner}</${tag}>`;
}

function renderTableEl(el, ctx) {
  const idAttr = idAttrFor(el, ctx);
  const trs = [];
  const collect = (node) => {
    for (const c of Array.from(node.children || [])) {
      const t = localName(c);
      if (t === 'table') continue;
      if (t === 'tr') trs.push(c);
      else if (t === 'thead' || t === 'tbody' || t === 'tfoot') collect(c);
    }
  };
  collect(el);
  let rows = '';
  for (const tr of trs) {
    let cells = '';
    for (const cell of Array.from(tr.children || [])) {
      const ct = localName(cell);
      if (ct !== 'td' && ct !== 'th') continue;
      const spanAttr = (name, max) => {
        const v = parseInt(String(attrByLocal(cell, name) || ''), 10);
        return Number.isFinite(v) && v > 1 && v <= max ? ` ${name}="${v}"` : '';
      };
      const inner = renderInline(cell, ctx).replace(/\s+/g, ' ').trim() || '&nbsp;';
      cells += `<${ct}${spanAttr('colspan', 50)}${spanAttr('rowspan', 200)} data-b="${ctx.block++}"${idAttrFor(cell, ctx)}>${inner}</${ct}>`;
    }
    if (cells) rows += `<tr>${cells}</tr>`;
  }
  if (!rows) return '';
  return `<div class="fb2-table-wrap"${idAttr}><table class="fb2-table">${rows}</table></div>`;
}

function renderFigure(el, ctx) {
  const idAttr = idAttrFor(el, ctx);
  const imgs = Array.from(el.querySelectorAll('img, image'));
  const tags = imgs.map((img) => imageTag(img, ctx, true)).filter(Boolean).join('');
  if (!tags) {
    const inner = renderBlocks(el, ctx);
    if (!inner) return '';
    return idAttr ? `<div class="epub-block"${idAttr}>${inner}</div>` : inner;
  }
  let caps = '';
  for (const cap of childrenByLocal(el, 'figcaption')) {
    const inner = renderInline(cap, ctx).trim();
    if (inner) caps += `<figcaption class="fb2-subtitle" data-b="${ctx.block++}"${idAttrFor(cap, ctx)}>${inner}</figcaption>`;
  }
  if (!caps) {
    const direct = normSpace(Array.from(el.childNodes || [])
      .filter((n) => n.nodeType === 3).map((n) => n.nodeValue || '').join(' '));
    if (direct) caps = `<figcaption class="fb2-subtitle" data-b="${ctx.block++}">${esc(direct)}</figcaption>`;
  }
  return `<figure class="fb2-figure"${idAttr}>${tags}${caps}</figure>`;
}

function renderBlockElement(el, ctx) {
  const tag = localName(el);
  if (SKIP_TAGS.has(tag)) return '';
  if (/^h[1-6]$/.test(tag)) return renderHeading(el, ctx);
  switch (tag) {
    case 'p':
    case 'figcaption':
    case 'dt':
    case 'dd':
    case 'address':
      return renderParagraph(el, ctx);
    case 'blockquote':
      return renderBlockquote(el, ctx);
    case 'pre':
      return renderPre(el, ctx);
    case 'ul':
      return renderList(el, ctx, false);
    case 'ol':
      return renderList(el, ctx, true);
    case 'table':
      return renderTableEl(el, ctx);
    case 'figure':
      return renderFigure(el, ctx);
    case 'img':
    case 'image':
      return renderImageFigure(el, ctx);
    case 'hr':
      return '<hr class="epub-hr">';
    case 'li':
    case 'dl':
    case 'div':
    case 'section':
    case 'article':
    case 'main':
    case 'header':
    case 'footer':
    case 'aside':
    case 'center':
    case 'details':
    case 'summary':
    case 'fieldset':
    case 'legend':
    case 'hgroup':
    case 'menu':
    case 'dir':
    case 'picture':
      return renderContainer(el, ctx);
    default: {
      for (const c of Array.from(el.children || [])) {
        if (!isInlineInBlockFlow(c)) return renderContainer(el, ctx);
      }
      return renderParagraph(el, ctx);
    }
  }
}

/* ============================ Разбор книги EPUB ============================ */

/**
 * Разбирает EPUB (ArrayBuffer / Uint8Array) в те же метаданные и HTML-блоки,
 * что и parseFb2: { meta, html, toc, stats }.
 */
export async function parseEpub(buffer, fileName = '') {
  const u8 = toU8(buffer);
  if (!u8.length) throw new Fb2Error('Файл пуст.');
  if (!isZipMagic(u8)) throw new Fb2Error('Этот файл не похож на книгу EPUB.');
  const zip = openZip(u8);

  /* ---------- container.xml → OPF ---------- */
  const containerBytes = await zip.getBytes('META-INF/container.xml');
  if (!containerBytes) throw new Fb2Error('В EPUB не найден файл META-INF/container.xml.');
  const cdoc = parseXml(decodeText(containerBytes));
  if (!cdoc) throw new Fb2Error('Файл EPUB повреждён: не удалось прочитать container.xml.');
  const rootfiles = byLocal(cdoc, 'rootfile');
  const rootfile = rootfiles.find((r) => /oebps-package\+xml/i.test(attrByLocal(r, 'media-type')))
    || rootfiles[0];
  let opfPath = rootfile ? String(attrByLocal(rootfile, 'full-path') || '').trim() : '';
  if (!opfPath) throw new Fb2Error('Файл EPUB повреждён: не указан основной файл книги.');
  opfPath = resolvePath('', opfPath);
  const opfBytes = await zip.getBytes(opfPath);
  if (!opfBytes) throw new Fb2Error('Файл EPUB повреждён: не найден основной файл книги.');
  const opfText = decodeText(opfBytes);
  const opfDoc = parseXml(opfText) || new DOMParser().parseFromString(opfText, 'text/html');
  if (!opfDoc || localName(opfDoc.documentElement) !== 'package') {
    throw new Fb2Error('Файл EPUB повреждён: не удалось прочитать описание книги.');
  }

  /* ---------- Метаданные ---------- */
  const meta = {
    title: '', authors: [], series: '', genres: [], annotation: '',
    lang: '', date: '', coverBlob: null, encoding: 'utf-8',
  };
  const metadata = firstByLocal(opfDoc, 'metadata') || opfDoc.documentElement;

  for (const el of byLocal(metadata, 'title')) {
    const t = normSpace(el.textContent);
    if (t) { meta.title = t.slice(0, 300); break; }
  }
  const allCreators = [];
  const authorCreators = [];
  for (const el of byLocal(metadata, 'creator')) {
    const name = normSpace(el.textContent);
    if (!name) continue;
    allCreators.push(name.slice(0, 200));
    const role = String(attrByLocal(el, 'role') || '').trim().toLowerCase();
    if (!role || role === 'aut') authorCreators.push(name.slice(0, 200));
  }
  const metaCreators = [];
  let coverId = '';
  let series = '';
  let seriesIndex = '';
  for (const m of byLocal(metadata, 'meta')) {
    const name = String(attrByLocal(m, 'name') || '').trim().toLowerCase();
    const prop = String(attrByLocal(m, 'property') || '').trim().toLowerCase();
    const content = String(attrByLocal(m, 'content') || '').trim();
    const text = normSpace(m.textContent);
    if (name === 'cover' && content) coverId = content;
    else if (name === 'calibre:series' && content) series = content;
    else if (name === 'calibre:series_index' && content) seriesIndex = content;
    else if (prop === 'belongs-to-collection' && !series) series = text || content;
    else if ((prop === 'group-position' || prop === 'calibre:series_index') && !seriesIndex) seriesIndex = text || content;
    else if (prop === 'dcterms:title' && !meta.title) meta.title = (text || content).slice(0, 300);
    else if (prop === 'dcterms:language' && !meta.lang) meta.lang = (text || content).split(/\s+/)[0];
    else if (prop === 'dcterms:creator' && text) metaCreators.push(text.slice(0, 200));
  }
  const creators = (authorCreators.length ? authorCreators : allCreators).concat(
    metaCreators.filter((n) => !(authorCreators.length ? authorCreators : allCreators).includes(n)),
  );
  meta.authors = Array.from(new Set(creators.filter(Boolean))).slice(0, 20);
  if (series) meta.series = (series + (seriesIndex ? ' #' + seriesIndex : '')).slice(0, 200);
  for (const el of byLocal(metadata, 'language')) {
    const v = normSpace(el.textContent).split(/\s+/)[0];
    if (v) { meta.lang = v; break; }
  }
  for (const el of byLocal(metadata, 'date')) {
    const v = normSpace(el.textContent);
    if (v) { meta.date = v.slice(0, 100); break; }
  }
  meta.genres = Array.from(new Set(byLocal(metadata, 'subject').map((el) => normSpace(el.textContent)).filter(Boolean))).slice(0, 20);
  const descEl = firstByLocal(metadata, 'description');
  if (descEl) meta.annotation = stripHtmlToText(descEl.textContent || '').slice(0, 2000);
  meta.lang = String(meta.lang || '').trim().toLowerCase().replace(/_/g, '-');

  /* ---------- Манифест и spine ---------- */
  const manifest = new Map();
  const manifestEl = firstByLocal(opfDoc, 'manifest') || opfDoc;
  for (const itemEl of byLocal(manifestEl, 'item')) {
    const id = String(attrByLocal(itemEl, 'id') || '').trim();
    const href = String(attrByLocal(itemEl, 'href') || '').trim();
    if (!id || !href) continue;
    const path = resolvePath(dirname(opfPath), href);
    const mediaType = String(attrByLocal(itemEl, 'media-type') || '').trim().toLowerCase();
    const properties = String(attrByLocal(itemEl, 'properties') || '').toLowerCase().split(/\s+/).filter(Boolean);
    manifest.set(id, { id, href, path, mediaType, properties });
  }
  if (!manifest.size) throw new Fb2Error('Файл EPUB повреждён: в книге нет списка файлов.');
  const manifestByKey = new Map();
  for (const item of manifest.values()) {
    const k = normalizeKey(item.path);
    if (!manifestByKey.has(k)) manifestByKey.set(k, item);
  }

  // Обложка: properties="cover-image", <meta name="cover">, затем файл с «cover» в имени
  let coverItem = null;
  for (const item of manifest.values()) {
    if (item.properties.includes('cover-image') && isImageItem(item)) { coverItem = item; break; }
  }
  if (!coverItem && coverId) {
    const it = manifest.get(coverId);
    if (it && isImageItem(it)) coverItem = it;
  }
  if (!coverItem) {
    const images = Array.from(manifest.values()).filter(isImageItem);
    coverItem = images.find((it) => /(^|[/_.-])cover([/_.-]|$)|cover[-_]image/i.test(it.path)) || null;
  }
  if (coverItem) {
    try {
      const bytes = await zip.getBytes(coverItem.path);
      const mime = imageMime(coverItem.path, manifestByKey);
      if (bytes && bytes.length && mime && bytes.length <= MAX_IMAGE_BYTES) {
        meta.coverBlob = new Blob([bytes], { type: mime });
      }
    } catch (err) {
      console.warn('Не удалось прочитать обложку EPUB:', err);
    }
  }

  const spineEl = firstByLocal(opfDoc, 'spine');
  const spineTocId = spineEl ? String(attrByLocal(spineEl, 'toc') || '').trim() : '';
  const isContentItem = (it) => {
    if (!it || it.properties.includes('nav')) return false;
    const mt = it.mediaType;
    if (mt === 'application/xhtml+xml' || mt === 'text/html' || mt === 'application/xml' || mt === 'text/xml') return true;
    return /\.(x?html?|htm)$/i.test(it.path);
  };
  const linear = [];
  const nonLinear = [];
  const seenPaths = new Set();
  const addSpine = (arr, it) => {
    if (!it || !isContentItem(it)) return;
    const k = normalizeKey(it.path);
    if (seenPaths.has(k)) return;
    seenPaths.add(k);
    arr.push(it);
  };
  if (spineEl) {
    for (const ref of childrenByLocal(spineEl, 'itemref')) {
      const idref = String(attrByLocal(ref, 'idref') || '').trim();
      const it = manifest.get(idref);
      if (!it) continue;
      const lin = String(attrByLocal(ref, 'linear') || '').toLowerCase();
      addSpine(lin === 'no' ? nonLinear : linear, it);
    }
  }
  let spineItems = linear.length ? linear : nonLinear;
  if (!spineItems.length) {
    for (const it of manifest.values()) addSpine(spineItems, it);
  }
  if (!spineItems.length) throw new Fb2Error('В EPUB не найден текст книги.');

  /* ---------- Главы XHTML ---------- */
  const docs = [];
  for (const item of spineItems) {
    let bytes;
    try { bytes = await zip.getBytes(item.path); } catch (err) { console.warn('Не удалось прочитать главу EPUB:', item.path, err); continue; }
    if (!bytes || !bytes.length) continue;
    const text = decodeText(bytes);
    if (!text.trim()) continue;
    const doc = parseXhtml(text);
    const body = findBody(doc);
    if (!body) continue;
    docs.push({ item, path: item.path, key: normalizeKey(item.path), doc, body });
  }
  if (!docs.length) throw new Fb2Error('В EPUB не найден текст книги.');

  /* ---------- Устойчивые id для ссылок и оглавления ---------- */
  const usedIds = new Set();
  const assigned = new WeakMap();
  const docByPath = new Map();
  const docInfos = [];
  docs.forEach((d, idx) => {
    const wrapperId = makeUniqueId(usedIds, `ep-doc-${idx + 1}`);
    const info = {
      ...d,
      index: idx,
      wrapperId,
      origToNew: new Map(),
      origToNewLower: new Map(),
      headings: [],
    };
    const elements = Array.from(d.body.querySelectorAll('*'));
    for (const el of elements) {
      const tag = localName(el);
      if (SKIP_TAGS.has(tag)) continue;
      let orig = String(attrByLocal(el, 'id') || '').trim();
      if (!orig && (tag === 'a' || tag === 'span')) orig = String(attrByLocal(el, 'name') || '').trim();
      if (!orig) continue;
      if (!info.origToNew.has(orig)) {
        const base = orig.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 60);
        const nid = makeUniqueId(usedIds, `ep-${idx + 1}-${base || 'id'}`);
        info.origToNew.set(orig, nid);
        if (!info.origToNewLower.has(orig.toLowerCase())) info.origToNewLower.set(orig.toLowerCase(), nid);
        assigned.set(el, nid);
      }
    }
    let hCount = 0;
    for (const el of elements) {
      const tag = localName(el);
      if (!/^h[1-6]$/.test(tag)) continue;
      if (!assigned.has(el)) {
        hCount++;
        const nid = makeUniqueId(usedIds, `ep-${idx + 1}-h-${hCount}`);
        assigned.set(el, nid);
      }
      const title = normSpace(el.textContent || '');
      if (title) {
        info.headings.push({
          id: assigned.get(el),
          title: title.slice(0, 300),
          level: Math.min(4, Math.max(0, Number(tag[1]) - 1)),
        });
      }
    }
    docInfos.push(info);
    docByPath.set(info.key, info);
  });

  const ctx = { assigned, images: new Map(), docByPath, path: '', block: 0 };

  /* ---------- Картинки заранее (в data URL) ---------- */
  const loadImage = async (imgPath) => {
    const key = normalizeKey(imgPath);
    if (ctx.images.has(key)) return;
    const mime = imageMime(imgPath, manifestByKey);
    if (!mime) { ctx.images.set(key, ''); return; }
    let bytes = null;
    try { bytes = await zip.getBytes(imgPath); } catch { bytes = null; }
    if (!bytes || !bytes.length || bytes.length > MAX_IMAGE_BYTES) { ctx.images.set(key, ''); return; }
    ctx.images.set(key, `data:${mime};base64,${bytesToBase64(bytes)}`);
  };
  const wantedImages = new Set();
  for (const info of docInfos) {
    for (const el of Array.from(info.body.querySelectorAll('img, image'))) {
      let src = String(attrByLocal(el, 'src') || attrByLocal(el, 'href') || '').trim();
      if (!src || /^data:/i.test(src) || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) continue;
      const { pathPart } = splitHrefParts(src);
      if (!pathPart) continue;
      const p = resolvePath(dirname(info.path), pathPart);
      if (p) wantedImages.add(p);
    }
  }
  for (const p of wantedImages) await loadImage(p);

  /* ---------- Оглавление ---------- */
  let toc = [];
  const manifestItems = Array.from(manifest.values());
  const navItem = manifestItems.find((it) => it.properties.includes('nav'))
    || manifestItems.find((it) => /(^|\/)(nav|toc)\.x?html?$/i.test(it.path) && /html/.test(it.mediaType || ''));
  if (navItem) {
    try {
      const bytes = await zip.getBytes(navItem.path);
      if (bytes) toc = buildTocFromNav(navItem.path, decodeText(bytes), ctx);
    } catch (err) {
      console.warn('Не удалось прочитать оглавление EPUB (nav):', err);
    }
  }
  if (!toc.length) {
    let ncxItem = spineTocId ? manifest.get(spineTocId) : null;
    if (!ncxItem) {
      ncxItem = manifestItems.find((it) => /dtbncx/.test(it.mediaType || '') || /\.ncx$/i.test(it.path));
    }
    if (ncxItem) {
      try {
        const bytes = await zip.getBytes(ncxItem.path);
        if (bytes) toc = buildTocFromNcx(ncxItem.path, decodeText(bytes), ctx);
      } catch (err) {
        console.warn('Не удалось прочитать оглавление EPUB (NCX):', err);
      }
    }
  }
  if (!toc.length) {
    for (const info of docInfos) {
      for (const h of info.headings) toc.push(h);
    }
    if (!toc.length && docInfos.length > 1) {
      docInfos.forEach((info, i) => {
        const first = normSpace(info.body.textContent || '');
        if (!first && !info.body.querySelector('img, image')) return;
        toc.push({ id: info.wrapperId, title: first ? first.slice(0, 80) : `Иллюстрация ${i + 1}`, level: 0 });
      });
    }
  }

  /* ---------- Сборка HTML ---------- */
  const sections = [];
  for (const info of docInfos) {
    ctx.path = info.path;
    const inner = renderBlocks(info.body, ctx);
    if (!inner) continue;
    sections.push(`<section class="fb2-section fb2-section--epub" id="${esc(info.wrapperId)}">${inner}</section>`);
  }
  const html = sections.join('');
  if (!html.trim()) throw new Fb2Error('В книге не найден текст.');

  // Оставляем в оглавлении только ссылки на реально отрисованные элементы
  const presentIds = new Set();
  html.replace(/\bid="([^"]+)"/g, (_, id) => { presentIds.add(id); return ''; });
  toc = toc.filter((t) => t && t.id && t.title && presentIds.has(t.id)).slice(0, MAX_TOC_ENTRIES);

  const plainText = stripTagsForCount(html);
  if (!plainText && !/<img\b/i.test(html)) throw new Fb2Error('В книге не найден текст.');

  if (!meta.title) {
    const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.epub$/i, '').trim();
    meta.title = base || 'Без названия';
  }
  if (!meta.lang) {
    const sample = plainText.slice(0, 4000);
    const cyr = (sample.match(/[А-Яа-яЁё]/g) || []).length;
    const lat = (sample.match(/[A-Za-z]/g) || []).length;
    meta.lang = lat > cyr * 2 && lat > 20 ? 'en' : 'ru';
  }

  return {
    meta,
    html,
    toc,
    stats: { blocks: ctx.block, chars: plainText.length },
  };
}
