// "What to watch" is a page, like Watch history: a few things from your own library, and a couple the library does not have yet.
// The server picks; this page shows the result as library cards that land out of spinning reels of posters, and hands a choice
// back to the app (open the title, search downloads, request). `nav` gives the browser history, so Back closes the page.
import { failure } from '../core/client/playback-status.js';
const SEEN_LIMIT = 200;
// The one motion curve. Reels stop one after another; the last lands well inside two seconds.
const CURVE = 'cubic-bezier(.2,.75,.15,1)';
const LAND = [1100, 1400, 1700];
const GHOSTS = 3;
// Each open is a visit with its own picks and exclusions, so Back and Forward bring back the right ones. A few are kept.
const VISITS = 20;

export function createWatchPage({ api, el, esc, card, pickCover, reelCovers, textCover, icon, applyStyles, reduced, onOpen, onSearch, onRequest, nav, layers }) {
  let layer = null, opener = null, onKey = null, closing = false, sub = null, wait = null, actions = null, body = null;
  let run = 0, seen = new Set(), current = null, before = null, controller = null;
  // Spins and landings in flight, the slow-answer timer, and a token so a landing that ends after a newer paint changes nothing.
  let reels = [], waitTimer = 0, painted = 0, visit = 0, nextVisit = Date.now();
  const visits = new Map();
  function stopReels() {
    for (const animation of reels) animation.cancel();
    reels = [];
    clearTimeout(waitTimer); waitTimer = 0;
  }

  const shuffled = list => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } return out; };
  // A strip of random posters to spin through, ending on `last` when there is one.
  // `loop` repeats the first picture at the end so an endless spin never jumps.
  function strip(count, last = '', loop = false) {
    const pool = reelCovers(), frames = [];
    while (pool.length && frames.length < count) frames.push(...shuffled(pool));
    const shown = frames.slice(0, count);
    return `<span class="watch-strip">${shown.join('')}${loop && shown.length ? shown[0] : ''}${last}</span>`;
  }
  const reel = html => { const node = document.createElement('span'); node.className = 'watch-reel'; node.setAttribute('aria-hidden', 'true'); node.innerHTML = html; applyStyles(node); return node; };

  // Waiting: every cover spins on its own loop until an answer arrives.
  function spin(covers) {
    if (reduced()) return;
    covers.forEach((cover, index) => {
      cover.querySelector('.watch-reel')?.remove();
      const node = reel(strip(9, '', true)), band = node.firstChild, frames = band.children.length - 1;
      if (frames < 1) return;
      cover.append(node);
      const height = cover.offsetHeight;
      reels.push(band.animate([{ transform: 'translateY(0)' }, { transform: `translateY(${-frames * height}px)` }], { duration: frames * (95 + index * 12), iterations: Infinity }));
    });
  }
  // Landing: each reel runs through a fresh strip that ends on its pick, slowing to a stop; the card's text follows it in.
  function land(cards, covers) {
    return Promise.all(cards.map((node, index) => {
      const cover = node.querySelector('.cover');
      cover.querySelector('.watch-reel')?.remove();
      if (reduced()) { node.classList.add('landed'); return null; }
      // The last frame is the pick's own cover, from its markup: copying the live node would carry inline styles the web CSP refuses.
      const count = 10 + index * 4, picture = covers[index] || '';
      const box = reel(strip(count, picture)), band = box.firstChild, frames = band.children.length - 1;
      cover.append(box);
      const done = () => { box.remove(); node.classList.add('landed'); };
      if (!frames) { done(); return null; }
      const animation = band.animate([{ transform: 'translateY(0)' }, { transform: `translateY(${-frames * cover.offsetHeight}px)` }], { duration: LAND[index] || LAND.at(-1) + 300 * (index - 2), easing: CURVE, fill: 'forwards' });
      reels.push(animation);
      return animation.finished.then(done, done);
    }));
  }

  const ago = iso => {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return !Number.isFinite(minutes) ? '' : minutes < 2 ? 'just now' : minutes < 60 ? `${minutes} minutes ago` : minutes < 120 ? 'an hour ago' : minutes < 2880 ? `${Math.round(minutes / 60)} hours ago` : 'a while ago';
  };
  const discoverAction = data => data.canSearchDownloads && !api.hiddenTabs?.includes('downloads') ? 'search' : data.canRequest && api.movieRequests ? 'request' : '';
  // Not in the library: quieter rows to the side. The whole row is the action, so there are no buttons to aim for.
  function discoverRow(pick, action, index) {
    const label = `${pick.title}${pick.year ? ` (${pick.year})` : ''}`;
    const inner = `<span class="watch-thumb">${textCover(pick.key, pick.title)}</span><span class="watch-text"><span class="watch-name">${esc(pick.title)}${pick.year ? ` <span class="dim">${esc(pick.year)}</span>` : ''}</span><span class="watch-why" id="watch-why-${index}">${esc(pick.reason)}</span>${action ? `<span class="watch-go">${action === 'search' ? 'Search downloads' : 'Request'}</span>` : ''}</span>`;
    return `<li class="watch-pick discover">${action ? `<button type="button" class="watch-row" data-watch-${action}="${esc(pick.key)}" aria-label="${action === 'search' ? 'Search downloads for' : 'Request'} ${esc(label)}" aria-describedby="watch-why-${index}">${inner}</button>` : `<div class="watch-row">${inner}</div>`}</li>`;
  }

  function setActions(html) {
    const had = actions.contains(document.activeElement) || document.activeElement === document.body;
    actions.innerHTML = html;
    if (had) actions.querySelector('button')?.focus({ focusVisible: false });
  }
  const reroll = `<button class="pill" data-watch-action="another">${icon('dice')}Re-roll</button>`;
  function status(text, slow = false) { sub.textContent = text; wait.textContent = slow ? 'This can take around seven seconds.' : ''; }

  // `spinning`: the current picks spin again in place, inert, until the new ones arrive; Cancel puts them back.
  function show(data, { animate = false, notice = '' } = {}) {
    stopReels();
    const token = ++painted;
    current = data;
    visits.delete(visit); visits.set(visit, { current, seen });
    if (visits.size > VISITS) visits.delete(visits.keys().next().value);
    const action = discoverAction(data);
    const picks = data.picks.map(pick => ({ pick, html: card(pick.itemId, pick.reason) })).filter(entry => entry.html);
    const more = data.discover.map((pick, index) => discoverRow(pick, action, index));
    const empty = !picks.length && !more.length;
    for (const pick of [...data.picks, ...data.discover]) seen.add(pick.key);
    status(data.source === 'fallback' ? 'Picked by simple rules this time. The suggestion model was not available.' : data.cached && data.generatedAt ? `Prepared ${ago(data.generatedAt)}.` : '');
    body.removeAttribute('inert'); body.classList.remove('is-thinking');
    body.innerHTML = `${notice ? `<p class="match-note" role="alert">${esc(notice)}</p>` : ''}
      ${empty ? `<p class="hist-empty watch-empty">${seen.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.'}</p>` : ''}
      ${picks.length ? `<section class="watch-owned" aria-labelledby="watch-owned"><h2 class="watch-heading" id="watch-owned">In your library</h2><ul class="watch-cards">${picks.map(({ html }) => `<li class="watch-pick">${html}</li>`).join('')}</ul></section>` : ''}
      ${more.length ? `<section class="watch-more" aria-labelledby="watch-more"><h2 class="watch-heading" id="watch-more">Not in your library yet</h2><ul class="watch-rows">${more.join('')}</ul></section>` : ''}`;
    applyStyles(body);
    const cards = [...body.querySelectorAll('.watch-cards .card')];
    if (animate && !reduced()) {
      // Nothing takes focus or a click until it can be seen: the cards and the side column stay inert until they have landed.
      body.classList.add('is-landing'); body.inert = true;
      body.querySelector('.watch-more')?.style.setProperty('--after', `${LAND[Math.min(cards.length, LAND.length) - 1] || 0}ms`);
      void land(cards, picks.map(({ pick }) => pickCover(pick.itemId)))
        .then(() => body?.querySelector('.watch-more')?.getAnimations()[0]?.finished).catch(() => {})
        .then(() => { if (token === painted && body) body.inert = false; });
    } else cards.forEach(node => node.classList.add('landed'));
    setActions(empty && seen.size > 1 ? '<button class="pill" data-watch-action="again">Start over</button>' : empty ? '' : reroll);
  }

  // The first wait: three blank cards spinning, so the page has its shape before the answer.
  function ghosts() {
    stopReels();
    body.innerHTML = reduced() ? '' : `<section class="watch-owned"><h2 class="watch-heading">In your library</h2><ul class="watch-cards" aria-hidden="true">${'<li class="watch-pick"><span class="card"><span class="cover"></span><span class="card-name">&nbsp;</span></span></li>'.repeat(GHOSTS)}</ul></section>`;
    spin([...body.querySelectorAll('.cover')]);
  }

  function unavailable(message, stopped) {
    stopReels(); painted++;
    body.removeAttribute('inert'); body.classList.remove('is-thinking');
    body.innerHTML = `<p class="hist-empty watch-empty" role="${stopped ? 'status' : 'alert'}">${message}</p>`;
    status('');
    setActions('<button class="pill" data-watch-action="retry">Try again</button>');
  }
  // Cancel retires the request on this side too (its answer is ignored) and the server drops the job, so the cache stays as it was.
  function cancel() {
    run++; controller?.abort();
    if (before) show(before); else unavailable('Stopped. Nothing was changed.', true);
  }

  // reset: Start over. Nothing is excluded, and what was seen is forgotten only once the fresh run answers, so a failed one can be tried again.
  async function load(another, reset = false) {
    const id = ++run, previous = current;
    before = previous;
    controller?.abort(); controller = new AbortController();
    const { signal } = controller;
    // The reels are the wait. Picks already on screen spin again where they are; only a slow answer earns the longer note.
    // Suggestions only from outside the library stay where they are, dimmed; there is nothing of yours to spin.
    if (previous) {
      const cards = [...body.querySelectorAll('.watch-cards .card')];
      stopReels(); painted++;
      body.setAttribute('inert', ''); body.classList.add('is-thinking');
      cards.forEach(node => node.classList.remove('landed'));
      spin(cards.map(node => node.querySelector('.cover')));
    } else ghosts();
    status(another ? 'Thinking of something else…' : 'Looking through your library…');
    setActions('<button class="pill" data-watch-action="cancel">Cancel</button>');
    waitTimer = setTimeout(() => { if (id === run && sub) status(sub.textContent, true); }, another ? 0 : 250);
    try {
      const data = await api.mnemo.whatToWatch(another && !reset ? [...seen].slice(-SEEN_LIMIT) : [], another, signal);
      if (reset && id === run) seen = new Set();
      if (id === run && layer) show(data, { animate: true });
    } catch (error) {
      if (id !== run || !layer) return;
      // A newer request, from another tab or device, replaced this one: its answer is the cache now, so say nothing.
      const stopped = error.name === 'AbortError' || error.code === 'suggestions-superseded';
      if (previous) { show(previous, stopped ? {} : { notice: failure(error, 'Could not get suggestions.') }); return; }
      unavailable(error.code === 'suggestions-superseded' ? 'Suggestions were updated elsewhere.' : stopped ? 'Stopped. Nothing was changed.' : esc(failure(error, 'Could not get suggestions.')), stopped);
    }
  }

  function onClick(event) {
    const target = event.target.closest('button'); if (!target) return;
    const { watchSearch, watchRequest, watchAction, detail } = target.dataset;
    // The document-wide handler would open the title a second time.
    if (detail) { event.stopPropagation(); close(true); onOpen(detail); return; }
    const pick = current?.discover.find(entry => entry.key === (watchSearch || watchRequest));
    if (pick) { close(true); (watchSearch ? onSearch : onRequest)(pick); return; }
    if (watchAction === 'another') void load(true);
    if (watchAction === 'retry') void load(false);
    if (watchAction === 'cancel') cancel();
    // Nothing is left to exclude, so think again from the whole library; the prepared picks may be the ones just seen.
    if (watchAction === 'again') void load(true, true);
  }

  // `visit`: a Back or Forward step names the visit it recorded; one still kept comes back as it was left, without asking again.
  function open({ visit: step = 0 } = {}) {
    if (layer?.isConnected) return;
    const kept = step && visits.get(step);
    visit = step || ++nextVisit;
    opener = document.activeElement;
    const title = el('h1', { class: 'page-title', id: 'watch-title', tabindex: -1 }, 'What to watch');
    sub = el('p', { class: 'page-sub', role: 'status' });
    wait = el('p', { class: 'page-sub watch-wait', role: 'status' });
    actions = el('div', { class: 'head-actions watch-actions' });
    body = el('div', { class: 'watch-body', 'aria-live': 'polite' });
    const back = el('button', { class: 'web-back', type: 'button', 'aria-label': 'Close What to watch', title: 'Back (Esc)', onclick: () => close() }, '←');
    layer = el('div', { class: 'web-layer set-layer watch-layer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'watch-title' }, back,
      el('div', { class: 'page watch-page' }, el('header', { class: 'page-head' }, el('div', {}, title, sub, wait), actions), body));
    layer.addEventListener('click', onClick);
    // Esc steps back out of this page only, and only while it is the top layer.
    onKey = event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]') && [...document.querySelectorAll('.web-layer')].at(-1) === layer) { event.preventDefault(); event.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    closing = false;
    document.body.append(layer); document.body.classList.add('web-layer-open'); layers();
    nav()?.push();
    title.focus({ preventScroll: true });
    if (kept) { seen = kept.seen; before = null; show(kept.current); return; }
    seen = new Set(); current = null; before = null;
    void load(false);
  }

  // `internal`: the caller (a browser Back step, or leaving for a title) records the next browser history entry itself.
  function close(internal = false) {
    if (!layer) return;
    if (!internal && closing) return;
    if (!internal && nav()?.backIf(state => state.watch)) { closing = true; return; }
    closing = false; run++; controller?.abort(); stopReels(); painted++;
    document.removeEventListener('keydown', onKey, true);
    layer.remove(); layer = null; body = actions = sub = wait = null; visit = 0;
    if (!document.querySelector('.web-layer')) document.body.classList.remove('web-layer-open');
    layers();
    if (!internal) { if (nav()?.stateMatches(state => state.watch)) nav().replace(); else nav()?.push(); }
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  // Reduce motion turned on mid-spin: stop the reels and show what is there.
  function motion() {
    if (!body || !reduced()) return;
    stopReels();
    body.querySelectorAll('.watch-reel').forEach(node => node.remove());
    body.querySelector('.watch-cards[aria-hidden]')?.closest('section')?.remove();
    body.querySelectorAll('.watch-cards .card').forEach(node => node.classList.add('landed'));
    if (!body.classList.contains('is-thinking')) body.inert = false;
  }

  return { open, close, motion, isOpen: () => !!layer?.isConnected, visit: () => layer ? visit : false };
}
