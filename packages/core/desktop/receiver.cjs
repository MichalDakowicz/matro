// Receiver windows use the server's authenticated browser API. No local media
// services or privileged preload bridge are started in this mode.
function launchReceiver(address, { show = true, onUnavailable, onChooseSource } = {}) {
  const { app, BrowserWindow, dialog, shell, ipcMain } = require('electron');
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const errorPage = path.resolve(__dirname, '../../../apps/desktop/receiver-error.html');
  let base;
  try {
    base = new URL(address);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw Error('Use the Matro server origin, for example https://matro.example.com.');
  } catch (error) {
    app.whenReady().then(() => { dialog.showErrorBox('Matro server address', error.message); app.quit(); }); return;
  }
  // Scope the receiver's service worker permission to the selected Matro origin.
  if (base.protocol === 'http:') app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', base.origin);
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1440, height: 940, minWidth: 900, minHeight: 640, backgroundColor: '#0a0a0b', title: 'Matro', show: false, frame: false,
      webPreferences: { preload: path.resolve(__dirname, '../../../apps/desktop/receiver-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    win.setMenu(null); win.setMenuBarVisibility(false);
    const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || (new URL(event.senderFrame.url).origin !== base.origin && event.senderFrame.url !== pathToFileURL(errorPage).href)) throw Error('Untrusted receiver request');
      return callback(...args);
    });
    handle('receiver:window', action => {
      if (!['minimize', 'maximize', 'close', 'fullscreen'].includes(action)) throw Error('Unknown window action');
      if (action === 'minimize') win.minimize();
      if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
      if (action === 'close') win.close();
      if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen());
    });
    handle('receiver:source', () => onChooseSource?.());
    handle('receiver:fullscreen', () => win.isFullScreen());
    win.on('enter-full-screen', () => win.webContents.send('receiver:fullscreen-changed', true));
    win.on('leave-full-screen', () => win.webContents.send('receiver:fullscreen-changed', false));
    win.on('app-command', (_event, command) => {
      const nav = win.webContents.navigationHistory, index = nav.getActiveIndex();
      const target = command === 'browser-backward' ? index - 1 : command === 'browser-forward' ? index + 1 : -1;
      const entry = target >= 0 ? nav.getEntryAtIndex(target) : null;
      if (!entry?.url) return;
      try { if (new URL(entry.url).origin !== base.origin) return; } catch { return; }
      if (command === 'browser-backward' && nav.canGoBack()) nav.goBack();
      else if (command === 'browser-forward' && nav.canGoForward()) nav.goForward();
    });
    // A stuck page, or one that is just starting up, can leave a close request unanswered for good.
    win.on('close', () => setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 2000));
    win.on('closed', () => { for (const name of ['receiver:window', 'receiver:source', 'receiver:fullscreen']) ipcMain.removeHandler(name); });
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && win.isFullScreen()) { event.preventDefault(); win.setFullScreen(false); }
    });
    win.once('ready-to-show', () => { if (show) win.show(); });
    win.webContents.setWindowOpenHandler(({ url }) => {
      try { const target = new URL(url); if (['http:', 'https:'].includes(target.protocol)) void shell.openExternal(target.href); } catch {}
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => { if (new URL(url).origin !== base.origin) event.preventDefault(); });
    win.webContents.on('will-redirect', (event, url) => { if (new URL(url).origin !== base.origin) event.preventDefault(); });
    win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    // Open with plays local files, which a server-connected window cannot do: focus this window and say so instead of dropping the file.
    const localOnly = files => { if (files.length && !win.isDestroyed()) void dialog.showMessageBox(win, { type: 'info', message: 'Open with Matro plays files in local mode only.', detail: 'This window is connected to a Matro server. Switch to this PC to play files from your computer.' }); };
    app.on('second-instance', (_event, argv, cwd) => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show(); win.focus(); localOnly(require('./open-with.cjs').mediaArgs(argv, { cwd }));
    });
    if (show) win.once('ready-to-show', () => localOnly(require('./open-with.cjs').mediaArgs(process.argv)));
    try { await win.loadURL(base.href); win.webContents.navigationHistory.clear(); }
    catch {
      if (onUnavailable) { await win.loadFile(errorPage); win.webContents.navigationHistory.clear(); onUnavailable(); }
      else { dialog.showErrorBox('Matro server unavailable', 'Could not reach the Matro server. Check its address and connection.'); app.quit(); }
    }
  });
  app.on('window-all-closed', () => app.quit());
}
module.exports = { launchReceiver };
