const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, Menu, session, shell } = require('electron');
const { loadSource, saveSource, loadServers, rememberServer, forgetServer, sharesHost, findServer, relaunchArgs } = require('./desktop-source.cjs');
const { qrCode } = require('../client/qr.js');

function installSourceSwitch(server) {
  const dir = app.getPath('userData'), page = path.resolve(__dirname, '../../../apps/desktop/source.html');
  let settings, requestsWindow, message = '', switching = false, requestMode = false;
  function show(error = '', requests = false) {
    if (settings && !settings.isDestroyed()) { settings.focus(); return; }
    message = error; requestMode = requests;
    // Closing an owned window activates its owner, so under test these windows have none.
    const parent = app.matroQuietWindows ? undefined : BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    settings = new BrowserWindow({ width: 540, height: 680, resizable: false, show: !app.matroQuietWindows, title: requests ? 'Movie requests' : 'Change server', backgroundColor: '#161618', parent,
      webPreferences: { preload: path.resolve(__dirname, '../../../apps/desktop/source-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    settings.setMenu(null);
    if (app.matroQuietWindows) settings.once('ready-to-show', () => settings.show());
    settings.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    settings.webContents.on('will-navigate', (event, url) => { if (url !== pathToFileURL(page).href) event.preventDefault(); });
    settings.on('closed', () => { settings = null; });
    void settings.loadFile(page);
  }
  function trusted(event) {
    if (!settings || event.sender !== settings.webContents || event.senderFrame !== settings.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(page).href) throw Error('Untrusted source settings request');
  }
  function trustedLocalWindow(event) {
    if (event.senderFrame !== event.sender.mainFrame || !event.senderFrame.url.startsWith('matro://app/')) throw Error('Untrusted desktop request');
    return BrowserWindow.fromWebContents(event.sender);
  }
  async function openRequests(url, parent) {
    if (requestsWindow) { requestsWindow.focus(); return; }
    const destination = new URL('/?view=movie-requests', url);
    const win = new BrowserWindow({ width: 1360, height: 860, minWidth: 420, minHeight: 480, show: false, title: 'Matro · Movie requests',
      backgroundColor: '#0a0a0b', autoHideMenuBar: true, parent: app.matroQuietWindows ? undefined : parent,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    requestsWindow = win;
    win.setMenu(null);
    win.on('closed', () => { requestsWindow = null; });
    const keepOnServer = (event, target) => {
      if (new URL(target).origin !== destination.origin) event.preventDefault();
    };
    win.webContents.on('will-navigate', keepOnServer);
    win.webContents.on('will-redirect', keepOnServer);
    win.on('app-command', (_event, command) => {
      const nav = win.webContents.navigationHistory, index = nav.getActiveIndex();
      const target = command === 'browser-backward' ? index - 1 : command === 'browser-forward' ? index + 1 : -1;
      const entry = target >= 0 ? nav.getEntryAtIndex(target) : null;
      if (!entry?.url) return;
      try { if (new URL(entry.url).origin !== destination.origin) return; } catch { return; }
      if (command === 'browser-backward' && nav.canGoBack()) nav.goBack();
      else if (command === 'browser-forward' && nav.canGoForward()) nav.goForward();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    try {
      await win.loadURL(destination.href);
      win.webContents.navigationHistory.clear();
      win.show();
    } catch {
      if (win.isDestroyed()) return;
      win.destroy();
      throw Error('Could not open movie requests. Check the Matro server address and connection.');
    }
  }
  // Without the marker an unreachable server cannot bring the account back; the saved titles stay on disk.
  async function clearOfflineAccount(url) {
    const debug = settings.webContents.debugger, key = { type: 'string', string: 'active-account-scope' };
    debug.attach('1.3');
    try {
      await debug.sendCommand('IndexedDB.deleteObjectStoreEntries', { securityOrigin: url, databaseName: 'matro-saved-media', objectStoreName: 'files',
        keyRange: { lower: key, upper: key, lowerOpen: false, upperOpen: false } });
    } catch { /* No database yet: nothing to restore. */ }
    finally { debug.detach(); }
  }
  async function change(url, enabled) {
    if (switching) return;
    switching = true;
    // server.json is written last, so nothing is still in flight once the choice is visible on disk.
    try { if (url) await rememberServer(dir, url); await saveSource(dir, { url, enabled }); }
    catch (error) { switching = false; throw error; }
    delete process.env.MATRO_SERVER_URL;
    app.releaseSingleInstanceLock(); app.relaunch({ args: relaunchArgs(process.argv) }); app.quit();
  }
  ipcMain.handle('desktop:source-open', event => {
    trustedLocalWindow(event);
    show();
  });
  ipcMain.handle('desktop:movie-requests', async event => {
    const parent = trustedLocalWindow(event), { url } = loadSource(dir);
    if (settings && requestMode) return settings.focus();
    if (!url) return show('', true);
    try { await openRequests(url, parent); }
    catch (error) { show(error.message, true); }
  });
  ipcMain.handle('desktop:source-state', event => {
    trusted(event);
    const active = server ? new URL(server).origin : '';
    return { ...loadSource(dir), ...(server ? { url: server } : {}), active: !!server, message, requests: requestMode,
      servers: loadServers(dir).map(url => ({ url, active: url === active })), qr: active ? qrCode(active) : null };
  });
  ipcMain.handle('desktop:source-forget', async (event, url) => {
    trusted(event);
    if (!loadServers(dir).includes(url) || (server && url === new URL(server).origin)) throw Error('That server cannot be forgotten.');
    // Cookies only: clearing all of the origin's storage would delete its saved titles too.
    // shortcut: cookies are per host, so with a sibling port saved the session stays until that one is forgotten too.
    if (!sharesHost(loadServers(dir), url)) await session.defaultSession.clearStorageData({ origin: url, storages: ['cookies'] });
    await clearOfflineAccount(url);
    if (requestsWindow && !requestsWindow.isDestroyed() && new URL(requestsWindow.webContents.getURL()).origin === url) requestsWindow.close();
    await forgetServer(dir, url);
  });
  ipcMain.handle('desktop:source-connect', async (event, input) => {
    trusted(event);
    const sourceWindow = settings, requests = requestMode;
    const url = await findServer(input, (url, options) => session.defaultSession.fetch(url, options));
    if (sourceWindow.isDestroyed()) return;
    if (!requests) return change(url, true);
    await openRequests(url, sourceWindow.getParentWindow());
    if (!loadSource(dir).enabled) await saveSource(dir, { url, enabled: false });
    if (!sourceWindow.isDestroyed()) sourceWindow.close();
  });
  ipcMain.handle('desktop:source-local', async event => { trusted(event); await change(loadSource(dir).url, false); });
  app.whenReady().then(() => Menu.setApplicationMenu(null));
  return { show };
}
module.exports = { installSourceSwitch };
