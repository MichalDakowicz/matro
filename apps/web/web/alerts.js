// Browser notifications for things that finish while the tab is out of sight. Off until the viewer turns them on.
import { h, say } from './dom.js';
import { SAVED_COPY } from '../../../packages/core/client/offline-copy.js';

const KEY = 'matro-alerts';
const wanted = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
// The desktop receiver refuses the permission, and an insecure page cannot ask for it.
const supported = () => 'Notification' in window && window.isSecureContext && !window.matroDesktop;
export const alertsOn = () => supported() && wanted() && Notification.permission === 'granted';

export async function notify(title, body) {
  if (!document.hidden || !alertsOn()) return;
  const options = { body, icon: '/icon-192.png' };
  try {
    // Android Chrome only allows notifications through the service worker.
    const worker = await navigator.serviceWorker?.getRegistration();
    if (worker?.active) await worker.showNotification(title, options);
    else new Notification(title, options);
  } catch { /* The in-page status still says what happened. */ }
}

export function alertControl(hint) {
  if (!supported()) return null;
  const button = h('button', { class: 'pill small', type: 'button' });
  const note = h('p', { class: 'dim small', role: 'status' });
  const paint = () => {
    const blocked = Notification.permission === 'denied';
    button.hidden = blocked;
    button.textContent = alertsOn() ? SAVED_COPY.alertsOff : SAVED_COPY.alertsOn;
    note.textContent = blocked ? SAVED_COPY.alertsBlocked : hint;
  };
  button.addEventListener('click', async () => {
    try {
      if (alertsOn()) localStorage.setItem(KEY, '0');
      else if (await Notification.requestPermission() === 'granted') localStorage.setItem(KEY, '1');
    } catch (error) { say(error.message); }
    paint();
  });
  paint();
  return h('div', { class: 'web-alerts' }, button, note);
}
