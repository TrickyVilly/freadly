// Парсер книг FB2 (XML) → метаданные, оглавление, безопасный HTML для читалки.
// Поддерживает кодировки windows-1251/koi8-r/utf-8/utf-16, FB2 внутри ZIP,
// сноски, стихи, цитаты, таблицы, картинки из <binary>.

const XLINK_NS = 'http://www.w3.org/1999/xlink';

export class Fb2Error extends Error {
  constructor(message) {
    super(message);
    this.name = 'Fb2Error';
  }
}

/* ============================ Кодировки ============================ */

function normalizeEnc(e) {
  if (!e) return '';
  e = String(e).toLowerCase().trim();
  const map = {
    'utf8': 'utf-8', 'utf-8': 'utf-8', 'us-ascii': 'utf-8', 'ascii': 'utf-8',
    'cp1251': 'windows-1251', 'win1251': 'windows-1251', 'windows-1251': 'windows-1251', 'windows1251': 'windows-1251',
    'cp1252': 'windows-1252', 'windows-1252': 'windows-1252',
    'koi8r': 'koi8-r', 'koi8-r': 'koi8-r', 'koi8u': 'koi8-u', 'koi8-u': 'koi8-u',
    'cp866': 'ibm866', 'ibm866': 'ibm866', 'dos-866': 'ibm866',
    'iso-8859-1': 'iso-8859-1', 'latin1': 'iso-8859-1', 'iso8859-1': 'iso-8859-1',
    'iso-8859-5': 'iso-8859-5', 'utf-16': 'utf-16le', 'utf-16le': 'utf-16le', 'utf-16be': 'utf-16be',
  };
  return map[e] || e;
}

function decodeWith(bytes, enc) {
  try { return new TextDecoder(enc, { fatal: false }).decode(bytes); } catch { return null; }
}

function cyrQuality(text) {
  let cyr = 0, latExt = 0, bad = 0, ascii = 0;
  const lim = Math.min(text.length, 30000);
  for (let i = 0; i < lim; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x0400 && c <= 0x04FF) cyr++;
    else if (c === 0xFFFD) bad++;
    else if (c >= 0xC0 && c <= 0xFF) latExt++;
    else if ((c >= 0x41 && c <= 0x7A)) ascii++;
  }
  return cyr * 2 + ascii * 0.2 - latExt * 1.6 - bad * 5;
}

function detectDeclaredEncoding(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 600)));
  const m = head.match(/<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i) || head.match(/encoding\s*=\s*["']([^"']+)["']/i);
  return m ? normalizeEnc(m[1]) : 'utf-8';
}

function encodingCandidates(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return ['utf-8'];
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return ['utf-16le'];
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return ['utf-16be'];

  const declared = detectDeclaredEncoding(bytes);
  const list = [];

  // Книга в UTF-8, но в заголовке ошибочно указана однобайтовая кодировка
  if (!['utf-8', 'utf-16le', 'utf-16be'].includes(declared)) {
    try {
      const strict = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (/<FictionBook/i.test(strict) && /[А-Яа-яЁё]/.test(strict)) list.push('utf-8');
    } catch { /* не UTF-8 */ }
  }

  if (declared === 'iso-8859-1' || declared === 'windows-1252') {
    // Частая ошибка: кириллица в windows-1251, а в заголовке latin1
    const opts = ['windows-1251', 'koi8-r', 'ibm866', 'windows-1252'];
    let best = opts[0], bestScore = -Infinity;
    for (const enc of opts) {
      const t = decodeWith(bytes, enc);
      if (t == null) continue;
      const sc = cyrQuality(t);
      if (sc > bestScore) { bestScore = sc; best = enc; }
    }
    if (!list.includes(best)) list.push(best);
    if (!list.includes(declared)) list.push(declared);
  } else if (declared && !list.includes(declared)) {
    list.push(declared);
  }

  for (const e of [declared, 'utf-8', 'windows-1251', 'koi8-r', 'koi8-u', 'ibm866']) {
    if (e && !list.includes(e)) list.push(e);
  }
  return list;
}

function tryParseXml(text) {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (!doc || !doc.documentElement) return null;
    if (doc.documentElement.localName.toLowerCase() === 'parsererror') return null;
    if (doc.getElementsByTagName('parsererror').length) return null;
    return doc;
  } catch {
    return null;
  }
}

/* ============================ ZIP ============================ */

function decodeZipName(bytes, utf8Flag) {
  if (utf8Flag) return new TextDecoder('utf-8').decode(bytes);
  try { return new TextDecoder('ibm866').decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

async function unzipFirstFb2(buffer) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Fb2Error('Браузер не умеет распаковывать ZIP. Распакуйте архив и добавьте файл .fb2.');
  }
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  if (u8.length < 22) throw new Fb2Error('Архив повреждён или пуст.');

  let eocd = -1;
  const min = Math.max(0, u8.length - 22 - 65535);
  for (let i = u8.length - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Fb2Error('Не удалось прочитать ZIP-архив.');
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
    const flags = dv.getUint16(off + 8, true);
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const uncompSize = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = decodeZipName(u8.subarray(off + 46, off + 46 + nameLen), (flags & 0x800) !== 0);
    entries.push({ name, method, compSize, uncompSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  const usable = entries.filter((e) => !e.name.endsWith('/') && !e.name.startsWith('__MACOSX/') && !/(^|\/)\._/.test(e.name));
  const target = usable.find((e) => /\.fb2$/i.test(e.name)) || usable.find((e) => /\.(xml|txt)$/i.test(e.name)) || usable[0];
  if (!target) throw new Fb2Error('В архиве нет файла книги.');
  if (target.compSize === 0xFFFFFFFF || target.localOff === 0xFFFFFFFF || target.uncompSize === 0xFFFFFFFF) {
    throw new Fb2Error('ZIP-архивы такого размера не поддерживаются.');
  }
  if (target.method !== 0 && target.method !== 8) throw new Fb2Error('Этот способ сжатия ZIP не поддерживается.');
  if (target.localOff + 30 > u8.length || dv.getUint32(target.localOff, true) !== 0x04034b50) {
    throw new Fb2Error('Архив повреждён.');
  }
  const lNameLen = dv.getUint16(target.localOff + 26, true);
  const lExtraLen = dv.getUint16(target.localOff + 28, true);
  const start = target.localOff + 30 + lNameLen + lExtraLen;
  const data = u8.subarray(start, start + target.compSize);
  const baseName = target.name.split('/').pop();

  if (target.method === 0) {
    return { buffer: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), name: baseName };
  }
  try {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const out = await new Response(stream).arrayBuffer();
    return { buffer: out, name: baseName };
  } catch {
    throw new Fb2Error('Не удалось распаковать архив.');
  }
}

/* ============================ Разбор XML ============================ */

const kid = (el, name) => {
  if (!el) return null;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.localName.toLowerCase() === name) return c;
  }
  return null;
};
const kids = (el, name) => {
  const out = [];
  if (!el) return out;
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
    if (c.localName.toLowerCase() === name) out.push(c);
  }
  return out;
};
const textOf = (el) => (el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '');
const xlinkHref = (el) => el.getAttributeNS(XLINK_NS, 'href') || el.getAttribute('l:href') || el.getAttribute('href') || '';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c]);
}

function plainInline(node) {
  if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, ' ');
  if (node.nodeType !== 1) return '';
  let s = '';
  for (const c of node.childNodes) s += plainInline(c);
  const tag = node.localName.toLowerCase();
  if (tag === 'p' || tag === 'br') s += ' ';
  return s;
}
const inlinePlain = (el) => plainInline(el).replace(/\s+/g, ' ').trim();

function authorName(a) {
  const parts = ['first-name', 'middle-name', 'last-name'].map((n) => textOf(kid(a, n))).filter(Boolean);
  if (parts.length) return parts.join(' ');
  return textOf(kid(a, 'nickname'));
}

function resolveBinary(href, binaries, lower) {
  if (!href) return null;
  let id = href.trim().replace(/^#/, '');
  if (binaries.has(id)) return binaries.get(id);
  try {
    const dec = decodeURIComponent(id);
    if (binaries.has(dec)) return binaries.get(dec);
  } catch { /* ignore */ }
  if (lower.has(id.toLowerCase())) return lower.get(id.toLowerCase());
  return null;
}

function binaryToBlob(bin) {
  try {
    const str = atob(bin.base64);
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i);
    return new Blob([bytes], { type: bin.contentType });
  } catch {
    return null;
  }
}

const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp|svg\+xml|avif|bmp)$/i;

function resolveImage(el, ctx) {
  const href = xlinkHref(el);
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href)) return null; // внешние картинки не загружаем
  const bin = resolveBinary(href, ctx.binaries, ctx.lower);
  if (!bin || !IMAGE_TYPES.test(bin.contentType)) return null;
  return `data:${bin.contentType};base64,${bin.base64}`;
}

function origIdOf(el) {
  const raw = (el.getAttribute('id') || '').trim();
  return /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(raw) ? raw : '';
}
function assignId(ctx, preferred) {
  let id = preferred; let n = 2;
  while (ctx.usedIds.has(id)) id = `${preferred}-${n++}`;
  ctx.usedIds.add(id);
  return id;
}
function idAttrFor(el, ctx) {
  const orig = origIdOf(el);
  return orig ? ` id="${assignId(ctx, 'u-' + orig)}"` : '';
}

/* ============================ Рендеринг HTML ============================ */

function renderLink(el, ctx) {
  const href = xlinkHref(el).trim();
  const type = (el.getAttribute('type') || '').toLowerCase();
  const inner = renderInline(el, ctx).trim() || esc(href);
  if (href.startsWith('#')) {
    const frag = href.slice(1).trim();
    const target = origIdOf({ getAttribute: () => frag });
    const jump = target ? 'u-' + target : '';
    return `<a class="fb2-link${type === 'note' ? ' fb2-notelink' : ''}" href="#${esc(jump)}" data-jump="${esc(jump)}">${inner}</a>`;
  }
  if (/^https?:\/\//i.test(href)) {
    return `<a class="fb2-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">${inner}</a>`;
  }
  return `<span class="fb2-link-plain">${inner}</span>`;
}

function renderInline(el, ctx) {
  let out = '';
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) {
      out += esc(n.nodeValue.replace(/\s+/g, ' '));
      continue;
    }
    if (n.nodeType !== 1) continue;
    const tag = n.localName.toLowerCase();
    switch (tag) {
      case 'emphasis': out += `<em>${renderInline(n, ctx)}</em>`; break;
      case 'strong': out += `<strong>${renderInline(n, ctx)}</strong>`; break;
      case 'strikethrough': out += `<s>${renderInline(n, ctx)}</s>`; break;
      case 'sub': out += `<sub>${renderInline(n, ctx)}</sub>`; break;
      case 'sup': out += `<sup>${renderInline(n, ctx)}</sup>`; break;
      case 'code': out += `<code>${renderInline(n, ctx)}</code>`; break;
      case 'style': {
        const name = (n.getAttribute('name') || '').toLowerCase();
        const known = ['italic', 'bold', 'underline'].includes(name);
        out += `<span class="fb2-style"${known ? ` data-style="${name}"` : ''}>${renderInline(n, ctx)}</span>`;
        break;
      }
      case 'a': out += renderLink(n, ctx); break;
      case 'image': {
        const url = resolveImage(n, ctx);
        if (url) out += `<img class="fb2-inline-img" src="${url}" alt="">`;
        break;
      }
      case 'p': {
        const inner = renderInline(n, ctx).trim();
        if (inner) out += ` ${inner} `;
        break;
      }
      case 'br': out += ' '; break;
      default: out += renderInline(n, ctx);
    }
  }
  return out;
}

function renderSectionTitle(el, ctx, hLevel) {
  const inner = renderInline(el, ctx).trim();
  if (!inner) return '';
  return `<h${hLevel} class="fb2-title" data-b="${ctx.block++}">${inner}</h${hLevel}>`;
}

function renderTitleBlock(el, ctx, opts) {
  const inner = renderInline(el, ctx).trim();
  if (!inner) return '';
  if (opts.bodyLevel) {
    const id = assignId(ctx, 'sec-' + ctx.sec++);
    const text = inlinePlain(el);
    if (text) ctx.toc.push({ id, title: text, level: 0 });
    return `<h2 class="fb2-title" id="${id}" data-b="${ctx.block++}">${inner}</h2>`;
  }
  const h = opts.level >= 2 ? 4 : 3;
  return `<h${h} class="fb2-title" data-b="${ctx.block++}">${inner}</h${h}>`;
}

function renderSection(el, ctx, opts) {
  const depth = opts.level || 0;
  const orig = origIdOf(el);
  const id = assignId(ctx, orig ? 'u-' + orig : 'sec-' + ctx.sec++);
  const titles = kids(el, 'title');
  const titleEl = titles[0] || null;
  const titleText = titleEl ? inlinePlain(titleEl) : '';
  if (titleText) ctx.toc.push({ id, title: titleText, level: Math.min(depth, 5) });
  const hLevel = Math.min(4, 2 + Math.min(depth, 2));
  const childOpts = { ...opts, level: depth + 1, bodyLevel: false };
  let inner = '';
  for (const c of Array.from(el.children)) {
    if (c === titleEl) inner += renderSectionTitle(c, ctx, hLevel);
    else inner += renderBlock(c, ctx, childOpts);
  }
  return `<section class="fb2-section fb2-section--l${Math.min(depth + 1, 5)}" id="${id}">${inner}</section>`;
}

function renderPoem(el, ctx, opts) {
  const isPoem = el.localName.toLowerCase() === 'poem';
  let out = '';
  for (const c of Array.from(el.children)) {
    const tag = c.localName.toLowerCase();
    if (tag === 'stanza') out += renderPoem(c, ctx, opts);
    else if (tag === 'title') {
      const inner = renderInline(c, ctx).trim();
      if (inner) out += `<p class="fb2-poem-title" data-b="${ctx.block++}">${inner}</p>`;
    } else if (tag === 'subtitle') {
      const inner = renderInline(c, ctx).trim();
      if (inner) out += `<p class="fb2-subtitle" data-b="${ctx.block++}">${inner}</p>`;
    } else out += renderBlock(c, ctx, opts);
  }
  return `<div class="${isPoem ? 'fb2-poem' : 'fb2-stanza'}">${out}</div>`;
}

function renderTable(el, ctx) {
  let rows = '';
  const collect = (node) => {
    for (const c of Array.from(node.children)) {
      const tag = c.localName.toLowerCase();
      if (tag === 'tr') {
        let cells = '';
        for (const cell of Array.from(c.children)) {
          const ct = cell.localName.toLowerCase();
          if (ct !== 'td' && ct !== 'th') continue;
          const span = (name, max) => {
            const v = parseInt(cell.getAttribute(name) || '', 10);
            return Number.isFinite(v) && v > 1 && v <= max ? ` ${name}="${v}"` : '';
          };
          const inner = renderInline(cell, ctx).trim() || '&nbsp;';
          cells += `<${ct}${span('colspan', 40)}${span('rowspan', 200)} data-b="${ctx.block++}">${inner}</${ct}>`;
        }
        rows += `<tr>${cells}</tr>`;
      } else if (tag === 'tbody' || tag === 'thead' || tag === 'tfoot') collect(c);
    }
  };
  collect(el);
  return `<div class="fb2-table-wrap"><table class="fb2-table">${rows}</table></div>`;
}

function renderBlock(el, ctx, opts) {
  const tag = el.localName.toLowerCase();
  switch (tag) {
    case 'section': return renderSection(el, ctx, opts);
    case 'title': return renderTitleBlock(el, ctx, opts);
    case 'p': {
      const inner = renderInline(el, ctx).trim();
      if (!inner) return '<div class="fb2-empty" aria-hidden="true"></div>';
      return `<p class="fb2-p" data-b="${ctx.block++}"${idAttrFor(el, ctx)}>${inner}</p>`;
    }
    case 'subtitle': {
      const inner = renderInline(el, ctx).trim();
      return inner ? `<p class="fb2-subtitle" data-b="${ctx.block++}"${idAttrFor(el, ctx)}>${inner}</p>` : '';
    }
    case 'empty-line': return '<div class="fb2-empty" aria-hidden="true"></div>';
    case 'epigraph': return `<blockquote class="fb2-epigraph">${renderBlocksFrom(el, ctx, { ...opts, bodyLevel: false })}</blockquote>`;
    case 'cite':
    case 'blockquote': return `<blockquote class="fb2-cite">${renderBlocksFrom(el, ctx, { ...opts, bodyLevel: false })}</blockquote>`;
    case 'annotation': return `<aside class="fb2-annotation">${renderBlocksFrom(el, ctx, { ...opts, bodyLevel: false })}</aside>`;
    case 'poem':
    case 'stanza': return renderPoem(el, ctx, opts);
    case 'v': {
      const inner = renderInline(el, ctx).trim();
      return `<p class="fb2-v" data-b="${ctx.block++}"${idAttrFor(el, ctx)}>${inner || '&nbsp;'}</p>`;
    }
    case 'text-author': {
      const inner = renderInline(el, ctx).trim();
      return inner ? `<p class="fb2-text-author" data-b="${ctx.block++}">${inner}</p>` : '';
    }
    case 'date': {
      const inner = renderInline(el, ctx).trim();
      return inner ? `<p class="fb2-date" data-b="${ctx.block++}">${inner}</p>` : '';
    }
    case 'image': {
      const url = resolveImage(el, ctx);
      return url ? `<figure class="fb2-figure"><img src="${url}" alt=""></figure>` : '';
    }
    case 'table': return renderTable(el, ctx);
    case 'a': {
      const inner = renderInline(el, ctx).trim();
      return inner ? `<p class="fb2-p" data-b="${ctx.block++}">${inner}</p>` : '';
    }
    case 'code': {
      const inner = renderInline(el, ctx).trim();
      return inner ? `<p class="fb2-p" data-b="${ctx.block++}"><code>${inner}</code></p>` : '';
    }
    default: {
      if (el.firstElementChild) return renderBlocksFrom(el, ctx, { ...opts, bodyLevel: false });
      const inner = renderInline(el, ctx).trim();
      return inner ? `<p class="fb2-p" data-b="${ctx.block++}">${inner}</p>` : '';
    }
  }
}

function renderBlocksFrom(el, ctx, opts) {
  let out = '';
  for (const c of Array.from(el.children)) out += renderBlock(c, ctx, opts);
  return out;
}

/* ============================ Сборка книги ============================ */

function buildBook(doc, fileName, encoding) {
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== 'fictionbook') {
    throw new Fb2Error('Этот файл не похож на книгу FB2.');
  }

  // Бинарные данные (картинки)
  const binaries = new Map();
  const lower = new Map();
  for (const b of Array.from(root.children)) {
    if (b.localName.toLowerCase() !== 'binary') continue;
    const id = (b.getAttribute('id') || '').trim();
    if (!id) continue;
    let ct = (b.getAttribute('content-type') || 'application/octet-stream').trim().toLowerCase();
    if (ct === 'image/jpg') ct = 'image/jpeg';
    if (ct === 'image/svg') ct = 'image/svg+xml';
    const base64 = (b.textContent || '').replace(/[^A-Za-z0-9+/=]/g, '');
    if (!base64) continue;
    const rec = { contentType: ct, base64 };
    binaries.set(id, rec);
    lower.set(id.toLowerCase(), rec);
  }

  // Метаданные
  const desc = kid(root, 'description');
  const titleInfo = kid(desc, 'title-info');
  const docInfo = kid(desc, 'document-info');
  const meta = {
    title: textOf(kid(titleInfo, 'book-title')),
    authors: titleInfo ? kids(titleInfo, 'author').map(authorName).filter(Boolean) : [],
    series: '', genres: [], annotation: '', lang: '', date: '', coverBlob: null, encoding: encoding || '',
  };
  if (titleInfo) {
    const seq = kid(titleInfo, 'sequence');
    if (seq) {
      meta.series = (seq.getAttribute('name') || '').trim();
      const num = (seq.getAttribute('number') || '').trim();
      if (meta.series && num) meta.series += ' #' + num;
    }
    meta.genres = kids(titleInfo, 'genre').map(textOf).filter(Boolean);
    meta.lang = textOf(kid(titleInfo, 'lang')).toLowerCase();
    meta.date = textOf(kid(titleInfo, 'date'));
    const ann = kid(titleInfo, 'annotation');
    if (ann) {
      const parts = [];
      for (const c of Array.from(ann.children)) {
        const tag = c.localName.toLowerCase();
        if (tag === 'image' || tag === 'empty-line') continue;
        const t = inlinePlain(c);
        if (t) parts.push(t);
      }
      meta.annotation = (parts.length ? parts.join('\n') : inlinePlain(ann)).slice(0, 2000);
    }
    let coverBin = null;
    const coverPage = kid(titleInfo, 'coverpage');
    if (coverPage) {
      for (const img of Array.from(coverPage.getElementsByTagNameNS('*', 'image'))) {
        const bin = resolveBinary(xlinkHref(img), binaries, lower);
        if (bin && IMAGE_TYPES.test(bin.contentType)) { coverBin = bin; break; }
      }
    }
    if (!coverBin) {
      for (const bin of binaries.values()) {
        if (IMAGE_TYPES.test(bin.contentType)) { coverBin = bin; break; }
      }
    }
    if (coverBin) {
      const blob = binaryToBlob(coverBin);
      if (blob) meta.coverBlob = blob;
    }
  }
  if (!meta.title && fileName) {
    meta.title = fileName.replace(/\.fb2$/i, '').replace(/\.(xml|txt|zip)$/i, '').trim() || 'Без названия';
  }
  if (!meta.title) meta.title = 'Без названия';

  // Текст
  const bodies = kids(root, 'body');
  if (!bodies.length) throw new Fb2Error('В книге не найден текст.');
  const ctx = { block: 0, sec: 0, toc: [], usedIds: new Set(), binaries, lower };
  const parts = [];
  bodies.forEach((body, index) => {
    const name = (body.getAttribute('name') || '').trim().toLowerCase();
    const isNotes = name === 'notes' || name === 'comments';
    let inner = '';
    const hasOwnTitle = kids(body, 'title').length > 0;
    if (isNotes && !hasOwnTitle) {
      const label = name === 'comments' ? 'Комментарии' : 'Примечания';
      const id = assignId(ctx, 'sec-notes' + (index > 0 ? '-' + index : ''));
      ctx.toc.push({ id, title: label, level: 0 });
      inner += `<h2 class="fb2-title fb2-title--notes" id="${id}" data-b="${ctx.block++}">${esc(label)}</h2>`;
    }
    const opts = { level: isNotes ? 1 : 0, bodyLevel: true };
    for (const c of Array.from(body.children)) inner += renderBlock(c, ctx, opts);
    parts.push(`<div class="fb2-body${isNotes ? ' fb2-body--notes' : ''}">${inner}</div>`);
  });
  if (!ctx.block) throw new Fb2Error('В книге не найден текст.');
  const html = parts.join('');
  const chars = html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').length;
  return { meta, html, toc: ctx.toc, stats: { blocks: ctx.block, chars } };
}

/**
 * Разбирает содержимое FB2 (ArrayBuffer / Uint8Array).
 * @returns {{meta: object, html: string, toc: Array<{id:string,title:string,level:number}>, stats: object}}
 */
export function parseFb2(buffer, fileName = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (!bytes.length) throw new Fb2Error('Файл пуст.');
  let sawForeignRoot = false;
  for (const enc of encodingCandidates(bytes)) {
    const text = decodeWith(bytes, enc);
    if (text == null) continue;
    if (enc === 'utf-8' && text.includes('\uFFFD')) continue; // битые символы — пробуем другую кодировку
    const doc = tryParseXml(text);
    if (!doc) continue;
    if (doc.documentElement.localName.toLowerCase() !== 'fictionbook') { sawForeignRoot = true; continue; }
    return buildBook(doc, fileName, enc);
  }
  if (sawForeignRoot) throw new Fb2Error('Этот файл не похож на книгу FB2.');
  throw new Fb2Error('Не удалось разобрать файл. Возможно, он повреждён или это не FB2.');
}

function isZip(buffer) {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B && (u8[2] === 0x03 || u8[2] === 0x05 || u8[2] === 0x07);
}

/**
 * Загружает FB2 из файла или ZIP-архива и сразу разбирает его.
 * @returns {Promise<{parsed: object, source: {data: ArrayBuffer, name: string}}>}
 */
export async function readFb2(buffer, fileName = '') {
  let data = buffer;
  let name = fileName;
  if (isZip(buffer)) {
    const un = await unzipFirstFb2(buffer);
    data = un.buffer;
    name = un.name || fileName.replace(/\.zip$/i, '');
  }
  const parsed = parseFb2(data, name);
  return { parsed, source: { data, name } };
}
