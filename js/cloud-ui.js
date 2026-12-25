// Интерфейс облака (только Android): подключение WebDAV, выбор папки с книгами, синхронизация.

import {
  loadCloudConfig, updateCloudConfig, isCloudConfigured, testWebDavConnection, listWebDavFolders,
  syncCloud, disconnectCloud, cloudErrorMessage,
} from './cloud.js';
import { icon, esc, toast, confirmDialog, openSheet, formatDate } from './ui.js';

function normalizePickerPath(p) {
  let s = String(p || '/').trim();
  if (!s.startsWith('/')) s = '/' + s;
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}

function reportSummary(r) {
  const parts = [];
  if (r.books.skipped) {
    parts.push('Книги из папки не обновлялись — папка не выбрана');
  } else {
    parts.push(`Книг на Диске: ${r.books.remote}`);
    if (r.books.added) parts.push(`добавлено: ${r.books.added}`);
    if (r.books.updated) parts.push(`обновлено: ${r.books.updated}`);
    if (r.books.removed) parts.push(`убрано: ${r.books.removed}`);
  }
  if (!r.pushed && !r.pulled) parts.push('записи уже актуальны');
  else {
    if (r.pushed) parts.push('изменения сохранены на Диске');
    if (r.pulled) parts.push('применены изменения из общего файла');
  }
  return parts.join(' · ');
}

export function openCloudSheet({ theme = '', onLibraryChanged = null } = {}) {
  const rootEl = document.createElement('div');
  rootEl.className = 'cloud-root';
  const handle = openSheet({
    title: 'Яндекс Диск', theme, body: rootEl, labelledBy: 'sheetTitleCloud',
  });
  const titleEl = handle.sheet.querySelector('.sheet-title-text');

  let cfg = loadCloudConfig();
  let busy = false;
  let pickerPath = '/';
  let folderSeq = 0;
  let statusMsg = '';
  let statusKind = '';

  const setTitle = (t) => { if (titleEl) titleEl.textContent = t; };
  const setView = (node) => {
    rootEl.replaceChildren(node);
    if (handle.bodyEl) handle.bodyEl.scrollTop = 0;
  };
  const notifyLibrary = async () => {
    if (typeof onLibraryChanged !== 'function') return;
    try { await onLibraryChanged(); } catch (err) { console.warn('Обновление библиотеки:', err); }
  };

  /* ---------- Подключение ---------- */

  function renderConnect() {
    setTitle('Яндекс Диск');
    handle.setCount(null);
    cfg = loadCloudConfig();
    const form = document.createElement('form');
    form.className = 'cloud-form';
    form.noValidate = true;
    form.innerHTML = `
      <p class="backup-lead">Подключите Яндекс Диск по WebDAV: приложение будет читать книги из выбранной папки и синхронизировать прогресс, заметки, цитаты, закладки и полки между устройствами.</p>
      <label class="cloud-field"><span>Адрес WebDAV</span>
        <input type="url" name="server" value="${esc(cfg.server || 'https://webdav.yandex.ru')}" placeholder="https://webdav.yandex.ru" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="url">
      </label>
      <label class="cloud-field"><span>Логин</span>
        <input type="text" name="login" value="${esc(cfg.login || '')}" placeholder="логин на Яндексе" autocomplete="username" autocapitalize="off" spellcheck="false">
      </label>
      <label class="cloud-field"><span>Пароль приложения</span>
        <input type="password" name="password" value="" placeholder="пароль для WebDAV" autocomplete="current-password">
      </label>
      <p class="cloud-hint">Для Яндекс Диска создайте пароль приложения: <a href="https://id.yandex.ru/security/app-passwords" target="_blank" rel="noopener">Яндекс ID → Пароли приложений</a> → «WebDAV-клиент для Яндекс Диска». Обычный пароль от аккаунта не подойдёт.</p>
      <p class="cloud-error" role="alert" hidden></p>
      <button type="submit" class="btn btn-primary cloud-submit">${icon('cloud')}<span>Подключиться</span></button>
      <p class="cloud-hint cloud-hint--small">Логин и пароль хранятся только на этом устройстве и передаются только на указанный сервер WebDAV.</p>`;
    setView(form);
    const errEl = form.querySelector('.cloud-error');
    const submit = form.querySelector('.cloud-submit');
    const showErr = (msg) => { errEl.textContent = msg || ''; errEl.hidden = !msg; };
    form.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('input', () => { if (!errEl.hidden) showErr(''); });
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const fd = new FormData(form);
      const server = String(fd.get('server') || '').trim();
      const login = String(fd.get('login') || '').trim();
      const password = String(fd.get('password') || '');
      busy = true;
      submit.disabled = true;
      const label = submit.querySelector('span');
      if (label) label.textContent = 'Проверяю…';
      showErr('');
      try {
        const tested = await testWebDavConnection({ server, login, password });
        if (handle.isClosed()) return;
        cfg = updateCloudConfig({
          server: tested.server, login: tested.login, password: tested.password, lastSyncError: '',
        });
        statusMsg = '';
        statusKind = '';
        busy = false;
        toast('Яндекс Диск подключён', { iconName: 'check', duration: 2000 });
        if (!cfg.bookFolder) await openFolderPicker('/');
        else renderMain();
      } catch (err) {
        if (handle.isClosed()) return;
        showErr(cloudErrorMessage(err));
      } finally {
        busy = false;
        if (submit.isConnected) {
          submit.disabled = false;
          const l = submit.querySelector('span');
          if (l) l.textContent = 'Подключиться';
        }
      }
    });
  }

  /* ---------- Основной экран ---------- */

  function renderMain() {
    setTitle('Яндекс Диск');
    handle.setCount(null);
    cfg = loadCloudConfig();
    if (!isCloudConfigured(cfg)) { renderConnect(); return; }
    const el = document.createElement('div');
    el.className = 'cloud-panel-inner';
    const folderLabel = cfg.bookFolder ? (cfg.bookFolder === '/' ? 'Корень Диска' : cfg.bookFolder) : 'не выбрана';
    const syncPath = (cfg.syncDir === '/' ? '' : cfg.syncDir) + '/freadly-sync.json';
    el.innerHTML = `
      <p class="backup-lead">Яндекс Диск подключён. Книги читаются из выбранной папки, а прогресс, заметки, цитаты, закладки и полки синхронизируются между устройствами.</p>
      <div class="cloud-rows">
        <div class="cloud-row">
          <div class="cloud-row-main"><span>Аккаунт</span><b>${esc(cfg.login)}</b><small>${esc(cfg.server)}</small></div>
        </div>
        <div class="cloud-row">
          <div class="cloud-row-main"><span>Папка с книгами</span><b>${esc(folderLabel)}</b><small>${cfg.bookFolder ? 'Книги и подпапки на Диске' : 'Выберите папку, чтобы увидеть книги в библиотеке'}</small></div>
          <button type="button" class="btn btn-secondary btn-sm" data-cloud="pick"${busy ? ' disabled' : ''}>${icon('folder')}<span>${cfg.bookFolder ? 'Изменить' : 'Выбрать'}</span></button>
        </div>
        <div class="cloud-row">
          <div class="cloud-row-main"><span>Синхронизация</span><b>${esc(cfg.lastSyncAt ? formatDate(cfg.lastSyncAt) : 'ещё не выполнялась')}</b><small>${esc(syncPath)}</small></div>
          <button type="button" class="btn btn-primary btn-sm" data-cloud="sync"${busy ? ' disabled' : ''}>${icon('refresh')}<span>${busy ? 'Синхронизация…' : 'Синхронизировать'}</span></button>
        </div>
      </div>
      ${statusMsg ? `<p class="cloud-status ${statusKind === 'err' ? 'is-err' : 'is-ok'}">${esc(statusMsg)}</p>` : ''}
      ${cfg.lastSyncError && !statusMsg ? `<p class="cloud-status is-err">${esc(cfg.lastSyncError)}</p>` : ''}
      <div class="cloud-actions">
        <button type="button" class="btn btn-danger-ghost" data-cloud="disconnect"${busy ? ' disabled' : ''}>${icon('trash')}<span>Отключить</span></button>
      </div>`;
    setView(el);
  }

  async function runSync() {
    if (busy) return null;
    busy = true;
    statusMsg = 'Синхронизирую…';
    statusKind = '';
    renderMain();
    try {
      const report = await syncCloud();
      statusMsg = reportSummary(report);
      statusKind = 'ok';
      busy = false;
      if (!handle.isClosed()) renderMain();
      await notifyLibrary();
      return report;
    } catch (err) {
      statusMsg = cloudErrorMessage(err);
      statusKind = 'err';
      busy = false;
      if (!handle.isClosed()) renderMain();
      return null;
    }
  }

  async function handleDisconnect() {
    if (busy) return;
    const ok = await confirmDialog({
      title: 'Отключить Яндекс Диск?',
      message: 'Логин и пароль приложения будут удалены с устройства. Скачанные книги, заметки, цитаты и полки останутся; синхронизация прекратится.',
      confirmLabel: 'Отключить',
      cancelLabel: 'Отмена',
      danger: true,
      theme,
    });
    if (!ok || handle.isClosed()) return;
    busy = true;
    try {
      await disconnectCloud();
      cfg = loadCloudConfig();
      statusMsg = '';
      statusKind = '';
      toast('Облако отключено', { iconName: 'cloud', duration: 2000 });
      await notifyLibrary();
      busy = false;
      if (!handle.isClosed()) renderMain();
    } catch (err) {
      busy = false;
      statusMsg = cloudErrorMessage(err);
      statusKind = 'err';
      if (!handle.isClosed()) renderMain();
    }
  }

  /* ---------- Выбор папки с книгами ---------- */

  async function openFolderPicker(startPath = '/') {
    if (busy) return;
    pickerPath = normalizePickerPath(startPath);
    await renderFolder();
  }

  async function renderFolder() {
    setTitle('Папка с книгами');
    handle.setCount(null);
    const seq = ++folderSeq;
    const el = document.createElement('div');
    el.className = 'cloud-folder-panel';
    el.innerHTML = `
      <div class="cloud-folder-head">
        <button type="button" class="btn btn-secondary btn-sm" data-cloud="up"${pickerPath === '/' ? ' disabled' : ''}>${icon('arrowUp')}<span>Наверх</span></button>
        <button type="button" class="btn btn-ghost btn-sm" data-cloud="back">${icon('arrowLeft')}<span>К настройкам</span></button>
      </div>
      <p class="cloud-folder-path"><span>Текущая папка</span><b></b></p>
      <div class="cloud-folder-list"><div class="cloud-loading"><span class="spinner"></span><span>Читаю папки на Диске…</span></div></div>
      <div class="cloud-folder-actions">
        <button type="button" class="btn btn-primary" data-cloud="choose-folder" disabled>${icon('check')}<span>Выбрать эту папку</span></button>
      </div>`;
    el.querySelector('.cloud-folder-path b').textContent = pickerPath === '/' ? 'Корень Диска' : pickerPath;
    setView(el);
    let data;
    try {
      data = await listWebDavFolders(pickerPath);
    } catch (err) {
      if (handle.isClosed() || seq !== folderSeq) return;
      const listEl = el.querySelector('.cloud-folder-list');
      listEl.replaceChildren();
      const errBox = document.createElement('p');
      errBox.className = 'cloud-status is-err';
      errBox.textContent = cloudErrorMessage(err);
      listEl.append(errBox);
      return;
    }
    if (handle.isClosed() || seq !== folderSeq) return;
    pickerPath = normalizePickerPath(data.path);
    el.querySelector('.cloud-folder-path b').textContent = pickerPath === '/' ? 'Корень Диска' : pickerPath;
    const upBtn = el.querySelector('[data-cloud="up"]');
    if (upBtn) upBtn.disabled = pickerPath === '/';
    const listEl = el.querySelector('.cloud-folder-list');
    listEl.replaceChildren();
    const info = document.createElement('p');
    info.className = 'cloud-hint';
    info.textContent = data.booksHere
      ? `В этой папке книг: ${data.booksHere}. Можно выбрать её или зайти в подпапку.`
      : 'Книги ищутся в выбранной папке и во всех вложенных подпапках.';
    listEl.append(info);
    if (!data.folders.length) {
      const none = document.createElement('p');
      none.className = 'cloud-folder-empty';
      none.textContent = 'Подпапок здесь нет.';
      listEl.append(none);
    } else {
      const ul = document.createElement('ul');
      ul.className = 'cloud-folder-ul';
      for (const f of data.folders) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cloud-folder-item';
        btn.dataset.folderPath = f.path;
        btn.innerHTML = `${icon('folder')}<span></span>${icon('chevronRight')}`;
        btn.querySelector('span').textContent = f.name;
        li.append(btn);
        ul.append(li);
      }
      listEl.append(ul);
    }
    const chooseBtn = el.querySelector('[data-cloud="choose-folder"]');
    if (chooseBtn) chooseBtn.disabled = false;
  }

  /* ---------- События ---------- */

  rootEl.addEventListener('click', async (e) => {
    const folderItem = e.target.closest('.cloud-folder-item');
    if (folderItem) {
      if (busy) return;
      pickerPath = normalizePickerPath(folderItem.dataset.folderPath || '/');
      await renderFolder();
      return;
    }
    const btn = e.target.closest('[data-cloud]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.cloud;
    if (act === 'pick') {
      if (busy) return;
      await openFolderPicker(cfg.bookFolder || '/');
    } else if (act === 'sync') {
      await runSync();
    } else if (act === 'disconnect') {
      await handleDisconnect();
    } else if (act === 'back') {
      if (busy) return;
      folderSeq++;
      renderMain();
    } else if (act === 'up') {
      if (busy || pickerPath === '/') return;
      const parent = pickerPath.split('/').filter(Boolean).slice(0, -1).join('/');
      pickerPath = parent ? '/' + parent : '/';
      await renderFolder();
    } else if (act === 'choose-folder') {
      if (busy) return;
      folderSeq++;
      cfg = updateCloudConfig({ bookFolder: pickerPath, lastSyncError: '' });
      statusMsg = '';
      statusKind = '';
      await runSync();
    }
  });

  renderMain();
  return handle;
}
