import { del, get, patch, post } from './http.js';
import { dialog, h } from './dom.js';
import { alertControl } from './alerts.js';
import { SAVED_COPY } from '../../../packages/core/client/offline-copy.js';
import { failure as failureText } from '../../../packages/core/client/playback-status.js';
import { coverSeed } from '../../../packages/core/client/cover-seed.js';
import icons from '../../../packages/browser-ui/icons.json' with { type: 'json' };
const svg = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;

export function mountMovieRequests(root, { admin, search, prefill }) {
  const endpoint = admin ? '/api/admin/movie-requests' : '/api/movie-requests';
  let data, busy = false, active = null; // active: the request whose releases are showing beside the list
  const status = h('p', { class: 'web-status', role: 'status' });
  const error = h('p', { class: 'web-error', role: 'alert' });
  const results = h('div', { class: 'movie-request-results' });
  const heading = h('h1', { class: 'page-title', tabIndex: -1 }, admin ? 'Movie requests' : 'Request a movie');
  const focus = target => { if (target.isConnected) target.focus(); };
  const title = h('input', { name: 'title', required: true, maxLength: 200, autocomplete: 'off' });
  const year = h('input', { name: 'year', inputMode: 'numeric', pattern: '[1-9][0-9]{3}', maxLength: 4 });
  const season = h('input', { name: 'season', type: 'number', min: 1, max: 99, inputMode: 'numeric' });
  const seasonField = h('label', { hidden: true }, 'Season number', season);
  const titleLabel = h('label', {}, 'Movie title', title);
  const submit = h('button', { class: 'pill primary', type: 'submit' }, 'Send request');
  const picks = h('ul', { class: 'movie-request-picks', 'aria-label': 'Matches from TMDB' });
  let kind = 'movie', chosen = null, lookup = 0, timer;
  const kinds = [['movie', 'Movie'], ['series', 'Series'], ['season', 'Season']];
  const kindButtons = kinds.map(([id, label]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(id === kind), onclick: () => setKind(id) }, label));
  function setKind(next) {
    kind = next; chosen = null; picks.replaceChildren();
    kinds.forEach(([id], i) => kindButtons[i].setAttribute('aria-pressed', id === kind));
    titleLabel.firstChild.textContent = kind === 'movie' ? 'Movie title' : 'Series title';
    seasonField.hidden = kind !== 'season'; season.required = kind === 'season';
    suggest();
  }
  // With TMDB on the server, typing offers exact matches. Typing without picking one still sends the text as written.
  function suggest() {
    clearTimeout(timer);
    const query = title.value.trim(), run = ++lookup;
    if (!data?.tmdb || query.length < 2 || chosen) return void picks.replaceChildren();
    timer = setTimeout(async () => {
      let found = [];
      try { found = (await get(`/api/movie-requests/search?kind=${kind === 'movie' ? 'movie' : 'show'}&query=${encodeURIComponent(query)}`)).results; } catch { /* free text still works */ }
      if (run !== lookup || !picks.isConnected) return;
      picks.replaceChildren(...found.map(match => h('li', {}, h('button', { class: 'movie-request-pick', type: 'button', onclick: () => {
        chosen = match.id; title.value = match.title; year.value = kind === 'season' ? '' : match.year || '';
        picks.replaceChildren(); focus(title);
      } }, match.thumb ? h('img', { src: `/api/${match.thumb}`, alt: '', width: 36, height: 54 }) : h('span', { class: 'movie-request-nothumb' }),
        h('span', { class: 'min' }, h('strong', {}, match.year ? `${match.title} (${match.year})` : match.title), h('span', { class: 'muted' }, match.overview))))));
    }, 350);
  }
  title.addEventListener('input', () => { chosen = null; suggest(); });
  const form = h('form', { class: 'movie-request-form', onsubmit: event => {
    event.preventDefault();
    void run(async () => {
      const result = await post(endpoint, { title: title.value, year: year.value, kind, season: kind === 'season' ? Number(season.value) : undefined, tmdbId: chosen || undefined });
      if (data && !data.pending.some(row => row.id === result.request.id)) data.pending.unshift(result.request);
      title.value = year.value = season.value = ''; chosen = null; picks.replaceChildren();
      status.textContent = result.duplicate ? 'You already requested this.' : 'Request sent.';
      if (!data) await load();
      draw();
      focus(title);
    });
  } }, h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Request type' }, kindButtons),
    h('div', { class: 'download-fields' }, titleLabel, h('label', {}, 'Release year (optional)', year), seasonField), picks, submit);

  function draw() {
    if (!data) return;
    results.replaceChildren(...[
      
      list(`Pending${data.pending.length ? ` · ${data.pending.length}` : ''}`, data.pending, ...(admin ? ['Nothing waiting', 'Requests from the people you share with show up here.'] : ['Nothing pending', 'Requests you send stay here until they are handled.'])),
      list('Recently handled', data.handled, 'Nothing handled yet', 'Handled requests are kept here for a while.'),
    ].filter(Boolean));
  }

  // Handled or declined: the row moves to Recently handled.
  async function settle(row, declined, { quiet = false } = {}) {
    const name = row.year ? `${row.title} (${row.year})` : row.title;
    const apply = async () => {
      const { request } = await patch(`${endpoint}/${row.id}`, declined ? { declined: true } : undefined);
      data.pending = data.pending.filter(item => item.id !== row.id);
      data.handled = [request, ...data.handled.filter(item => item.id !== row.id)].sort((a, b) => b.id - a.id).slice(0, 30);
      if (active === row.id) active = null;
      status.textContent = declined ? `${name} declined.` : `${name} marked handled.`;
      draw();
    };
    // A download finishing in the other pane must not be dropped because a button here is busy.
    if (quiet) { try { await apply(); } catch (failure) { error.textContent = failureText(failure); } return; }
    await run(apply);
    if (document.activeElement === document.body) focus(heading);
  }

  async function removeRequest(row, name) {
    const box = dialog('Remove movie request?', h('div', {},
      h('p', { class: 'muted' }, name),
      h('div', { class: 'show-actions' },
        h('button', { class: 'pill', type: 'button', autofocus: true, onclick: () => box.close(false) }, 'Cancel'),
        h('button', { class: 'pill primary', type: 'button', onclick: () => box.close(true) }, 'Remove request'))));
    if (!await box.done || !root.isConnected) return;
    await run(async () => {
      await del(`/api/movie-requests/${row.id}`);
      data.pending = data.pending.filter(item => item.id !== row.id);
      data.handled = data.handled.filter(item => item.id !== row.id);
      status.textContent = 'Request removed.';
      draw();
    });
    if (document.activeElement === document.body) focus(heading);
  }

  function list(heading, entries, empty, detail) {
    return h('section', { class: 'section' }, h('div', { class: 'section-heading' }, h('h2', {}, heading)),
      entries.length ? h('ul', { class: 'movie-request-list' }, entries.map(row => {
        const name = row.year ? `${row.title} (${row.year})` : row.title;
        const date = new Date(row.created).toLocaleDateString();
        const what = row.kind === 'series' ? 'Series' : row.kind === 'season' ? `Season ${row.season}` : '';
        const outcome = { pending: 'Waiting', ready: 'Ready to watch', declined: 'Declined', handled: 'Handled' }[row.outcome] ?? (row.status === 'pending' ? 'Waiting' : 'Handled');
        const pendingForOwner = admin && row.status === 'pending';
        const { hue, variant } = coverSeed(row.title);
        const iconButton = (name, label, onclick, cls = '') => h('button', { class: `icon-button request-icon${cls}`, type: 'button', 'aria-label': label, title: label, innerHTML: svg(name), onclick });
        return h('li', { class: 'movie-request-row', 'aria-current': row.id === active ? 'true' : undefined },
          h('span', { class: `request-thumb art v${variant}`, style: { '--h': hue }, 'aria-hidden': 'true' }),
          h('div', { class: 'min' }, h('h3', {}, name),
            h('p', { class: 'muted' }, [admin ? `${row.requester || 'Removed account'} · ${date}` : date, what].filter(Boolean).join(' · ')),
            !admin && h('p', {}, h('span', { class: `request-status ${row.outcome || row.status || 'handled'}` }, outcome), row.isNew && h('span', { class: 'request-new' }, ' · New'))),
          (pendingForOwner || data.canRemove) && h('div', { class: 'movie-request-actions' },
            data.canRemove && iconButton('trash', `Remove request for ${name}`, () => void removeRequest(row, name), ' danger'),
            pendingForOwner && h('div', { class: 'request-verdict', role: 'group', 'aria-label': `Settle ${name}` },
              h('button', { type: 'button', 'aria-label': `Mark ${name} handled`, title: 'Mark handled', innerHTML: svg('check'), onclick: () => void settle(row, false) }),
              h('button', { type: 'button', 'aria-label': `Decline ${name}`, title: 'Decline', innerHTML: svg('close'), onclick: () => void settle(row, true) })),
            pendingForOwner && iconButton('search', `Search releases for ${name}`, () => { active = row.id; draw(); search(row); }, ' primary')));
      })) : [h('p', {}, empty), h('p', { class: 'muted' }, detail)]);
  }

  async function load() {
    data = await get(endpoint);
    draw();
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    error.textContent = status.textContent = '';
    const controls = [submit, ...results.querySelectorAll('button')];
    for (const button of controls) button.disabled = true;
    results.setAttribute('aria-busy', 'true');
    try { await action(); }
    catch (failure) { error.textContent = failureText(failure); }
    finally {
      for (const button of controls) button.disabled = false;
      results.setAttribute('aria-busy', 'false');
      busy = false;
    }
  }

  // A title suggested elsewhere (What to watch) arrives filled in; the person still sends it.
  if (prefill && !admin) { setKind(prefill.kind === 'series' ? 'series' : 'movie'); title.value = prefill.title; year.value = prefill.year || ''; chosen = prefill.tmdbId || null; }
  root.append(h('div', { class: 'page-head' }, h('div', {},
    heading,
    !admin && h('p', { class: 'page-sub' }, 'Send a title to the person who manages your library.'))), admin ? error : form, status);
  if (!admin) { const alerts = alertControl(SAVED_COPY.alertsRequestHint); if (alerts) root.append(alerts); }
  if (!admin) root.append(error);
  root.append(results);
  focus(heading);
  void run(load);
  // The list keeps itself current: new requests, and ones settled elsewhere, show up without a refresh.
  const poll = setInterval(async () => {
    if (!root.isConnected) return clearInterval(poll);
    if (busy || document.hidden) return;
    try {
      const next = await get(endpoint);
      if (!root.isConnected || busy || JSON.stringify(next) === JSON.stringify(data)) return;
      const label = root.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
      data = next; draw();
      if (label) [...results.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label)?.focus({ preventScroll: true });
    } catch { /* The next tick tries again. */ }
  }, 8000);
  return { handled: id => { const row = data?.pending.find(item => item.id === id); if (row) void settle(row, false, { quiet: true }); } };
}
