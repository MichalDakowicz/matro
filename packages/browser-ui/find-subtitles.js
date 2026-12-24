import { el, row } from './settings-page.js';
import { LANGUAGES } from '../core/client/track-preferences.js';
import { languageLabel } from '../core/client/language-names.js';
import { createSubtitleFinder, failureOffers, noResultsText } from '../core/client/subtitle-find.js';

const regions = new Intl.DisplayNames(['en'], { type: 'language' });
const resultLanguage = result => result.region ? regions.of(result.region) : languageLabel(result.language);
const when = time => new Date(time).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const button = (text, cls, onclick, props = {}) => el('button', { type: 'button', class: cls, onclick, ...props }, text);

export function createFindSubtitles({ api, offline, toast, dialogStep }) {
  // The desktop app without a server has no server to speak of.
  const hintText = () => `Works without setup, 5 downloads a day${api.settings ? ' for the whole server' : ''}. Sign in with a free OpenSubtitles account for 20 a day of your own.`;
  const offText = () => `Subtitle search is not set up${api.settings ? ' on this server' : ''}.`;
  // The head account's own OpenSubtitles login: the same control in settings and in the dialog.
  function accountControl({ onSignedIn, focus = false, hint } = {}) {
    const host = el('div', { class: 'set-stack wide found-account' });
    const status = el('p', { class: 'set-status', role: 'status' });
    function show(settings) {
      if (hint) hint.textContent = settings.enabled === false ? offText() : hintText();
      if (settings.enabled === false) { host.replaceChildren(); return; }
      status.textContent = settings.failure?.message || '';
      if (settings.failure) { if (!host.childElementCount) host.replaceChildren(status, button('Try again', 'pill small', load)); return; }
      const { account, quota } = settings;
      if (account && !account.refused) {
        const left = quota?.remaining;
        host.replaceChildren(el('p', { class: 'set-hint' }, `Signed in as ${account.name}.${left == null ? '' : ` ${left} ${left === 1 ? 'download' : 'downloads'} left today.`}`),
          button('Sign out', 'pill small', async () => show(await api.signOutSubtitleSearch())), status);
        return;
      }
      // Not the Matro login: nothing here may invite a password manager to fill that one in.
      const username = el('input', { name: 'opensubtitles-name', autocomplete: 'off', required: true, maxLength: 100 });
      const password = el('input', { name: 'opensubtitles-secret', type: 'password', autocomplete: 'new-password', required: true, maxLength: 200 });
      const submit = el('button', { type: 'submit', class: 'pill small' }, 'Sign in');
      const form = el('form', { class: 'found-signin', onsubmit: async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true; status.textContent = 'Signing in…';
        const next = await api.signInSubtitleSearch({ username: username.value, password: password.value });
        submit.disabled = false;
        if (next.failure) { status.textContent = next.failure.message; return; }
        show(next); onSignedIn?.();
      } }, el('div', { class: 'ssh-fields found-fields' }, el('label', {}, 'OpenSubtitles user name', username), el('label', {}, 'OpenSubtitles password', password)), submit);
      host.replaceChildren(...[account?.refused && el('p', { class: 'set-hint' }, `OpenSubtitles no longer accepts the login for ${account.name}. Sign in again.`), form, status].filter(Boolean));
    }
    async function load() { host.replaceChildren(status); status.textContent = 'Loading…'; const settings = await api.subtitleSearchSettings(); host.replaceChildren(); show(settings); if (focus) host.querySelector('input, button')?.focus(); }
    void load();
    return host;
  }
  const settingsRow = () => {
    const hint = el('span', {});
    return row({ label: 'OpenSubtitles', hint, control: accountControl({ hint }), block: true, terms: ['Sign in', 'Sign out', 'Subtitles'] });
  };

  // `head` may sign in and open settings; `onAdded(loaded, open)` uses the file and resolves to what happened.
  function open({ id, name, language, head, onFile, onAdded, openSettings }) {
    let custom = '', signedIn = false, checkedAccount = false, shown = null, addedText = 'Added.', next = null;
    // What leads elsewhere waits until the dialog and its history step are gone.
    const closeThen = run => { next = run; dialog.close(); };
    const failedAfterClosing = text => toast(`Couldn’t add the subtitles. ${text}`);
    const finder = createSubtitleFinder({
      search: query => api.findSubtitles({ id, ...query }),
      add: token => api.addFoundSubtitle({ id, token }),
      changed: () => render()
    });
    const { state } = finder;
    const codes = [...LANGUAGES].sort((a, b) => languageLabel(a).localeCompare(languageLabel(b)));
    const select = el('select', { 'aria-label': 'Subtitle language', onchange: () => search() },
      codes.map(code => el('option', { value: code, selected: code === language }, languageLabel(code))));
    const status = el('p', { class: 'found-status', role: 'status' });
    const offers = el('div', { class: 'found-offers' });
    const account = el('div', {});
    const list = el('ul', { class: 'found-list', 'aria-label': 'Subtitles found' });
    const input = el('input', { 'aria-label': 'Title to search for', maxLength: 200, required: true, autocomplete: 'off' });
    const titleForm = el('form', { class: 'found-title', hidden: true, onsubmit: event => { event.preventDefault(); custom = input.value.trim(); search(); } },
      el('label', { class: 'search-field small' }, input), el('button', { type: 'submit', class: 'pill' }, 'Search'));
    const another = button('Search another title', 'text-button', () => { titleForm.hidden = false; input.focus(); });
    const addFile = button('Add a file instead', 'text-button', () => closeThen(onFile));
    const dialog = el('dialog', { class: 'match-dialog found-dialog', 'aria-label': 'Find subtitles' },
      el('div', { class: 'section-heading' }, el('h2', {}, 'Find subtitles'), button('×', 'icon-button', () => dialog.close(), { 'aria-label': 'Close' })),
      el('p', { class: 'found-name-line' }, name), el('div', { class: 'found-language' }, select), status, offers, account, list,
      titleForm, el('div', { class: 'found-more' }, another, addFile),
      el('p', { class: 'found-credit' }, 'Subtitles provided by ', el('a', { href: 'https://www.opensubtitles.com/', target: '_blank', rel: 'noopener' }, 'OpenSubtitles.com')));

    function search() {
      if (offline()) { finder.close(); Object.assign(state, { searching: false, results: null, searched: null, failure: null }); render(); return; }
      account.replaceChildren();
      // A button that is about to go away hands focus to the language.
      if (offers.contains(document.activeElement)) select.parentElement.querySelector('.dd-trigger')?.focus();
      void finder.find({ language: select.value, ...(custom ? { title: custom } : {}) });
    }
    function resultRow(result) {
      const tags = [resultLanguage(result), result.exact && 'Made for this file', result.kind === 'sdh' && 'SDH', result.kind === 'forced' && 'Forced'].filter(Boolean);
      const note = el('span', { class: 'found-state' });
      const pick = el('button', { type: 'button', class: 'found-row', onclick: async () => {
        if (pick.getAttribute('aria-disabled') === 'true') return;
        addedText = 'Added.';
        const loaded = await finder.take(result.token);
        if (!loaded) { if (!dialog.open && state.failure) failedAfterClosing(state.failure.message); return; }
        try { addedText = await onAdded(loaded, dialog.open) || addedText; render(); }
        catch (error) { if (dialog.open) status.textContent = error.message; else failedAfterClosing(error.message); }
      } }, el('span', { class: 'found-text' }, el('span', { class: 'found-release', title: result.name }, result.name), el('small', {}, tags.join(' · '))), note);
      pick.dataset.token = result.token;
      return el('li', {}, pick);
    }
    async function offerAccount() {
      if (checkedAccount || !head || !api.subtitleSearchSettings) return;
      checkedAccount = true;
      const settings = await api.subtitleSearchSettings();
      signedIn = !!settings.account && !settings.account.refused;
      render();
    }
    function message() {
      if (offline()) return 'Finding subtitles needs a connection. You can still add a file.';
      if (state.searching) return 'Searching OpenSubtitles…';
      if (state.adding) return 'Adding…';
      if (state.failure) {
        const { reason, message: text, resetAt } = state.failure;
        if (reason === 'search-off') return head ? offText() : `${offText()} The server’s owner can turn it on.`;
        return reason === 'limit-reached' && resetAt ? `${text} It frees up ${when(resetAt)}.` : text;
      }
      if (state.results?.some(result => state.added.has(result.token))) return addedText;
      if (!state.results) return '';
      if (state.results.length) return `${state.results.length} ${state.results.length === 1 ? 'result' : 'results'}`;
      return state.searched ? noResultsText(state.searched, languageLabel) : 'No subtitles found.';
    }
    function render() {
      if (!dialog.open) return;
      const text = message();
      if (status.textContent !== text) status.textContent = text;
      status.classList.toggle('warn', !!state.failure && !state.searching);
      // The count is for screen readers: the list already shows it.
      status.classList.toggle('sr-only', /^\d+ results?$/.test(text));
      const busy = !!state.adding;
      select.disabled = busy;
      for (const control of titleForm.querySelectorAll('input, button')) control.disabled = busy;

      if (shown !== state.results) {
        shown = state.results;
        list.replaceChildren(...(shown || []).map(resultRow));
      }
      // The room stays while searching, so nothing jumps when the answer lands.
      list.classList.toggle('waiting', state.searching);
      for (const pick of list.querySelectorAll('button')) {
        const { token } = pick.dataset, done = state.added.has(token);
        pick.setAttribute('aria-disabled', String(done || busy));
        pick.classList.toggle('adding', state.adding === token);
        pick.classList.toggle('done', done);
        pick.querySelector('.found-state').textContent = state.adding === token ? 'Adding' : done ? 'Added' : 'Add';
      }

      // Nothing found: the title field is the next thing to try.
      if (state.results && !state.results.length && state.searched) {
        titleForm.hidden = false;
        if (!input.value) input.value = state.searched.title;
      }
      // A server from before this dialog takes no typed title.
      const off = state.failure?.reason === 'search-off';
      another.hidden = !titleForm.hidden || offline() || off || (!!state.results && !state.searched);
      if (offline() || off) titleForm.hidden = true;

      const offer = state.failure ? failureOffers(state.failure.reason, { head, signedIn }) : {};
      if (offer.signIn) void offerAccount();
      const wanted = [
        offer.retry && !offline() && button('Try again', 'pill small', search),
        offer.signIn && checkedAccount && !account.childElementCount && button('Sign in to OpenSubtitles for more downloads', 'pill small', () => {
          account.replaceChildren(accountControl({ focus: true, onSignedIn: () => { signedIn = true; state.failure = null; account.replaceChildren(); render(); select.parentElement.querySelector('.dd-trigger')?.focus(); } }));
          offers.replaceChildren();
        }),
        offer.settings && button('Open settings', 'pill small', () => closeThen(openSettings))
      ].filter(Boolean);
      offers.replaceChildren(...wanted);
    }

    const stepped = dialogStep(() => dialog.close());
    dialog.addEventListener('close', () => { finder.close(); dialog.remove(); stepped(next); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    search();
    // The dropdown is dressed up after this task, so focus moves to it then.
    queueMicrotask(() => dialog.querySelector('.dd-trigger')?.focus());
  }
  return { open, settingsRow };
}
