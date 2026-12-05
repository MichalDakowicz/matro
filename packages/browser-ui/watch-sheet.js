// "What to watch": three things from your own library, and a couple the library does not have yet. The server picks;
// this sheet only shows the result and hands a choice back to the page (open, play, search downloads, request).
import { failure } from '../core/client/playback-status.js';
const SEEN_LIMIT = 200;

export function createWatchSheet({ api, getLibrary, esc, cover, textCover, displayName, applyStyles, onOpen, onPlay, onSearch, onRequest }) {
  let box, run = 0, seen = new Set(), current = null, before = null, controller = null;
  const itemOf = id => getLibrary().items.find(item => item.id === id);

  function sheet() {
    if (box?.isConnected) return box;
    box = document.createElement('dialog');
    box.id = 'watch-dialog'; box.className = 'match-dialog watch-sheet'; box.setAttribute('aria-labelledby', 'watch-title');
    document.body.append(box);
    box.addEventListener('click', event => {
      const button = event.target.closest('button'); if (!button) return;
      const { watchOpen, watchPlay, watchSearch, watchRequest, watchAction } = button.dataset;
      if (watchOpen || watchPlay) { box.close(); (watchPlay ? onPlay : onOpen)(watchPlay || watchOpen); return; }
      const pick = current?.discover.find(entry => entry.key === (watchSearch || watchRequest));
      if (pick) { box.close(); (watchSearch ? onSearch : onRequest)(pick); return; }
      if (watchAction === 'close') box.close();
      if (watchAction === 'another') void load(true);
      if (watchAction === 'retry') void load(false);
      if (watchAction === 'cancel') cancel();
      // Nothing is left to exclude, so think again from the whole library; the prepared picks may be the ones just seen.
      if (watchAction === 'again') void load(true, true);
    });
    return box;
  }

  const head = '<div class="section-heading"><h2 id="watch-title">What to watch</h2><button class="icon-button" data-watch-action="close" aria-label="Close">×</button></div>';
  const paint = html => { const node = sheet(); node.innerHTML = head + html; applyStyles(node); };

  const ownedCard = pick => {
    const item = itemOf(pick.itemId);
    if (!item) return '';
    const name = displayName(item);
    return `<li class="watch-pick"><button class="watch-cover" data-watch-open="${esc(item.id)}" aria-label="Open ${esc(name)}">${cover(item)}</button>
      <div class="watch-text"><h3>${esc(pick.title || name)}${pick.year ? ` <span class="dim">${esc(pick.year)}</span>` : ''}</h3><p class="muted">${esc(pick.reason)}</p>
      <div class="watch-actions"><button class="pill small primary" data-watch-play="${esc(item.id)}">Play</button><button class="pill small" data-watch-open="${esc(item.id)}">Open</button></div></div></li>`;
  };
  const discoverRow = (pick, data) => {
    const label = `${pick.title}${pick.year ? ` (${pick.year})` : ''}`;
    const action = data.canSearchDownloads && !api.hiddenTabs?.includes('downloads')
      ? `<button class="pill small" data-watch-search="${esc(pick.key)}" aria-label="Search downloads for ${esc(label)}">Search downloads</button>`
      : data.canRequest && api.movieRequests ? `<button class="pill small" data-watch-request="${esc(pick.key)}" aria-label="Request ${esc(label)}">Request</button>` : '';
    return `<li class="watch-pick discover"><span class="watch-cover">${textCover(pick.key, pick.title)}</span>
      <div class="watch-text"><h3>${esc(pick.title)}${pick.year ? ` <span class="dim">${esc(pick.year)}</span>` : ''}</h3><p class="muted">${esc(pick.reason)}</p>${action ? `<div class="watch-actions">${action}</div>` : ''}</div></li>`;
  };

  const ago = iso => {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return !Number.isFinite(minutes) ? '' : minutes < 2 ? 'just now' : minutes < 60 ? `${minutes} minutes ago` : minutes < 120 ? 'an hour ago' : minutes < 2880 ? `${Math.round(minutes / 60)} hours ago` : 'a while ago';
  };
  const thinkingNote = (text) => `<div class="watch-thinking" role="status"><p class="match-note">${text}</p><p class="dim watch-wait">This can take around seven seconds.</p><span class="watch-loader" aria-hidden="true"></span></div>`;

  // `thinking` keeps the current picks on screen, dimmed and inert, until the new ones arrive; Cancel puts them back.
  function show(data, { thinking = false, notice = '' } = {}) {
    current = data;
    const picks = data.picks.map(ownedCard).filter(Boolean), more = data.discover.map(pick => discoverRow(pick, data));
    const empty = !picks.length && !more.length;
    for (const pick of [...data.picks, ...data.discover]) seen.add(pick.key);
    const status = thinking ? thinkingNote('Thinking of something else…') : data.cached && data.generatedAt ? `<p class="dim watch-note">Prepared ${esc(ago(data.generatedAt))}.</p>` : '';
    paint(`${thinking ? status : ''}${notice ? `<p class="match-note" role="alert">${esc(notice)}</p>` : ''}<div class="watch-body${thinking ? ' is-thinking' : ''}"${thinking ? ' inert' : ' aria-live="polite"'}>
      ${empty ? `<p class="match-note watch-empty">${seen.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.'}</p>` : ''}
      ${picks.length ? `<h3 class="season-heading">In your library</h3><ul class="watch-list">${picks.join('')}</ul>` : ''}
      ${more.length ? `<h3 class="season-heading">Not in your library yet</h3><ul class="watch-list">${more.join('')}</ul>` : ''}
    </div>
    <div class="watch-foot">${thinking ? '<span></span>' : data.source === 'fallback' ? '<p class="dim watch-note">Picked by simple rules this time. The suggestion model was not available.</p>' : status || '<span></span>'}
      ${thinking ? '<button class="pill" data-watch-action="cancel">Cancel</button>' : empty && seen.size > 1 ? '<button class="pill" data-watch-action="again">Start over</button>' : empty ? '' : '<button class="pill" data-watch-action="another">Another</button>'}</div>`);
    sheet().querySelector('[data-watch-action=cancel], [data-watch-play], [data-watch-action=another], [data-watch-action=again], .icon-button')?.focus({ focusVisible: false });
  }

  const unavailable = (message, stopped) => paint(`<div class="watch-body" role="${stopped ? 'status' : 'alert'}"><p class="match-note">${message}</p></div><div class="watch-foot"><span></span><button class="pill" data-watch-action="retry">Try again</button></div>`);
  // Cancel retires the request on this side too (its answer is ignored) and the server drops the job, so the cache stays as it was.
  function cancel() {
    run++; controller?.abort();
    if (before) show(before); else { unavailable('Stopped. Nothing was changed.', true); sheet().querySelector('[data-watch-action=retry]')?.focus({ focusVisible: false }); }
  }

  // reset: Start over. Nothing is excluded, and what was seen is forgotten only once the fresh run answers, so a failed one can be tried again.
  async function load(another, reset = false) {
    const id = ++run, previous = current;
    before = previous;
    controller?.abort(); controller = new AbortController();
    const { signal } = controller;
    // Prepared picks come back at once; only a slow answer earns a thinking state, so a quick open does not flash one.
    const later = setTimeout(() => {
      if (id !== run) return;
      if (previous) show(previous, { thinking: true });
      else {
        paint(`${thinkingNote('Looking through your library…')}<div class="watch-foot"><span></span><button class="pill" data-watch-action="cancel">Cancel</button></div>`);
        sheet().querySelector('[data-watch-action=cancel]')?.focus({ focusVisible: false });
      }
    }, another ? 0 : 250);
    try {
      const data = await api.mnemo.whatToWatch(another && !reset ? [...seen].slice(-SEEN_LIMIT) : [], another, signal);
      clearTimeout(later);
      if (reset && id === run) seen = new Set();
      if (id === run && sheet().open) show(data);
    } catch (error) {
      clearTimeout(later);
      if (id !== run || !sheet().open) return;
      // A newer request, from another tab or device, replaced this one: its answer is the cache now, so say nothing.
      const stopped = error.name === 'AbortError' || error.code === 'suggestions-superseded';
      if (previous) { show(previous, stopped ? {} : { notice: failure(error, 'Could not get suggestions.') }); return; }
      unavailable(error.code === 'suggestions-superseded' ? 'Suggestions were updated elsewhere.' : stopped ? 'Stopped. Nothing was changed.' : esc(failure(error, 'Could not get suggestions.')), stopped);
      sheet().querySelector('[data-watch-action=retry]')?.focus({ focusVisible: false });
    }
  }

  return {
    open() {
      seen = new Set(); current = null; before = null;
      sheet().addEventListener('close', () => { run++; controller?.abort(); }, { once: true });
      // Labelled at once; only a slow answer earns the longer thinking state below.
      paint('<div class="watch-body" role="status"><p class="match-note">Looking through your library…</p></div>');
      sheet().showModal();
      void load(false);
    }
  };
}
