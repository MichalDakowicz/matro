// Sign in first, then hand the page to the desktop renderer (app.js) with window.matro backed by this server.
import { signIn, signOut } from './auth.js';
import { createAdapter } from './adapter.js';
import { profileButton, accountSettings } from './profile.js';
import { installDesktopChrome } from './desktop.js';
import { mountSavedDownloads } from './saved-downloads.js';
import { migrateLegacyScope } from './offline.js';
import { createRemoteUi } from './remote.js';
import './touch.js';

installDesktopChrome();
if (!document.fullscreenEnabled && !window.matroDesktop) document.body.classList.add('no-fullscreen');
const root = document.getElementById('app');
let offline = false;
const openMovieRequests = new URLSearchParams(location.search).get('view') === 'movie-requests';
const user = await signIn(root, () => { offline = true; });
if (!offline && user.legacyScope) await migrateLegacyScope(user).catch(error => console.warn('Offline account migration failed:', error));
const session = { user, offline, openMovieRequests };
root.replaceChildren();
// Signed in, the server address and Change server live in Settings; the pill is only for the sign-in screen.
document.querySelector('.desktop-source-button')?.remove();
document.body.classList.add(user.role === 'admin' ? 'role-admin' : 'role-viewer');

const adapter = createAdapter(session, offline ? null : createRemoteUi(user.id));
window.matro = adapter.matro;
if (import.meta.env.PROD && navigator.serviceWorker) void navigator.serviceWorker.register('/sw.js').catch(() => {});
const leave = async () => {
  adapter.matro.remote?.disable();
  adapter.offline.shutdown();
  await signOut();
};
adapter.matro.settings = accountSettings({ session, getState: adapter.state, signOut: leave, forgetSubtitle: adapter.forgetSubtitle });
adapter.matro.savedDownloads = { mount: node => mountSavedDownloads(node, { ...adapter, onOpenTitle: id => document.dispatchEvent(new CustomEvent('matro:saved-title', { detail: id })) }) };
if (offline) {
  const note = document.createElement('button');
  note.className = 'pill small offline-indicator'; note.textContent = 'Offline · showing saved titles · Reconnect';
  note.addEventListener('click', () => location.reload());
  document.querySelector('.window-zone').append(note);
}
await import('../../../packages/browser-ui/app.js');
// The avatar opens the settings page with the account first. It waits for app.js, which provides window.matroSettings.
profileButton(session, () => window.matroSettings.open('you'), adapter.offline);
