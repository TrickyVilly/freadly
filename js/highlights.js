// Выделения и цитаты в тексте книги: применяем как <mark> поверх HTML читалки.
// Якорь хранится как позиции в блоках [data-b]: {start:{b,o}, end:{b,o}}.
// Выделения/заметки подсвечиваются фоном (mark.hl), цитаты — цветной линией снизу (mark.qt).

export const HL_COLORS = ['yellow', 'green', 'blue', 'pink'];
export const HL_COLOR_VALUES = { yellow: '#f2bd1d', green: '#35b268', blue: '#4f93e8', pink: '#e26aa4' };
export const HL_COLOR_LABELS = { yellow: 'Жёлтый', green: 'Зелёный', blue: 'Синий', pink: 'Розовый' };
export const QUOTE_DEFAULT_COLOR = 'yellow';

/** Снимает все <mark class="hl"> и <mark class="qt"> и восстанавливает исходные текстовые узлы. */
export function clearMarks(content) {
  const marks = Array.from(content.querySelectorAll('mark.hl, mark.qt'));
  for (const m of marks) {
    const parent = m.parentNode;
    if (!parent) continue;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
  }
  content.normalize();
}

function wrapSegment(block, from, to, item, kind) {
  if (to <= from) return;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let pos = 0;
  for (const node of nodes) {
    const len = node.nodeValue.length;
    const nodeStart = pos;
    const nodeEnd = pos + len;
    pos = nodeEnd;
    if (len === 0 || nodeEnd <= from || nodeStart >= to) continue;
    const s = Math.max(0, from - nodeStart);
    const e = Math.min(len, to - nodeStart);
    if (e <= s) continue;
    let target = node;
    if (s > 0) target = target.splitText(s);
    if (e - s < target.nodeValue.length) target.splitText(e - s);
    const mark = document.createElement('mark');
    if (kind === 'quote') {
      mark.className = 'qt qt--' + item.color;
      mark.dataset.qt = item.id;
    } else {
      mark.className = 'hl hl--' + item.color;
      mark.dataset.hl = item.id;
      if (item.note && item.note.trim()) mark.dataset.note = '1';
    }
    target.parentNode.insertBefore(mark, target);
    mark.appendChild(target);
  }
}

function applyItems(content, items, kind) {
  const sorted = [...items].sort((a, b) => a.start.b - b.start.b || a.start.o - b.start.o);
  for (const item of sorted) {
    for (let b = item.start.b; b <= item.end.b; b++) {
      const block = content.querySelector(`[data-b="${b}"]`);
      if (!block) continue;
      const len = block.textContent.length;
      const s = b === item.start.b ? item.start.o : 0;
      const e = b === item.end.b ? item.end.o : len;
      if (e <= 0 || s >= len) continue;
      wrapSegment(block, Math.max(0, Math.min(s, len)), Math.max(0, Math.min(e, len)), item, kind);
    }
  }
}

/** Полностью перерисовывает выделения и цитаты книги. */
export function applyHighlights(content, highlights = [], quotes = []) {
  clearMarks(content);
  applyItems(content, highlights || [], 'highlight');
  applyItems(content, quotes || [], 'quote');
}

export function blockOf(node, content) {
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el || !content.contains(el)) return null;
  return el.closest('[data-b]');
}

/** Позиция курсора (container, offset) в виде числа символов от начала блока. */
export function offsetInBlock(block, container, offset) {
  const r = document.createRange();
  r.setStart(block, 0);
  try { r.setEnd(container, offset); } catch { return 0; }
  return r.toString().length;
}

/** Превращает Range в якорь выделения. Возвращает null, если выделение вне блоков. */
export function selectionAnchor(range, content) {
  if (!range || range.collapsed) return null;
  if (!content.contains(range.startContainer) || !content.contains(range.endContainer)) return null;
  const sb = blockOf(range.startContainer, content);
  const eb = blockOf(range.endContainer, content);
  if (!sb || !eb) return null;
  const start = { b: Number(sb.dataset.b), o: offsetInBlock(sb, range.startContainer, range.startOffset) };
  const end = { b: Number(eb.dataset.b), o: offsetInBlock(eb, range.endContainer, range.endOffset) };
  if (start.b > end.b || (start.b === end.b && start.o >= end.o)) return null;
  const text = range.toString().replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return { start, end, text };
}

export function escapeSelector(value) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}

export function setActiveHighlight(content, id) {
  content.querySelectorAll('mark.hl.is-active').forEach((m) => m.classList.remove('is-active'));
  if (!id) return;
  content.querySelectorAll(`mark.hl[data-hl="${escapeSelector(id)}"]`).forEach((m) => m.classList.add('is-active'));
}

export function setActiveQuote(content, id) {
  content.querySelectorAll('mark.qt.is-active').forEach((m) => m.classList.remove('is-active'));
  if (!id) return;
  content.querySelectorAll(`mark.qt[data-qt="${escapeSelector(id)}"]`).forEach((m) => m.classList.add('is-active'));
}
