// Нативный мост для Android-приложения (Capacitor).
// Собирается esbuild в www/js/native-bridge.js и загружается только внутри приложения.
// В обычном браузере (PWA) файл не используется.

import { Capacitor, registerPlugin } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const WebDav = registerPlugin('WebDav');

if (Capacitor.isNativePlatform()) {
  const safeFileName = (name) => {
    const base = String(name || 'file.txt').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
    return base || 'file.txt';
  };

  window.StranicaNative = {
    platform: Capacitor.getPlatform(),

    /**
     * Записывает текст в кэш приложения и открывает системное меню «Поделиться»,
     * откуда файл можно сохранить в «Файлы», Drive или отправить другому приложению.
     * Отмена меню не считается ошибкой.
     * @returns {Promise<{uri: string, canceled: boolean}>}
     */
    async saveTextFile(fileName, text) {
      const name = safeFileName(fileName);
      const res = await Filesystem.writeFile({
        path: `exports/${name}`,
        data: String(text),
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        recursive: true,
      });
      try {
        await Share.share({
          title: name,
          dialogTitle: 'Сохранить или отправить файл',
          files: [res.uri],
        });
        return { uri: res.uri, canceled: false };
      } catch (err) {
        const msg = String((err && (err.message || err.errorMessage)) || err || '');
        if (/cancel/i.test(msg)) return { uri: res.uri, canceled: true };
        throw err;
      }
    },

    /**
     * Открывает системное меню «Поделиться» с текстом цитаты.
     * Отмена меню не считается ошибкой.
     * @returns {Promise<{canceled: boolean}>}
     */
    async shareText({ title = '', text = '', dialogTitle = 'Поделиться' } = {}) {
      try {
        await Share.share({
          title: String(title || ''),
          text: String(text ?? ''),
          dialogTitle: String(dialogTitle || 'Поделиться'),
        });
        return { canceled: false };
      } catch (err) {
        const msg = String((err && (err.message || err.errorMessage)) || err || '');
        if (/cancel/i.test(msg)) return { canceled: true };
        throw err;
      }
    },

    /**
     * Запрос к WebDAV (PROPFIND, GET, PUT, MKCOL и т.п.) в обход CORS WebView.
     * Заголовки (включая Authorization) и тело передаются как есть.
     * @returns {Promise<{status: number, headers: object, body: string}>}
     */
    async webdav(options = {}) {
      return WebDav.request({
        url: String(options.url || ''),
        method: String(options.method || 'GET').toUpperCase(),
        headers: options.headers || {},
        body: options.body == null ? null : String(options.body),
        responseType: options.responseType === 'base64' ? 'base64' : 'text',
      });
    },
  };
}
