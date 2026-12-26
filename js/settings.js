// Настройки чтения и внешнего вида (хранятся в localStorage)

const KEY = 'stranica.settings.v1';

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'light',      // light | sepia | dark | night
  fontSize: 20,        // px
  fontFamily: 'serif', // serif | sans
  lineHeight: 1.65,    // 1.4 | 1.65 | 1.9
  justify: true,
  pageMode: 'scroll',  // scroll — прокрутка, slide — сдвиг страниц касанием по краям
});

export const FONT_SIZE_MIN = 14;
export const FONT_SIZE_MAX = 32;

const THEMES = ['light', 'sepia', 'dark', 'night'];
const FAMILIES = ['serif', 'sans'];
const PAGE_MODES = ['scroll', 'slide'];

export function loadSettings() {
  const s = { ...DEFAULT_SETTINGS };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (raw && typeof raw === 'object') {
      if (THEMES.includes(raw.theme)) s.theme = raw.theme;
      if (Number.isFinite(raw.fontSize)) s.fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(raw.fontSize)));
      if (FAMILIES.includes(raw.fontFamily)) s.fontFamily = raw.fontFamily;
      if (Number.isFinite(raw.lineHeight)) s.lineHeight = Math.min(2.1, Math.max(1.25, raw.lineHeight));
      if (typeof raw.justify === 'boolean') s.justify = raw.justify;
      if (PAGE_MODES.includes(raw.pageMode)) s.pageMode = raw.pageMode;
    }
  } catch { /* повреждённые настройки — берём значения по умолчанию */ }
  return s;
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* приватный режим — не страшно */ }
}

export function appearanceFor(theme) {
  if (theme === 'dark' || theme === 'night') return 'dark';
  if (theme === 'sepia') return 'sepia';
  return 'light';
}

const THEME_COLORS = { light: '#f3eee4', sepia: '#efe4cf', dark: '#131211' };

export function applyAppearance(theme) {
  const appearance = appearanceFor(theme);
  document.documentElement.dataset.appearance = appearance;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[appearance]);
}
