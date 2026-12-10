// "What to watch" is a page with no header: the machine is the page. The server picks a few things from your own library and a
// couple it does not have yet; reels of your posters spin, stop one after another on the picks, and a bar drops under each with
// why it was chosen. Suggestions not in the library slide in from the side. `nav` gives the browser history, so Back closes it.
import { failure } from '../core/client/playback-status.js';
const SEEN_LIMIT = 200;
const CURVE = 'cubic-bezier(.2,.75,.15,1)';
const GHOSTS = 3;
// Each open is a visit with its own picks and exclusions, so Back and Forward bring back the right ones. A few are kept.
const VISITS = 20;
// Reels stop one after another with a beat between them.
const STOPS = [1250, 1850, 2450];
// A drum is a ten-sided cylinder of posters; its radius, in poster heights, makes the faces meet edge to edge.
const FACES = 10, STEP = 360 / FACES, DEPTH = (1 / (2 * Math.tan(Math.PI / FACES))).toFixed(4);
// shortcut: the layout switcher is temporary; once a variation is chosen the other two and the switcher are deleted.
export const VARIANTS = [['drums', 'A', 'Three drums'], ['wheel', 'B', 'One wheel'], ['wall', 'C', 'Slot wall']];
const VARIANT_KEY = 'matro.watchVariant';
const mod = (a, n) => ((a % n) + n) % n;

export function createWatchPage({ api, el, esc, pickCover, reelCovers, textCover, icon, applyStyles, palette, reduced, onOpen, onSearch, onRequest, nav, layers }) {
  let layer = null, opener = null, onKey = null, closing = false, sub = null, wait = null, actions = null, body = null, switcher = null;
  let run = 0, seen = new Set(), current = null, before = null, controller = null, loading = false;
  // Animations in flight, the slow-answer timer, and a token so a landing that ends after a newer paint changes nothing.
  let reels = [], waitTimer = 0, painted = 0, visit = 0, nextVisit = Date.now(), machine = null;
  let variant = (() => { try { const saved = localStorage.getItem(VARIANT_KEY); return VARIANTS.some(([id]) => id === saved) ? saved : 'drums'; } catch { return 'drums'; } })();
  const visits = new Map();
  const track = animation => { reels.push(animation); return animation; };
  function stopReels() {
    for (const animation of reels) animation.cancel();
    reels = [];
    clearTimeout(waitTimer); waitTimer = 0;
  }

  const node = (tag, className) => { const made = document.createElement(tag); made.className = className; return made; };
  const shuffled = list => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } return out; };
  function randomCovers(count) {
    const pool = reelCovers(), out = [];
    while (pool.length && out.length < count) out.push(...shuffled(pool));
    return out.slice(0, count);
  }
  // Markup only: copying live nodes would carry inline styles the web CSP refuses; data-hue sets the colour again.
  const paint = (target, html) => { target.innerHTML = html; applyStyles(target); };

  // A drum: a cylinder of posters seen from the front, curving away and darkening at the top and bottom. It spins top-down
  // and lands on a pick, overshooting a little before it settles.
  function drum(host) {
    const box = node('span', 'watch-reel wtw-drum'), cylinder = node('span', 'wtw-cylinder');
    const faces = randomCovers(FACES).map((html, index) => {
      const face = node('span', 'wtw-face');
      face.style.transform = `rotateX(${index * STEP}deg) translateZ(calc(var(--h) * ${DEPTH}))`;
      paint(face, html);
      return face;
    });
    cylinder.append(...faces); box.append(cylinder); host.append(box);
    let angle = 0, spinning = null;
    const turn = a => `translateZ(calc(var(--h) * -${DEPTH})) rotateX(${a}deg)`;
    cylinder.style.transform = turn(0);
    const SPIN = 820;
    const now = () => spinning ? angle - 360 * ((spinning.currentTime || 0) % SPIN) / SPIN : angle;
    function put(html) {
      const from = now(); spinning?.cancel(); spinning = null;
      // The pick goes on the face at the back, out of sight, so it never swaps in view.
      const target = mod(Math.round(-from / STEP) + FACES / 2, FACES);
      paint(faces[target], html); faces.forEach(face => face.classList.toggle('wtw-picked', face === faces[target]));
      return { from, target };
    }
    return {
      front: () => box.querySelector('.wtw-picked .cover'),
      spin() {
        if (reduced() || spinning) return;
        box.classList.add('spinning');
        spinning = track(cylinder.animate([{ transform: turn(angle) }, { transform: turn(angle - 360) }], { duration: SPIN, iterations: Infinity }));
      },
      land(html, duration) {
        const { from, target } = put(html);
        let to = -target * STEP;
        while (from - to < 540) to -= 360;
        angle = to; cylinder.style.transform = turn(to);
        if (reduced()) { box.classList.remove('spinning'); return Promise.resolve(); }
        box.classList.add('spinning');
        const animation = track(cylinder.animate([{ transform: turn(from), easing: CURVE }, { transform: turn(to - 7), offset: .86, easing: 'ease-in-out' }, { transform: turn(to) }], { duration }));
        return animation.finished.then(() => box.classList.remove('spinning'), () => {});
      },
      settle(html) { const { target } = put(html); angle = -target * STEP; cylinder.style.transform = turn(angle); box.classList.remove('spinning'); }
    };
  }

  // A strip: a full-height column of posters that runs top-down and stops with its pick in the middle (the slot wall).
  function strip(host) {
    const box = node('span', 'watch-reel wtw-strip'), band = node('span', 'wtw-band');
    box.append(band); host.append(box);
    const loop = randomCovers(8);
    paint(band, [...loop, ...loop].join(''));
    let spinning = null;
    const frame = () => band.firstElementChild?.offsetHeight || 1;
    const middle = () => box.offsetHeight / 2 - 3.5 * frame();
    function put(html) {
      spinning?.cancel(); spinning = null;
      // Three above the pick and a long run below it: the run is what rolls past on the way in.
      paint(band, [...randomCovers(3), html, ...randomCovers(16)].join(''));
      band.children[3]?.classList.add('wtw-picked');
    }
    return {
      front: () => band.querySelector('.wtw-picked'),
      spin() {
        if (reduced() || spinning) return;
        paint(band, [...loop, ...loop].join(''));
        const cycle = loop.length * frame();
        box.classList.add('spinning');
        spinning = track(band.animate([{ transform: `translateY(${-cycle}px)` }, { transform: 'translateY(0)' }], { duration: loop.length * 85, iterations: Infinity }));
      },
      land(html, duration) {
        put(html);
        const end = middle(), start = box.offsetHeight - band.children.length * frame();
        band.style.transform = `translateY(${end}px)`;
        if (reduced()) { box.classList.remove('spinning'); return Promise.resolve(); }
        box.classList.add('spinning');
        const animation = track(band.animate([{ transform: `translateY(${start}px)`, easing: CURVE }, { transform: `translateY(${end + 16}px)`, offset: .86, easing: 'ease-in-out' }, { transform: `translateY(${end}px)` }], { duration }));
        return animation.finished.then(() => box.classList.remove('spinning'), () => {});
      },
      settle(html) { put(html); band.style.transform = `translateY(${middle()}px)`; box.classList.remove('spinning'); }
    };
  }

  // A fanned card: the wheel's second and third picks, dealt out from behind the wheel once it has landed.
  function fan(host, side) {
    const box = node('span', `watch-reel wtw-fan ${side}`), face = node('span', 'wtw-face wtw-picked');
    box.append(face); host.append(box);
    return {
      front: () => face.querySelector('.cover'),
      spin() { box.classList.add('waiting'); },
      land(html, duration, delay = 0) {
        paint(face, html); box.classList.remove('waiting');
        if (reduced()) return Promise.resolve();
        const animation = track(box.animate([{ opacity: 0, transform: `translateX(${side === 'left' ? 70 : -70}%) scale(.6)`, offset: 0 }], { duration: 760, delay, easing: CURVE, fill: 'backwards' }));
        return animation.finished.then(() => {}, () => {});
      },
      settle(html) { paint(face, html); box.classList.remove('waiting'); }
    };
  }

  // The machine for one variation: a slot per pick (a button once there is a pick), and for the wall, decorative columns either side.
  function build(count) {
    stopReels(); painted++;
    const list = node('ul', `watch-cards wtw-${variant}`), slots = [], deco = [];
    const slot = make => {
      const item = node('li', 'watch-pick'), button = node('button', 'wtw-pick');
      button.type = 'button';
      const stage = node('span', 'wtw-stage'), bar = node('span', 'wtw-bar');
      stage.setAttribute('aria-hidden', 'true');
      stage.append(node('span', 'wtw-halo'));
      const mover = make(stage);
      stage.append(node('span', 'wtw-sweep'));
      button.append(stage, bar); item.append(button);
      return { item, button, bar, mover };
    };
    if (variant === 'wheel') {
      const sides = ['centre', 'left', 'right'];
      for (let i = 0; i < count; i++) {
        const entry = slot(host => i === 0 ? drum(host) : fan(host, sides[i] || 'right'));
        entry.item.classList.add(`wtw-${sides[i] || 'right'}`);
        slots.push(entry);
      }
      list.append(...slots.map(({ item }) => item));
    } else if (variant === 'wall') {
      const h = Math.min(innerHeight * .3, innerWidth * .2), width = h * 2 / 3 + 14;
      const side = Math.max(1, Math.ceil((innerWidth / 2 - count * width / 2) / width) + 1);
      const column = () => { const item = node('li', 'wtw-deco'); item.setAttribute('aria-hidden', 'true'); deco.push(strip(item)); return item; };
      const left = Array.from({ length: side }, column);
      for (let i = 0; i < count; i++) slots.push(slot(strip));
      list.append(...left, ...slots.map(({ item }) => item), ...Array.from({ length: side }, column));
    } else {
      for (let i = 0; i < count; i++) slots.push(slot(drum));
      list.append(...slots.map(({ item }) => item));
    }
    return { list, slots, deco, variant };
  }

  // Waiting: every reel spins until an answer arrives; the page has its shape before the picks.
  function ghosts() {
    stopReels();
    body.innerHTML = '';
    machine = null;
    if (reduced()) return;
    machine = build(GHOSTS);
    body.inert = true;
    body.append(machine.list);
    for (const entry of machine.slots) entry.mover.spin();
    for (const column of machine.deco) column.spin();
  }

  const ago = iso => {
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return !Number.isFinite(minutes) ? '' : minutes < 2 ? 'just now' : minutes < 60 ? `${minutes} minutes ago` : minutes < 120 ? 'an hour ago' : minutes < 2880 ? `${Math.round(minutes / 60)} hours ago` : 'a while ago';
  };
  const discoverAction = data => data.canSearchDownloads && !api.hiddenTabs?.includes('downloads') ? 'search' : data.canRequest && api.movieRequests ? 'request' : '';
  // Not in the library: quieter rows that slide in from the side. The whole row is the action, so there are no buttons to aim for.
  function discoverRow(pick, action, index) {
    const label = `${pick.title}${pick.year ? ` (${pick.year})` : ''}`;
    const inner = `<span class="watch-thumb">${textCover(pick.key, pick.title)}</span><span class="watch-text"><span class="watch-name">${esc(pick.title)}${pick.year ? ` <span class="dim">${esc(pick.year)}</span>` : ''}</span><span class="watch-why" id="watch-more-why-${index}">${esc(pick.reason)}</span>${action ? `<span class="watch-go">${action === 'search' ? 'Search downloads' : 'Request'}</span>` : ''}</span>`;
    return `<li class="watch-pick discover">${action ? `<button type="button" class="watch-row" data-watch-${action}="${esc(pick.key)}" aria-label="${action === 'search' ? 'Search downloads for' : 'Request'} ${esc(label)}" aria-describedby="watch-more-why-${index}">${inner}</button>` : `<div class="watch-row">${inner}</div>`}</li>`;
  }

  function setActions(html) {
    const had = actions.contains(document.activeElement) || document.activeElement === document.body;
    actions.innerHTML = html;
    if (had) actions.querySelector('button')?.focus({ focusVisible: false });
  }
  const reroll = `<button class="pill" data-watch-action="another">${icon('dice')}Re-roll</button>`;
  function status(text, slow = false) { sub.textContent = text; wait.textContent = slow ? 'This can take around seven seconds.' : ''; }

  // The pick's colour: it lights the halo behind the landed poster and washes the page softly.
  async function colour(entry, token) {
    const cover = entry.mover.front(); if (!cover) return;
    const colours = await palette(cover).catch(() => null);
    if (!colours || token !== painted || !body) return;
    entry.item.style.setProperty('--glow', colours[1]);
    body.style.setProperty('--wash', colours[1]);
  }
  const hit = (entry, token) => { if (token !== painted) return; entry.item.classList.add('landed', 'hit'); void colour(entry, token); };

  function show(data, { animate = false, notice = '' } = {}) {
    clearTimeout(waitTimer); waitTimer = 0; loading = false;
    current = data;
    visits.delete(visit); visits.set(visit, { current, seen });
    if (visits.size > VISITS) visits.delete(visits.keys().next().value);
    const action = discoverAction(data);
    const picks = data.picks.map(pick => ({ pick, cover: pickCover(pick.itemId) })).filter(entry => entry.cover);
    const more = data.discover.map((pick, index) => discoverRow(pick, action, index));
    const empty = !picks.length && !more.length;
    for (const pick of [...data.picks, ...data.discover]) seen.add(pick.key);
    status(data.source === 'fallback' ? 'Picked by simple rules this time. The suggestion model was not available.' : data.cached && data.generatedAt ? `Prepared ${ago(data.generatedAt)}.` : '');
    // Reels already spinning for at least this many picks land where they are; otherwise the machine is built again.
    const reuse = animate && machine?.variant === variant && machine.slots.length >= picks.length && machine.list.isConnected;
    if (!reuse) machine = picks.length ? build(picks.length) : (stopReels(), null);
    const token = ++painted;
    body.removeAttribute('inert'); body.classList.remove('is-thinking', 'is-landing');
    for (const old of body.querySelectorAll(':scope > :not(.watch-cards)')) old.remove();
    body.querySelector(':scope > .watch-cards')?.remove();
    if (machine) {
      machine.slots.splice(picks.length).forEach(({ item }) => item.remove());
      body.append(machine.list);
      machine.slots.forEach((entry, index) => {
        const { pick } = picks[index], id = `watch-why-${index}`;
        entry.item.classList.remove('landed', 'hit');
        entry.button.dataset.detail = pick.itemId;
        entry.button.setAttribute('aria-label', `Open ${pick.title}`);
        entry.button.setAttribute('aria-describedby', id);
        entry.bar.innerHTML = `<span class="wtw-bar-title">${esc(pick.title)}${pick.year ? ` <span class="wtw-year">${esc(pick.year)}</span>` : ''}</span><span class="wtw-why" id="${id}">${esc(pick.reason)}</span>`;
      });
    }
    body.insertAdjacentHTML('afterbegin', `${notice ? `<p class="match-note watch-notice" role="alert">${esc(notice)}</p>` : ''}${empty ? `<p class="watch-empty">${seen.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.'}</p>` : ''}`);
    if (more.length) body.insertAdjacentHTML('beforeend', `<section class="watch-more" aria-labelledby="watch-more"><h2 class="watch-heading" id="watch-more">Not in your library yet</h2><ul class="watch-rows">${more.join('')}</ul></section>`);
    applyStyles(body);
    setActions(empty && seen.size > 1 ? '<button class="pill" data-watch-action="again">Start over</button>' : empty ? '' : reroll);
    const slots = machine?.slots || [];
    if (!animate || reduced()) {
      slots.forEach((entry, index) => { entry.mover.settle(picks[index].cover); entry.item.classList.add('landed'); void colour(entry, token); });
      machine?.deco.forEach(column => column.settle(randomCovers(1)[0] || ''));
      return;
    }
    // Nothing takes focus or a click until it can be seen: the reels and the side column stay inert until they have landed.
    body.classList.add('is-landing'); body.inert = true;
    const fanAt = index => STOPS[0] + 380 * (index - 1) + 150;
    const last = variant === 'wheel' ? (slots.length > 1 ? fanAt(slots.length - 1) + 760 : STOPS[0]) : STOPS[Math.min(slots.length, STOPS.length) - 1] || 0;
    body.querySelector('.watch-more')?.style.setProperty('--after', `${last + 200}ms`);
    const landings = slots.map((entry, index) => {
      const landing = variant === 'wheel' && index > 0 ? entry.mover.land(picks[index].cover, 0, fanAt(index)) : entry.mover.land(picks[index].cover, STOPS[index] || STOPS.at(-1) + 600 * (index - 2));
      return landing.then(() => hit(entry, token));
    });
    machine?.deco.forEach(column => void column.land(randomCovers(1)[0] || '', 900 + Math.random() * 1500));
    void Promise.all(landings)
      .then(() => body?.querySelector('.watch-more')?.getAnimations()[0]?.finished).catch(() => {})
      .then(() => { if (token === painted && body) { body.inert = false; body.classList.remove('is-landing'); } });
  }

  function unavailable(message, stopped) {
    stopReels(); painted++; machine = null; loading = false;
    body.removeAttribute('inert'); body.classList.remove('is-thinking', 'is-landing');
    body.innerHTML = `<p class="watch-empty" role="${stopped ? 'status' : 'alert'}">${message}</p>`;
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
    before = previous; loading = true;
    controller?.abort(); controller = new AbortController();
    const { signal } = controller;
    // The reels are the wait. Picks on screen spin again where they are; suggestions only from outside the library stay, dimmed.
    if (previous) {
      painted++;
      body.setAttribute('inert', ''); body.classList.add('is-thinking');
      machine?.slots.forEach(entry => { entry.item.classList.remove('landed', 'hit'); entry.mover.spin(); });
      machine?.deco.forEach(column => column.spin());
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

  function setVariant(next) {
    if (next === variant || !body) return;
    variant = next;
    try { localStorage.setItem(VARIANT_KEY, next); } catch {}
    switcher.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.watchVariant === variant)));
    // The new layout plays its own reveal; while still waiting it spins in the new shape.
    machine = null;
    if (loading) { stopReels(); body.querySelector(':scope > .watch-cards')?.remove(); machine = build(Math.max(GHOSTS, current?.picks.length || 0)); body.prepend(machine.list); for (const entry of machine.slots) entry.mover.spin(); for (const column of machine.deco) column.spin(); }
    else if (current) show(current, { animate: true });
  }

  function onClick(event) {
    const target = event.target.closest('button'); if (!target) return;
    const { watchSearch, watchRequest, watchAction, watchVariant, detail } = target.dataset;
    // The document-wide handler would open the title a second time.
    if (detail) { event.stopPropagation(); close(true); onOpen(detail); return; }
    if (watchVariant) { setVariant(watchVariant); return; }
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
    // No visible header: the reels are the page. The heading stays for screen readers and takes focus on arrival.
    const title = el('h1', { class: 'sr-only', id: 'watch-title', tabindex: -1 }, 'What to watch');
    sub = el('p', { class: 'wtw-status-line', role: 'status' });
    wait = el('p', { class: 'wtw-status-line wtw-wait', role: 'status' });
    actions = el('div', { class: 'watch-actions' });
    switcher = el('div', { class: 'wtw-variants', role: 'group', 'aria-label': 'Layout variation' },
      VARIANTS.map(([id, letter, name]) => el('button', { type: 'button', class: 'wtw-variant', 'data-watch-variant': id, 'aria-pressed': String(id === variant), title: name, 'aria-label': `Variation ${letter}: ${name}` }, letter)));
    body = el('div', { class: 'watch-body', 'aria-live': 'polite' });
    const back = el('button', { class: 'web-back', type: 'button', 'aria-label': 'Close What to watch', title: 'Back (Esc)', onclick: () => close() }, '←');
    layer = el('div', { class: 'web-layer set-layer watch-layer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'watch-title' }, back,
      el('div', { class: 'watch-page' }, title, el('div', { class: 'wtw-status' }, sub, wait), body, actions, switcher));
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
    closing = false; run++; controller?.abort(); stopReels(); painted++; loading = false;
    document.removeEventListener('keydown', onKey, true);
    layer.remove(); layer = null; body = actions = sub = wait = switcher = machine = null; visit = 0;
    if (!document.querySelector('.web-layer')) document.body.classList.remove('web-layer-open');
    layers();
    if (!internal) { if (nav()?.stateMatches(state => state.watch)) nav().replace(); else nav()?.push(); }
    // The carousel re-renders its meta panel, so the button that opened the page may have been replaced.
    const back = opener?.isConnected ? opener : opener?.matches?.('[data-action=what-to-watch]') ? document.querySelector('[data-action=what-to-watch]') : null;
    back?.focus({ preventScroll: true });
    opener = null;
  }

  // Reduce motion turned on mid-spin: stop the reels and show what is there.
  function motion() {
    if (!body || !reduced()) return;
    stopReels();
    if (current && !loading) show(current);
    else body.querySelectorAll('.watch-reel').forEach(reel => reel.classList.remove('spinning'));
  }

  return { open, close, motion, isOpen: () => !!layer?.isConnected, visit: () => layer ? visit : false };
}
