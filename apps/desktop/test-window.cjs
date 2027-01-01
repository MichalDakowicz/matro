const { BrowserWindow, screen } = require('electron');

// Playwright runs open real windows. They stay silent, and on Windows, where someone is working at the screen: invisible,
// click-through, past every monitor, never on top and never focused. Page focus needs no help, Playwright emulates it.
module.exports = function configureTestWindows(app) {
  if (app.isPackaged || process.env.MATRO_TEST_WINDOW !== '1') return;
  app.commandLine.appendSwitch('mute-audio');
  // Playwright closes the app through the debugger, which can cut into running code: into a read or a spawn of the background scan, say.
  // Aborting that scan there throws in the half-done call, and the error box Electron then shows keeps the app open. No person can quit there.
  const quit = app.quit.bind(app);
  app.quit = () => setImmediate(quit);
  // Playwright asks Chromium for the unprotected password store, which the app refuses. Use the real keyring on Linux.
  if (process.platform === 'linux') app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
  // Linux runs are on a virtual screen. A window left hidden there draws a frame every two seconds, so show them all.
  if (process.platform === 'linux') app.on('browser-window-created', (_event, win) => win.once('ready-to-show', () => win.show()));
  if (process.platform !== 'win32') return;
  // A window nobody sees must keep painting and playing.
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  // A window created shown is on screen before it can be patched here, so such a place reads this and shows it later.
  app.matroQuietWindows = true;
  app.focus = () => {};
  // Windows can still hand a window the focus natively, on maximize, fullscreen or a second launch of the app.
  // No focus event says so for a window that cannot be focused, so give it back after each of those.
  const letGo = win => { if (!win.isDestroyed()) { win.setFocusable(true); win.blur(); win.setFocusable(false); } };
  const letAllGo = () => setImmediate(() => BrowserWindow.getAllWindows().forEach(letGo));
  app.on('second-instance', letAllGo);
  app.on('browser-window-created', (_event, win) => {
    // Transparent as well as off screen: maximize and fullscreen bring a window back onto the nearest monitor.
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.setPosition(Math.max(...screen.getAllDisplays().map(({ bounds }) => bounds.x + bounds.width)) + 100, screen.getPrimaryDisplay().bounds.y);
    // Not focusable also keeps maximize and fullscreen from activating; restoring a minimized window would anyway.
    win.setFocusable(false);
    for (const name of ['showInactive', 'maximize', 'unmaximize', 'setFullScreen']) {
      const call = win[name].bind(win);
      // Again a moment later: the focus can arrive after the call returns.
      win[name] = (...args) => { call(...args); letGo(win); setTimeout(letGo, 100, win); };
    }
    win.show = () => win.showInactive();
    // A window left hidden on Windows still throttles rAF to ~0.5 Hz, adding ~2s to every Playwright click stability check.
    win.once('ready-to-show', () => win.show());
    win.on('closed', letAllGo);
    win.focus = win.moveTop = win.minimize = win.setAlwaysOnTop = () => {};
  });
};
