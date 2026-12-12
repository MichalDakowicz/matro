import { api, get, post } from './http.js';
import { h } from './dom.js';
import { forgetOfflineSession, lastOfflineUser, networkLost } from './offline.js';
import { failure } from '../../../packages/core/client/playback-status.js';
import { catalogueWall } from './signin-wall.js';

const pendingLogout = 'matro.pending-logout';

async function finishLogout() {
  const marker = localStorage.getItem(pendingLogout);
  if (!marker) return;
  try {
    const result = await api('POST', '/api/logout', {}, { signal: AbortSignal.timeout(5000) });
    if (result.ok === true && localStorage.getItem(pendingLogout) === marker) localStorage.removeItem(pendingLogout);
  } catch { /* An unavailable server still has the cookie. Try again at the next sign-in screen. */ }
}

export async function signOut() {
  localStorage.setItem(pendingLogout, String(crypto.getRandomValues(new Uint32Array(1))[0]));
  await forgetOfflineSession().catch(() => {});
  await finishLogout();
  location.reload();
}

// The way in: nothing else loads until you are signed in. Two forms share the page: sign in, and join with a one-time
// invite code from the head account (opened directly by a link ending in #/join/CODE). Enter moves between fields and submits.
// The head account itself is created from the command line on the server, so a fresh server shows instructions instead.
export async function signIn(root, onOffline) {
  await finishLogout();
  let response;
  try { response = localStorage.getItem(pendingLogout) ? { setup: false, user: null } : await get('/api/status'); }
  catch (error) {
    if (!networkLost(error)) throw error;
    const user = await lastOfflineUser().catch(() => null);
    if (user && !localStorage.getItem(pendingLogout)) { onOffline(); return user; }
    root.replaceChildren(h('main', { class: 'page' }, h('section', { class: 'welcome' },
      h('h1', {}, 'Matro is unavailable.'), h('p', {}, 'Connect to your server to open the library.'),
      h('button', { class: 'pill', onclick: () => location.reload() }, 'Try again'))));
    return new Promise(() => {});
  }
  const { setup, user } = response;
  if (user && !localStorage.getItem(pendingLogout)) return user;
  await forgetOfflineSession().catch(() => {});
  if (setup) {
    root.replaceChildren(h('main', { class: 'page' }, h('section', { class: 'welcome' }, h('p', { class: 'show-kicker' }, 'Matro · first run'), h('h1', {}, 'This server needs setting up.'),
      h('p', {}, 'Create the head account on the machine that runs Matro, then come back and sign in here. Everything after that happens in the browser.'),
      h('pre', { class: 'web-command mono' }, 'npm run setup --workspace @matro/server'), h('p', { class: 'dim' }, 'In Docker: docker compose exec matro npm run setup --workspace @matro/server'))));
    return new Promise(() => {});
  }
  // A copied link carries the code in the hash; a scanned QR carries it as ?invite=.
  const query = new URLSearchParams(location.search);
  const invited = location.hash.match(/^#\/join\/([A-Za-z0-9-]+)/)?.[1] ?? query.get('invite')?.match(/^[A-Za-z0-9-]{1,20}$/)?.[0];
  query.delete('invite');
  const search = query.size ? `?${query}` : '';
  return new Promise(resolve => {
    const wallEvents = new AbortController();
    let joining = !!invited;
    const error = h('p', { class: 'web-error', role: 'alert' }), advice = h('p', { class: 'dim small web-advice', hidden: true });
    const fail = (message, next = '') => { error.textContent = message; advice.textContent = next; advice.hidden = !next; };
    const make = (props, nextField) => { const input = h('input', { ...props, onkeydown: e => { if (e.key === 'Enter' && nextField && !nextField().value) { e.preventDefault(); nextField().focus(); } } }); return input; };
    const code = make({ name: 'code', required: true, maxLength: 20, placeholder: 'Invite code, e.g. ABCD-EFGH-JKMN', 'aria-label': 'Invite code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, value: invited || '' }, () => username);
    const username = make({ name: 'username', autocomplete: 'username', required: true, maxLength: 32, placeholder: 'Username', 'aria-label': 'Username', autocapitalize: 'none', spellcheck: false }, () => password);
    const password = h('input', { name: 'password', type: 'password', required: true, placeholder: 'Password', 'aria-label': 'Password' });
    const submit = h('button', { class: 'pill primary', type: 'submit' });
    const toggle = h('button', { class: 'text-button', type: 'button', onclick: () => { joining = !joining; fail(''); paint(); } });
    const heading = h('h1'), lede = h('p'), kicker = h('p', { class: 'show-kicker' }), hint = h('p', { class: 'show-hint' });
    const codeRow = h('label', { class: 'search-field' }, code);
    const form = h('form', { class: 'web-login', onsubmit: async e => {
      e.preventDefault(); fail(''); submit.disabled = true;
      try {
        const { user } = joining ? await post('/api/signup', { code: code.value, username: username.value, password: password.value }) : await post('/api/login', { username: username.value, password: password.value });
        localStorage.removeItem(pendingLogout);
        wallEvents.abort();
        document.removeEventListener('keydown', wake); if (!location.hash.startsWith('#/title/')) history.replaceState(null, '', location.pathname + search); resolve(user);
      } catch (err) {
        const badCode = joining && /code/i.test(err.message);
        if (err instanceof TypeError) fail(`Couldn't reach ${location.host}.`, 'Check your connection and that the server is running.');
        else fail(failure(err), err.status === 429 ? 'Too many attempts. Wait a minute, then try again.'
          : badCode ? 'Check the invite code. Each code works once; ask whoever runs the server for a new one.'
            : !joining && err.status === 401 ? 'Check your username and password.' : '');
        submit.disabled = false; (badCode ? code : password).select();
      }
    } }, codeRow, h('label', { class: 'search-field' }, username), h('label', { class: 'search-field' }, password), error, advice, submit, hint, toggle);
    function paint() {
      kicker.textContent = joining ? 'Matro · you are invited' : 'Matro · welcome back';
      heading.textContent = joining ? 'Create your account.' : 'Sign in to watch.';
      lede.textContent = joining ? 'Enter the one-time code you were sent, then choose your own username and password.' : 'Your progress, dubs and subtitle choices follow your account on every device.';
      codeRow.hidden = !joining; code.required = joining;
      if (joining) password.minLength = 8; else password.removeAttribute('minlength');
      password.autocomplete = joining ? 'new-password' : 'current-password'; password.placeholder = joining ? 'Choose a password (8 or more characters)' : 'Password';
      submit.textContent = joining ? 'Create account' : 'Sign in';
      hint.replaceChildren(h('span', { class: 'key-hint' }, 'Enter'), joining ? 'to create your account' : 'to sign in');
      toggle.textContent = joining ? 'Already have an account? Sign in' : 'Have an invite code?';
      (joining && !code.value ? code : username).focus();
    }
    // Press Enter anywhere on the page to start typing.
    const wake = e => { if (e.key === 'Enter' && document.activeElement === document.body) { e.preventDefault(); (joining && !code.value ? code : username).focus(); } };
    document.addEventListener('keydown', wake);
    const page = h('main', { class: 'page web-signin' }, h('section', { class: 'welcome' }, kicker, heading, lede, form));
    root.replaceChildren(page);
    paint();
    void catalogueWall(page, wallEvents.signal);
  });
}
