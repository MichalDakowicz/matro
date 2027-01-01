// "What to watch" is a page with no header: the machine is the page. The server picks a few things from your own library and a
// couple it does not have yet; drums of your posters turn, come to rest one after another on the picks, and a bar eases down under
// each with why it was chosen. Suggestions not in the library slide in from the side. `nav` gives the browser history, so Back
// closes it. Everything that comes, goes or moves eases on the house curve: nothing cuts in, cuts out or flashes.
import { failure } from '../core/client/playback-status.js';
const SEEN_LIMIT = 200;
const CURVE = 'cubic-bezier(.2,.75,.15,1)';
// The house curve played backwards: it leaves rest gently and ends at speed, so a drum can spin up into its steady turn.
const CURVE_IN = 'cubic-bezier(.85,0,.8,.25)';
const GHOSTS = 3;
// Each open is a visit with its own picks and exclusions, so Back and Forward bring back the right ones. A few are kept.
const VISITS = 20;
// The drums come to rest one after another with a beat between them.
const STOPS = [1300, 1900, 2500];
// A drum is a round cylinder of six posters. Each poster is cut into five bands that follow the curve, so there are no flat
// facets to see; RADIUS, in poster heights, makes the bands meet edge to edge.
const POSTERS = 6, BANDS = 5, FACES = POSTERS * BANDS, STEP = 360 / FACES;
const RADIUS = (1 / BANDS / (2 * Math.tan(Math.PI / FACES))).toFixed(4);
// Steady spin in degrees per millisecond, and the spin-up that reaches it: the curve above ends 3.75 times faster than its average.
const SPEED = 360 / 820, UP = 700, UP_TURN = SPEED * UP / 3.75;
const LEAVE = 450;
// How long a lifted poster takes to settle back onto its drum before the drum spins again.
const SETTLE = 380;
const mod = (a, n) => ((a % n) + n) % n;
const centre = poster => (poster * BANDS + (BANDS - 1) / 2) * STEP;

export function createWatchPage({ api, el, esc, pickCover, reelCovers, textCover, icon, applyStyles, palette, reduced, onOpen, onSearch, onRequest, homeEntry, nav, layers }) {
  let layer = null, opener = null, onKey = null, closing = false, sub = null, wait = null, actions = null, body = null;
  let run = 0, seen = new Set(), current = null, before = null, controller = null, loading = false;
  // Animations in flight, the slow-answer timer, and a token so a landing that ends after a newer paint changes nothing.
  let waitTimer = 0, painted = 0, visit = 0, nextVisit = Date.now(), machine = null, line = '';
  const reels = new Set();
  const visits = new Map();
  function track(animation) {
    reels.add(animation);
    const release = () => reels.delete(animation);
    animation.finished.then(release, release);
    return animation;
  }
  // Drums stop where they are (never jump back to where they started), then every animation is let go.
  function stopReels() {
    machine?.slots.forEach(entry => entry.mover?.hold());
    for (const animation of reels) animation.cancel();
    reels.clear();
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

  // What a node shows changes by fading out and back in; a newer change during the fade wins.
  const pending = new WeakMap(), said = new WeakMap();
  function swap(target, apply) {
    if (!target) return;
    const busy = pending.has(target);
    pending.set(target, apply);
    if (busy) return;
    const shown = () => !!(target.textContent.trim() || target.children.length);
    const fadeIn = () => { if (shown()) target.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: CURVE }); };
    if (!shown()) { pending.delete(target); apply(); fadeIn(); return; }
    const out = target.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: CURVE, fill: 'forwards' });
    out.finished.then(() => { const latest = pending.get(target); pending.delete(target); latest(); fadeIn(); out.cancel(); }, () => pending.delete(target));
  }
  const say = (target, text) => { if (!target || (said.get(target) ?? target.textContent) === text) return; said.set(target, text); swap(target, () => { target.textContent = text; }); };

  // Something leaving fades away where it stands (the side column slides back out), and is removed once it has gone.
  function leave(item) {
    if (!item || item.classList.contains('wtw-gone')) return;
    const style = getComputedStyle(item), fixed = style.position === 'fixed';
    if (!fixed) {
      const box = item.getBoundingClientRect();
      Object.assign(item.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, margin: '0' });
    }
    item.classList.add('wtw-gone'); item.inert = true; item.setAttribute('aria-hidden', 'true');
    for (const named of [item, ...item.querySelectorAll('[id]')]) named.removeAttribute('id');
    const slide = fixed && item.matches('.watch-more') && !reduced();
    const animation = item.animate([slide ? { opacity: 0, transform: 'translate(115%, -50%)' } : { opacity: 0 }], { duration: LEAVE, easing: CURVE, fill: 'forwards' });
    animation.finished.then(() => item.remove(), () => item.remove());
  }

  // A drum: a round cylinder of posters seen from the front, curving away and falling into shadow at the top and bottom. It spins
  // up from wherever it is, turns top-down, and comes to rest on a pick at the speed it was turning, with no snap and no bounce.
  function drum(host) {
    const box = node('span', 'watch-reel wtw-drum'), cylinder = node('span', 'wtw-cylinder');
    const faces = Array.from({ length: FACES }, (_, index) => {
      const poster = Math.floor(index / BANDS), band = index % BANDS;
      const face = node('span', 'wtw-face');
      face.style.setProperty('--k', band);
      face.style.transform = `rotateX(${(poster * BANDS + BANDS - 1 - band) * STEP}deg) translateZ(calc(var(--h) * ${RADIUS}))`;
      return face;
    });
    const dress = (poster, html) => faces.slice(poster * BANDS, poster * BANDS + BANDS).forEach(face => paint(face, `<span class="wtw-art">${html}</span>`));
    randomCovers(POSTERS).forEach((html, poster) => dress(poster, html));
    cylinder.append(...faces); box.append(cylinder); host.append(box);
    const turn = a => `translateZ(calc(var(--h) * -${RADIUS})) rotateX(${a}deg)`;
    cylinder.style.transform = turn(-centre(0));
    let motion = null, phase = '';
    const now = () => { try { const m = new DOMMatrix(getComputedStyle(cylinder).transform); return Math.atan2(m.m23, m.m22) * 180 / Math.PI; } catch { return 0; } };
    const speed = () => phase === 'loop' ? SPEED : phase === 'up' ? SPEED * Math.min(1, Math.max(0, (motion?.currentTime || 0) - motion.effect.getTiming().delay) / UP) ** 2 : 0;
    function hold() {
      const at = now(), v = speed();
      motion?.cancel(); motion = null; phase = '';
      cylinder.style.transform = turn(at);
      return { at, v };
    }
    function pick(poster, html) {
      dress(poster, html);
      faces.forEach((face, index) => face.classList.toggle('wtw-picked', Math.floor(index / BANDS) === poster));
    }
    const facing = at => mod(Math.round((-at - centre(0)) / (STEP * BANDS)), POSTERS);
    return {
      hold,
      front: () => box.querySelector('.wtw-picked .cover'),
      // wait: the lifted poster settles back onto the drum first.
      spin(wait = 0) {
        if (reduced() || phase === 'up' || phase === 'loop') return;
        const { at } = hold(), from = at - UP_TURN;
        box.classList.add('spinning');
        const up = motion = track(cylinder.animate([{ transform: turn(at) }, { transform: turn(from) }], { duration: UP, delay: wait, fill: 'backwards', easing: CURVE_IN }));
        phase = 'up'; cylinder.style.transform = turn(from);
        up.finished.then(() => {
          if (motion !== up) return;
          motion = track(cylinder.animate([{ transform: turn(from) }, { transform: turn(from - 360) }], { duration: 360 / SPEED, iterations: Infinity }));
          phase = 'loop';
        }, () => {});
      },
      land(html, duration) {
        const { at: from, v } = hold();
        // The pick goes on the poster at the back, out of sight, so it never changes in view; it rolls in over the top.
        const target = mod(facing(from) + POSTERS / 2, POSTERS);
        pick(target, html);
        const ideal = SPEED * duration / 3.75;
        let distance = mod(from + centre(target), 360);
        while (distance < 90 || Math.abs(distance + 360 - ideal) < Math.abs(distance - ideal)) distance += 360;
        const to = from - distance;
        cylinder.style.transform = turn(to);
        if (reduced()) { box.classList.remove('spinning'); return Promise.resolve(); }
        box.classList.add('spinning');
        // Leaves at the speed it was turning (from rest it eases off gently) and settles on the house curve's long tail.
        const moving = v > SPEED * .2, x1 = moving ? Math.min(.9, Math.max(.05, .75 * distance / (v * duration))) : .45;
        const landing = motion = track(cylinder.animate([{ transform: turn(from) }, { transform: turn(to) }], { duration, easing: `cubic-bezier(${x1.toFixed(3)},${moving ? .75 : 0},.15,1)` }));
        phase = 'land';
        return landing.finished.then(() => { if (motion === landing) { motion = null; phase = ''; box.classList.remove('spinning'); } }, () => {});
      },
      settle(html) {
        const { at } = hold(), poster = facing(at);
        pick(poster, html);
        cylinder.style.transform = turn(-centre(poster));
        box.classList.remove('spinning');
      }
    };
  }

  // The machine: a drum per pick, each a button once there is a pick, with the bar that eases down under it.
  function build(count, withDrums = !reduced()) {
    stopReels(); painted++;
    const list = node('ul', 'watch-cards'), slots = [];
    for (let i = 0; i < count; i++) {
      const item = node('li', 'watch-pick'), button = node('button', 'wtw-pick');
      button.type = 'button';
      const stage = node('span', 'wtw-stage'), bar = node('span', 'wtw-bar');
      stage.setAttribute('aria-hidden', 'true');
      const mover = withDrums ? drum(stage) : null, flat = node('span', 'wtw-flat');
      // The pick lifts off the drum as a flat poster at its true shape; the curved one stays underneath.
      stage.append(flat);
      button.append(stage, bar); item.append(button);
      slots.push({ item, button, bar, mover, flat });
    }
    list.append(...slots.map(({ item }) => item));
    return { list, slots, withDrums };
  }

  // Waiting: the drums spin until an answer arrives; the page has its shape before the picks.
  function ghosts() {
    stopReels();
    for (const old of [...body.children]) leave(old);
    machine = null;
    if (reduced()) return;
    machine = build(GHOSTS);
    body.inert = true;
    body.prepend(machine.list);
    for (const entry of machine.slots) entry.mover.spin();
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
  const barMarkup = (pick, index) => `<span class="wtw-bar-title">${esc(pick.title)}${pick.year ? ` <span class="wtw-year">${esc(pick.year)}</span>` : ''}</span><span class="wtw-why" id="watch-why-${index}">${esc(pick.reason)}</span>`;

  function setActions(html) {
    if (!actions || (said.get(actions) ?? actions.innerHTML) === html) return;
    said.set(actions, html);
    const target = actions;
    target.inert = true;
    swap(target, () => {
      const had = target.contains(document.activeElement) || document.activeElement === document.body;
      target.innerHTML = html;
      target.inert = false;
      if (had && target.closest('.watch-layer')) target.querySelector('button')?.focus({ focusVisible: false });
    });
  }
  const reroll = `<button class="pill" data-watch-action="another">${icon('dice')}Re-roll</button>`;
  function status(text, slow = false) { line = text; say(sub, text); say(wait, slow ? 'This can take around seven seconds.' : ''); }

  // The pick's colour washes the page, faintly.
  async function colour(entry, token) {
    const cover = entry.mover?.front() || entry.flat.querySelector('.cover'); if (!cover) return;
    const colours = await palette(cover).catch(() => null);
    if (!colours || token !== painted || !body) return;
    body.style.setProperty('--pick-wash', colours[1]);
  }
  const land = (entry, token, pick, index) => {
    if (token !== painted) return;
    entry.bar.innerHTML = barMarkup(pick, index);
    paint(entry.flat, pickCover(pick.itemId));
    entry.item.classList.add('landed');
    void colour(entry, token);
    return Promise.allSettled([...entry.flat.getAnimations(), ...entry.bar.getAnimations()].map(animation => animation.finished));
  };

  function show(data, { animate = false, notice = '', replaceSlide = false } = {}) {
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
    // Drums already on the page for the same number of picks turn on from where they are; otherwise new ones fade in.
    const withDrums = !reduced();
    const reuse = machine && machine.withDrums === withDrums && machine.slots.length === picks.length && machine.list.isConnected && !machine.list.classList.contains('wtw-gone');
    if (!reuse) { stopReels(); machine = picks.length ? build(picks.length, withDrums) : null; }
    const token = ++painted;
    if (replaceSlide) body.querySelector('.watch-more:not(.wtw-gone)')?.remove();
    body.removeAttribute('inert'); body.classList.remove('is-thinking', 'is-landing');
    for (const old of [...body.children]) if (old !== machine?.list) leave(old);
    const instant = !animate || !withDrums;
    if (machine) {
      if (!machine.list.isConnected) body.prepend(machine.list);
      machine.slots.forEach((entry, index) => {
        const { pick } = picks[index];
        entry.item.classList.remove('landed');
        entry.button.dataset.detail = pick.itemId;
        entry.button.setAttribute('aria-label', `Open ${pick.title}`);
        entry.button.setAttribute('aria-describedby', `watch-why-${index}`);
        // While a drum turns its bar keeps the last words; the new ones go in once it has lifted out of sight.
        if (instant) entry.bar.innerHTML = barMarkup(pick, index);
      });
    }
    body.insertAdjacentHTML('beforeend', `${notice ? `<p class="match-note watch-notice" role="alert">${esc(notice)}</p>` : ''}${empty ? `<p class="watch-empty">${seen.size > 1 ? 'That is everything I would suggest right now.' : 'Nothing to suggest yet. Watch or add a few titles and suggestions will show up here.'}</p>` : ''}`);
    if (more.length) body.insertAdjacentHTML('beforeend', `<section class="watch-more" aria-labelledby="watch-more"><h2 class="watch-heading" id="watch-more">Not in your library yet</h2><ul class="watch-rows">${more.join('')}</ul></section>`);
    body.classList.toggle('has-more', !!more.length);
    applyStyles(body);
    setActions(empty && seen.size > 1 ? '<button class="pill" data-watch-action="again">Start over</button>' : empty ? '' : reroll);
    const slots = machine?.slots || [];
    if (instant) {
      slots.forEach((entry, index) => { entry.mover?.settle(picks[index].cover); paint(entry.flat, picks[index].cover); entry.item.classList.add('landed'); void colour(entry, token); });
      return;
    }
    // Nothing takes focus or a click until it can be seen: the drums and the side column stay inert until they have landed.
    body.classList.add('is-landing'); body.inert = true;
    const last = STOPS[Math.min(slots.length, STOPS.length) - 1] || 0;
    const discovery = body.querySelector('.watch-more:not(.wtw-gone)');
    discovery?.style.setProperty('--after', `${last + 250}ms`);
    const landings = slots.map((entry, index) => entry.mover.land(picks[index].cover, STOPS[index] || STOPS.at(-1) + 600 * (index - 2)).then(() => land(entry, token, picks[index].pick, index)));
    void Promise.allSettled([...landings, ...(discovery?.getAnimations() || []).map(animation => animation.finished)])
      // is-landing stays until the next paint: taking it off would swap the side column's animation and replay its fade.
      .then(() => { if (token === painted && body) body.inert = false; });
  }

  function unavailable(message, stopped) {
    clearTimeout(waitTimer); waitTimer = 0;
    stopReels(); painted++; loading = false;
    for (const old of [...body.children]) leave(old);
    machine = null;
    body.removeAttribute('inert'); body.classList.remove('is-thinking', 'is-landing', 'has-more');
    body.insertAdjacentHTML('beforeend', `<p class="watch-empty" role="${stopped ? 'status' : 'alert'}">${message}</p>`);
    status('');
    setActions('<button class="pill" data-watch-action="retry">Try again</button>');
  }
  // Cancel retires the request on this side too (its answer is ignored) and the server drops the job, so the cache stays as it was.
  function cancel() {
    run++; controller?.abort();
    if (before) show(before, { animate: true }); else unavailable('Stopped. Nothing was changed.', true);
  }

  // reset: Start over. Nothing is excluded, and what was seen is forgotten only once the fresh run answers, so a failed one can be tried again.
  async function load(another, reset = false) {
    const id = ++run, previous = current;
    before = previous; loading = true;
    controller?.abort(); controller = new AbortController();
    const { signal } = controller;
    // The drums are the wait: picks on screen spin up again from where they are and their bars lift, while the side column slides
    // away. Suggestions only from outside the library stay, dimmed.
    if (previous) {
      painted++;
      body.setAttribute('inert', ''); body.classList.add('is-thinking');
      if (machine) {
        for (const old of [...body.children]) if (old !== machine.list) leave(old);
        machine.slots.forEach(entry => { entry.item.classList.remove('landed'); entry.mover?.spin(SETTLE); });
      }
    } else ghosts();
    status(another ? 'Thinking of something else…' : 'Looking through your library…');
    setActions('<button class="pill" data-watch-action="cancel">Cancel</button>');
    waitTimer = setTimeout(() => { if (id === run && sub) status(line, true); }, 250);
    try {
      const data = await api.mnemo.whatToWatch(another && !reset ? [...seen].slice(-SEEN_LIMIT) : [], another, signal);
      if (reset && id === run) seen = new Set();
      if (id === run && layer) show(data, { animate: true });
    } catch (error) {
      if (id !== run || !layer) return;
      // A newer request, from another tab or device, replaced this one: its answer is the cache now, so say nothing.
      const stopped = error.name === 'AbortError' || error.code === 'suggestions-superseded';
      if (previous) { show(previous, stopped ? { animate: true } : { animate: true, notice: failure(error, 'Could not get suggestions.') }); return; }
      unavailable(error.code === 'suggestions-superseded' ? 'Suggestions were updated elsewhere.' : stopped ? 'Stopped. Nothing was changed.' : esc(failure(error, 'Could not get suggestions.')), stopped);
    }
  }

  function onClick(event) {
    const target = event.target.closest('button'); if (!target) return;
    const { watchSearch, watchRequest, watchAction, detail } = target.dataset;
    // The document-wide handler would open the title a second time.
    if (detail) event.stopPropagation();
    if (closing || target.closest('[inert]')) return;
    if (detail) { close(true); onOpen(detail); return; }
    const pick = current?.discover.find(entry => entry.key === (watchSearch || watchRequest));
    if (pick) { close(true); (watchSearch ? onSearch : onRequest)(pick); return; }
    if (!watchAction || !actions.contains(target) || loading !== (watchAction === 'cancel')) return;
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
    opener = step ? homeEntry() : document.activeElement;
    // No visible header: the drums are the page. The heading stays for screen readers and takes focus on arrival.
    const title = el('h1', { class: 'sr-only', id: 'watch-title', tabindex: -1 }, 'What to watch');
    sub = el('p', { class: 'wtw-status-line', role: 'status' });
    wait = el('p', { class: 'wtw-status-line wtw-wait', role: 'status' });
    actions = el('div', { class: 'watch-actions' });
    body = el('div', { class: 'watch-body', 'aria-live': 'polite' });
    line = '';
    const back = el('button', { class: 'web-back', type: 'button', 'aria-label': 'Close What to watch', title: 'Back (Esc)', onclick: () => close() }, '←');
    layer = el('div', { class: 'web-layer set-layer watch-layer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'watch-title' }, back,
      el('div', { class: 'watch-page' }, title, el('div', { class: 'wtw-status' }, sub, wait), body, actions));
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
    // The page fades away over whatever comes next; it is no longer a layer, a dialog or anything to read while it goes.
    const old = layer;
    old.className = 'watch-leaving'; old.inert = true; old.setAttribute('aria-hidden', 'true');
    for (const name of ['role', 'aria-modal', 'aria-labelledby']) old.removeAttribute(name);
    for (const named of old.querySelectorAll('[id]')) named.removeAttribute('id');
    // The fade starts on the next frame, so the work of closing does not eat its first steps.
    requestAnimationFrame(() => old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: CURVE, fill: 'forwards' }).finished.then(() => old.remove(), () => old.remove()));
    layer = null; body = actions = sub = wait = machine = null; visit = 0;
    if (!document.querySelector('.web-layer')) document.body.classList.remove('web-layer-open');
    layers();
    if (!internal) { if (nav()?.stateMatches(state => state.watch)) nav().replace(); else nav()?.push(); }
    // The carousel re-renders its meta panel, so the button that opened the page may have been replaced.
    const back = opener?.isConnected ? opener : homeEntry();
    back?.focus({ preventScroll: true });
    opener = null;
  }

  // Reduce motion turned on mid-spin: stop the drums where they are and show what is there.
  function motion() {
    if (!body || !reduced()) return;
    stopReels();
    if (current && !loading) show(current, { replaceSlide: body.classList.contains('is-landing') });
    else body.querySelectorAll('.watch-reel').forEach(reel => reel.classList.remove('spinning'));
  }

  return { open, close, motion, isOpen: () => !!layer?.isConnected, visit: () => layer ? visit : false };
}
