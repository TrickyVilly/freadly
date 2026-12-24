// Точка входа: маршрутизация «библиотека ↔ читалка», тема, service worker

import { loadSettings, applyAppearance } from './settings.js';
import { mountLibrary } from './library.js';
import { mountReader } from './reader.js';
import { isNativeApp } from './platform.js';

const app = document.getElementById('app');
const settings = loadSettings();
applyAppearance(settings.theme);

let cleanupCurrent = null;
let routeSeq = 0;

function parseRoute() {
  const hash = location.hash || '#/';
  const m = hash.match(/^#\/read\/(.+)$/);
  if (m) {
    try { return { name: 'read', id: decodeURIComponent(m[1]) }; } catch { return { name: 'library' }; }
  }
  return { name: 'library' };
}

function showFatal(message) {
  app.replaceChildren();
  const box = document.createElement('div');
  box.className = 'reader-loading';
  const inner = document.createElement('div');
  inner.className = 'reader-error';
  const b = document.createElement('b');
  b.textContent = 'Что-то пошло не так';
  const p = document.createElement('p');
  p.textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-primary';
  btn.textContent = 'Перезагрузить';
  btn.addEventListener('click', () => location.reload());
  inner.append(b, p, btn);
  box.append(inner);
  app.append(box);
}

async function route() {
  const seq = ++routeSeq;
  const prev = cleanupCurrent;
  cleanupCurrent = null;
  if (prev) {
    try { prev(); } catch (err) { console.error(err); }
  }

  const r = parseRoute();
  try {
    if (r.name === 'read') {
      const cleanup = await mountReader(app, r.id, settings);
      if (seq !== routeSeq) {
        try { if (typeof cleanup === 'function') cleanup(); } catch { /* ignore */ }
        return;
      }
      cleanupCurrent = typeof cleanup === 'function' ? cleanup : null;
    } else {
      applyAppearance(settings.theme);
      document.body.classList.remove('is-reader');
      document.title = 'Freadly — читалка книг';
      const cleanup = await mountLibrary(app, settings);
      if (seq !== routeSeq) {
        try { if (typeof cleanup === 'function') cleanup(); } catch { /* ignore */ }
        return;
      }
      cleanupCurrent = typeof cleanup === 'function' ? cleanup : null;
    }
  } catch (err) {
    console.error('Ошибка маршрута:', err);
    if (seq !== routeSeq) return;
    showFatal('Не удалось открыть раздел приложения. Попробуйте перезагрузить страницу.');
  }
}

function registerServiceWorker() {
  if (isNativeApp()) return; // в Android-приложении файлы уже внутри APK, сеть не нужна
  if (!('serviceWorker' in navigator)) return;
  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (!secure) return; // service worker работает только на HTTPS или localhost
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service worker не зарегистрирован:', err);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

async function boot() {
  // Прямая ссылка на книгу: добавляем в историю библиотеку, чтобы «Назад» вела на полку
  if (/^#\/read\//.test(location.hash)) {
    const target = location.hash;
    history.replaceState(null, '', location.pathname + location.search + '#/');
    history.pushState(null, '', target);
  }
  window.addEventListener('hashchange', () => { route(); });
  await route();
  registerServiceWorker();
}

boot();
