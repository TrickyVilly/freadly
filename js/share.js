// Копирование и отправка текста: Web Share API в браузере, Capacitor Share в Android.

import { isNativeApp } from './platform.js';

let bridgePromise = null;

async function getNativeBridge() {
  if (!isNativeApp()) return null;
  if (window.StranicaNative) return window.StranicaNative;
  if (!bridgePromise) {
    bridgePromise = import('./native-bridge.js')
      .then(() => window.StranicaNative || null)
      .catch((err) => {
        console.warn('Нативный мост не загружен:', err);
        return null;
      });
  }
  return bridgePromise;
}

/** Копирует текст в буфер обмена (Clipboard API, запасной способ — execCommand). */
export async function copyText(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* ниже — запасной способ */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Делится текстом. В Android — системное меню «Поделиться», в браузере — Web Share API,
 * а если он недоступен, текст копируется в буфер обмена.
 * @returns {Promise<{mode: 'native'|'web-share'|'copy', canceled: boolean}>}
 */
export async function shareText({ title = '', text = '', dialogTitle = 'Поделиться' } = {}) {
  const value = String(text ?? '');
  if (isNativeApp()) {
    const bridge = await getNativeBridge();
    if (bridge && typeof bridge.shareText === 'function') {
      const res = await bridge.shareText({ title, text: value, dialogTitle });
      return { mode: 'native', canceled: !!(res && res.canceled) };
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: title || undefined, text: value });
      return { mode: 'web-share', canceled: false };
    } catch (err) {
      if (err && err.name === 'AbortError') return { mode: 'web-share', canceled: true };
      // Например, NotSupportedError или запрет без жеста — пробуем скопировать.
    }
  }
  const copied = await copyText(value);
  if (copied) return { mode: 'copy', canceled: false };
  throw new Error('Не удалось открыть меню «Поделиться» или скопировать текст.');
}
