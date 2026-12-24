// Exercise the actual desktop receiver with an isolated persistent test profile.
const { app } = require('electron');
require('../apps/desktop/test-window.cjs')(app);
if (process.env.MATRO_USER_DATA) {
  require('node:fs').mkdirSync(process.env.MATRO_USER_DATA, { recursive: true });
  app.setPath('userData', process.env.MATRO_USER_DATA);
}
// Playwright's page.route now and then misses a request when the service worker has just taken over the page.
// The test that needs the worker starts the real app instead.
app.whenReady().then(() => {
  require('electron').session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*/sw.js'] }, (_details, callback) => callback({ cancel: true }));
});
require('../packages/core/desktop/receiver.cjs').launchReceiver(process.env.MATRO_WEB_URL, { show: false });
