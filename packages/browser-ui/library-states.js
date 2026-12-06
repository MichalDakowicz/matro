// What the library shows when there is nothing to list yet: loading, a failed load, a first run, an empty or filtered
// shelf. Also the refresh button and the one confirmation the library pages need.
import { SAVED_COPY } from '../core/client/offline-copy.js';
import { failure } from '../core/client/playback-status.js';

const BODY = 'All your films, shows and favourite files in one quiet place.';

const SKELETON_CARDS = 12;

export const loadingMarkup = () => `<div class="shell"><main class="page library-loading" role="status" aria-busy="true"><span class="sr-only">Loading your library</span><div class="skeleton-head" aria-hidden="true"><span class="skeleton-bar skeleton-title"></span><span class="skeleton-bar skeleton-sub"></span></div><div class="grid" aria-hidden="true">${'<div class="card skeleton-card"><span class="skeleton-poster"></span><span class="skeleton-bar skeleton-name"></span><span class="skeleton-bar skeleton-meta"></span></div>'.repeat(SKELETON_CARDS)}</div></main></div>`;

export function showLoadError(root, error, retry) {
  root.innerHTML = '<main class="page"><section class="welcome load-error"><h1>Your library</h1><p role="alert"></p><div class="show-actions"><button class="pill primary" type="button">Try again</button></div></section></main>';
  root.querySelector('[role=alert]').textContent = failure(error, 'Could not load your library.');
  const button = root.querySelector('button');
  button.addEventListener('click', retry, { once: true });
  button.focus();
}

export function welcomeMarkup(user, icon) {
  const viewer = user?.role === 'viewer';
  const body = viewer ? `${BODY} They show up here once the head account adds a folder on the server.`
    : user ? `${BODY} Add a folder on your server to build your library.`
    : `${BODY} Add a folder to build your library, or drop media anywhere in this window — seasons and episodes are picked up from file names.`;
  const buttons = viewer ? '' : `<div class="show-actions">${user ? '' : `<button class="pill" data-action="ssh">${icon('network')}Connect SSH</button>`}<button class="pill primary" data-action="folder">${icon('folder')}Add folder</button><button class="pill" data-action="files">${icon('plus')}Open files</button></div>`;
  return `<section class="welcome"><p class="show-kicker">Matro · ${user ? 'your' : 'local'} library</p><h1>Your collection.<br>Your kind of player.</h1><p>${body}</p>${buttons}<div class="formats">${['MKV', 'MP4', 'AVI', 'MOV', 'WEBM', 'FLAC', '+ MORE'].map(f => `<span>${f}</span>`).join('')}</div></section>`;
}

export function emptyShelfMarkup(filtered, user, offline) {
  if (filtered) return '<div class="empty-results"><p>No titles match this filter.</p></div>';
  if (offline) return `<div class="empty-results"><h2>Nothing saved yet.</h2><p>${SAVED_COPY.empty}</p></div>`;
  const body = user?.role === 'viewer' ? 'Titles appear here once the head account adds them.'
    : user ? 'Add a folder on your server to fill this shelf.' : 'Add a folder or open files to fill this shelf.';
  return `<div class="empty-results"><h2>Nothing here yet.</h2><p>${body}</p></div>`;
}

export function confirmDialog({ title, body = '', action }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'confirm-dialog';
  dialog.setAttribute('aria-labelledby', 'confirm-title');
  dialog.innerHTML = '<form method="dialog"><h2 id="confirm-title"></h2><p class="muted"></p><div class="show-actions"><button class="pill" value="" autofocus>Cancel</button><button class="pill primary" value="ok"></button></div></form>';
  dialog.querySelector('h2').textContent = title;
  const copy = dialog.querySelector('p');
  copy.textContent = body;
  copy.hidden = !body;
  dialog.querySelector('[value=ok]').textContent = action;
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'ok'); });
    document.body.append(dialog);
    dialog.showModal();
  });
}
