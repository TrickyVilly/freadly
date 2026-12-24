// Определение среды выполнения: обычный браузер (PWA) или нативное приложение Capacitor

/** true, если страница открыта внутри Android-приложения «Страница» (WebView Capacitor). */
export function isNativeApp() {
  try {
    const cap = typeof window !== 'undefined' ? window.Capacitor : null;
    return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
  } catch {
    return false;
  }
}
