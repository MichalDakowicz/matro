// Mnemo in the title page: your rating and the link out to Mnemo. The rating is Mnemo's own system, on its scales:
// an overall score (0-5, 0.1 steps), and Story / Acting / Ending / Enjoyment (0.5 steps, ten taps). A film rates the
// title; a show rates the title overall and, per season, the season overall plus the four categories. Zero is unrated.
// The server decides what exists: with no `api.mnemo` (desktop local mode, offline) none of this renders.
const SAVE_DELAY = 450;
const FIELDS = ['overall', 'story', 'acting', 'ending', 'enjoyment'];
const CATEGORIES = [['story', 'Story'], ['acting', 'Acting'], ['ending', 'Ending'], ['enjoyment', 'Enjoyment']];
const shown = value => value.toFixed(1);
const average = values => {
  const used = values.filter(value => value > 0);
  // Mnemo's Auto-calc rounds with toFixed, so 3.0 and 3.1 average to 3.0 there; the same here.
  return used.length ? parseFloat((used.reduce((sum, value) => sum + value, 0) / used.length).toFixed(1)) : null;
};
const chevron = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

export function createMnemoUi({ api, getLibrary, esc, toast }) {
  const status = () => getLibrary().mnemo;
  const ratings = () => (getLibrary().ratings ||= {});
  const available = () => !!api?.mnemo;
  const linked = () => available() && !!status()?.linked;
  // `edits` only ever grows: a read that started before an edit is stale even after that edit's save has settled. `dirty` holds
  // the fields changed since the last request, because only those are sent; the server patches the rest of the scorecard.
  const timers = new Map(), answers = new Map(), chains = new Map(), versions = new Map(), confirmed = new Map(), edits = new Map(), dirty = new Map(), expanded = new Set(), seasonOf = new Map();
  let lastLink = null, lastRefresh = { key: '', at: 0 };

  // Same keys as the server: movie:603, tv:1399, season tv:1399:s1. A title without a TMDB match has none.
  function keyFor(meta, kind, season) {
    const id = Number(meta?.tmdbId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const type = meta.type || (kind === 'show' ? 'tv' : 'movie');
    if (season !== undefined && type !== 'tv') return null;
    return `${type}:${id}${season === undefined ? '' : `:s${season}`}`;
  }
  // Missing, null and 0 all mean unrated, as in Mnemo. An older saved `{ value }` is its overall.
  const get = (key, field) => {
    const rating = ratings()[key], value = Number(field === 'overall' ? rating?.overall ?? rating?.value : rating?.[field]);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  const snapshot = key => Object.fromEntries(FIELDS.map(field => [field, get(key, field)]));
  const text = value => value > 0 ? `${shown(value)} / 5` : 'Not rated';

  // ---- markup -------------------------------------------------------------------------------------------------------
  const precise = (key, label, extra = '') => `<div class="rate-row" data-rate-key="${esc(key)}" data-rate-field="overall">
    <div class="rate-head"><span class="rate-label">${esc(label)}</span><span class="rate-tools">${extra}<button type="button" class="text-button rate-clear" data-rate-clear aria-label="Clear ${esc(label.toLowerCase())}">Clear</button><output class="rate-out mono"></output></span></div>
    <input class="rating-range" type="range" min="0" max="5" step="0.1" aria-label="${esc(label)}, out of 5"></div>`;
  const ticks = (key, field, label) => `<div class="rate-row" data-rate-key="${esc(key)}" data-rate-field="${field}">
    <div class="rate-head"><span class="rate-label">${label}</span><output class="rate-out mono"></output></div>
    <div class="rate-ticks" role="group" aria-label="${label}">${Array.from({ length: 10 }, (_, i) => `<button type="button" class="rate-tick" data-rate-tick="${(i + 1) / 2}" aria-label="${label} ${shown((i + 1) / 2)} of 5" aria-pressed="false"><span></span></button>`).join('')}</div></div>`;
  const categories = key => `<div class="rate-cats">${CATEGORIES.map(([field, label]) => ticks(key, field, label)).join('')}</div>`;
  const auto = (kind, label) => `<button type="button" class="text-button rate-auto" data-rate-auto="${kind}">${label}</button>`;

  function seasonBlock(titleKey, season) {
    const key = `${titleKey}:s${season}`;
    return `<div class="rate-season" data-season-block>${precise(key, `Season ${season} overall`, auto('season', 'Average of categories'))}${categories(key)}</div>`;
  }
  function drawer(titleKey, tv, seasons) {
    if (!tv) return `${precise(titleKey, 'Overall', auto('categories', 'Average of categories'))}${categories(titleKey)}`;
    const season = seasonOf.get(titleKey) ?? seasons[0];
    return `${precise(titleKey, 'Overall', auto('seasons', 'Average of seasons'))}
      <div class="rate-seasons"><div class="chip-row" role="group" aria-label="Rate by season">${seasons.map(n => `<button type="button" class="chip" data-rate-season="${n}" aria-pressed="${n === season}">Season ${n} <small data-season-value="${n}"></small></button>`).join('')}</div></div>
      ${seasonBlock(titleKey, season)}`;
  }

  // The title page block: one line (TMDB's score, then your overall; tap yours to open) and the drawer with every scale.
  // The drawer animates its height (a 0fr to 1fr grid row), so it opens in place without pushing a fixed amount of space.
  function panel(meta, kind, label, seasons = [], lead = '') {
    const key = keyFor(meta, kind);
    if (!available() || !key) return '';
    const tv = key.startsWith('tv:'), list = tv ? (seasons.length ? seasons : [1]) : [], open = expanded.has(key);
    return `<section class="ratings my-ratings" data-rating-panel="${esc(key)}" data-seasons="${list.join(',')}">
      <div class="ratings-line">${lead}<button type="button" class="rating-toggle" data-rating-toggle aria-expanded="${open}" aria-controls="rating-drawer" aria-label="Your rating for ${esc(label)}">
        <span class="rating-name">Mnemo</span><strong class="rating-summary mono" data-rating-summary></strong><span class="rating-chevron">${chevron}</span></button></div>
      <div class="rating-drawer" id="rating-drawer" data-open="${open}"${open ? '' : ' inert'}><div class="rating-drawer-in">${drawer(key, tv, list)}</div></div></section>`;
  }

  // ---- painting: values only, so a slider being dragged keeps its focus ----------------------------------------------
  function paintRow(row) {
    const key = row.dataset.rateKey, field = row.dataset.rateField, value = get(key, field);
    row.toggleAttribute('data-unset', value === 0);
    row.querySelector('.rate-out').textContent = text(value);
    const range = row.querySelector('.rating-range');
    if (range) {
      range.value = value;
      range.style.setProperty('--fill', `${value / 5 * 100}%`);
      row.querySelector('[data-rate-clear]').hidden = value === 0;
    }
    row.querySelectorAll('[data-rate-tick]').forEach(tick => tick.setAttribute('aria-pressed', String(value >= Number(tick.dataset.rateTick))));
  }
  function paint(scope = document) {
    scope.querySelectorAll('[data-rate-key]').forEach(paintRow);
    scope.querySelectorAll('[data-rating-panel]').forEach(box => {
      const key = box.dataset.ratingPanel, overall = get(key, 'overall');
      box.querySelector('[data-rating-summary]').textContent = overall > 0 ? `${shown(overall)} / 5` : 'Not rated';
      box.querySelectorAll('[data-season-value]').forEach(small => { const v = get(`${key}:s${small.dataset.seasonValue}`, 'overall'); small.textContent = v > 0 ? shown(v) : '—'; });
    });
    syncLink();
  }

  // The one Mnemo button, beside IMDb / TMDB at the top of the page.
  function syncLink(meta, kind) {
    if (meta !== undefined) lastLink = { meta, kind };
    const key = lastLink && keyFor(lastLink.meta, lastLink.kind), on = linked() && !!key;
    const button = document.querySelector('#mnemo-link');
    if (button) button.hidden = !on;
  }

  // ---- saving: the whole ratings object of one title or season, one request at a time per key ------------------------
  function change(key, patch, wait = 0) {
    if (!confirmed.has(key)) confirmed.set(key, snapshot(key));
    ratings()[key] = { ...snapshot(key), ...patch, updated: Date.now() };
    versions.set(key, (versions.get(key) ?? 0) + 1);
    edits.set(key, (edits.get(key) ?? 0) + 1);
    dirty.set(key, { ...dirty.get(key), ...patch });
    clearTimeout(timers.get(key));
    if (wait) timers.set(key, setTimeout(() => void save(key), wait)); else void save(key);
  }
  async function save(key) {
    clearTimeout(timers.get(key)); timers.delete(key);
    const version = versions.get(key);
    // A show's title carries only its overall; the categories belong to a season (Mnemo rejects them on the title).
    const showTitle = key.startsWith('tv:') && !key.includes(':s');
    // The body is read when this request's turn comes, so fields handed back by a failed earlier request go with it.
    let sent = {};
    const run = (chains.get(key) || Promise.resolve()).catch(() => {}).then(() => {
      sent = dirty.get(key) ?? {}; dirty.delete(key);
      const body = Object.fromEntries((showTitle ? ['overall'] : FIELDS).filter(field => field in sent).map(field => [field, sent[field] || null]));
      return Object.keys(body).length ? api.mnemo.rate(key, body) : null;
    });
    chains.set(key, run);
    try {
      const result = await run;
      // null: an earlier request already carried this edit.
      if (result) answers.set(key, result.rating);
      if (!result) { if (versions.get(key) === version) { if (answers.has(key)) ratings()[key] = answers.get(key); confirmed.delete(key); } }
      else if (versions.get(key) === version) { ratings()[key] = result.rating; confirmed.delete(key); }
      else { const { rating } = result; confirmed.set(key, Object.fromEntries(FIELDS.map(field => [field, Number(field === 'overall' ? rating?.overall ?? rating?.value : rating?.[field]) || 0]))); }
    } catch (error) {
      // Later edits will send their own fields; the ones that failed go with them.
      if (versions.get(key) !== version) dirty.set(key, { ...sent, ...dirty.get(key) });
      if (versions.get(key) === version) {
        const before = confirmed.get(key); confirmed.delete(key);
        if (before && FIELDS.some(field => before[field] > 0)) ratings()[key] = { ...before, updated: ratings()[key]?.updated ?? 0 }; else delete ratings()[key];
        toast(error.message || 'Could not save your rating.');
      }
    }
    if (versions.get(key) === version) { versions.delete(key); chains.delete(key); answers.delete(key); }
    paint();
  }
  const pending = key => timers.has(key) || versions.has(key);
  const rounded = input => Math.round(Number(input.value) * 10) / 10;
  const rowOf = element => element.closest('[data-rate-key]');

  document.addEventListener('input', event => {
    const range = event.target.closest?.('.rating-range'); if (!range) return;
    const row = rowOf(range), key = row.dataset.rateKey, field = row.dataset.rateField, value = rounded(range);
    change(key, { [field]: value }, SAVE_DELAY); paint(row.closest('[data-rating-panel]'));
  });
  document.addEventListener('change', event => {
    const range = event.target.closest?.('.rating-range'); if (!range) return;
    const row = rowOf(range), key = row.dataset.rateKey, field = row.dataset.rateField;
    change(key, { [field]: rounded(range) }); paint(row.closest('[data-rating-panel]'));
  });
  function setOpen(box, open) {
    const drawer = box.querySelector('.rating-drawer');
    box.querySelector('[data-rating-toggle]').setAttribute('aria-expanded', String(open));
    drawer.dataset.open = String(open); drawer.toggleAttribute('inert', !open);
    if (open) expanded.add(box.dataset.ratingPanel); else expanded.delete(box.dataset.ratingPanel);
  }
  // Escape folds the controls back into the line, and keeps the page open behind it.
  document.addEventListener('keydown', event => {
    const box = event.key === 'Escape' && !event.defaultPrevented && document.querySelector('[data-rating-panel] [data-rating-toggle][aria-expanded=true]')?.closest('[data-rating-panel]');
    if (!box || !box.contains(document.activeElement)) return;
    event.stopPropagation(); setOpen(box, false); box.querySelector('[data-rating-toggle]').focus();
  }, true);
  document.addEventListener('click', event => {
    const target = event.target.closest?.('button'); if (!target) return;
    const box = target.closest('[data-rating-panel]'); if (!box) return;
    const titleKey = box.dataset.ratingPanel, row = rowOf(target);
    if (target.matches('[data-rating-toggle]')) {
      setOpen(box, target.getAttribute('aria-expanded') !== 'true');
    } else if (target.matches('[data-rate-tick]')) {
      const key = row.dataset.rateKey, field = row.dataset.rateField, value = Number(target.dataset.rateTick);
      change(key, { [field]: get(key, field) === value ? 0 : value }); paint(box);
    } else if (target.matches('[data-rate-clear]')) {
      change(row.dataset.rateKey, { [row.dataset.rateField]: 0 }); paint(box);
      // The Clear button hides itself with the score; the slider it belonged to keeps the keyboard's place.
      row.querySelector('.rating-range')?.focus();
    } else if (target.matches('[data-rate-auto]')) {
      const kind = target.dataset.rateAuto, key = row.dataset.rateKey;
      // Mnemo averages every season that has a score, not only the ones listed here.
      const rated = Object.keys(ratings()).filter(other => other.startsWith(`${titleKey}:s`)).map(other => get(other, 'overall'));
      const value = kind === 'seasons' ? average(rated) : average(CATEGORIES.map(([field]) => get(key, field)));
      if (value === null) return toast(kind === 'seasons' ? 'Rate a season first.' : 'Rate a category first.');
      change(key, { overall: value }); paint(box);
    } else if (target.matches('[data-rate-season]')) {
      const season = Number(target.dataset.rateSeason);
      seasonOf.set(titleKey, season);
      box.querySelectorAll('[data-rate-season]').forEach(chip => chip.setAttribute('aria-pressed', String(chip === target)));
      box.querySelector('[data-season-block]').outerHTML = seasonBlock(titleKey, season);
      paint(box); void refreshKey(`${titleKey}:s${season}`);
    }
  });
  // Linking or unlinking in the profile changes what the open page should show.
  document.addEventListener('matro:mnemo', event => { getLibrary().mnemo = event.detail; syncLink(); });

  // Ask Mnemo for the newest state of one key; an unreachable Mnemo leaves what Matro has.
  async function refreshKey(key) {
    if (!linked() || pending(key)) return;
    const generation = edits.get(key) ?? 0;
    try {
      const { key: _key, rating, ...info } = await api.mnemo.title(key);
      getLibrary().mnemo = { ...status(), ...info };
      // An edit since the request started, even a saved one, makes this answer older than what the page shows.
      if (pending(key) || (edits.get(key) ?? 0) !== generation) return;
      if (rating) ratings()[key] = rating; else delete ratings()[key];
      paint();
    } catch { /* Offline or Mnemo down: the saved rating stays. */ }
  }
  async function refresh(meta, kind, seasons = []) {
    const key = keyFor(meta, kind);
    if (!key || !linked()) return;
    // A page that redraws (artwork arriving) must not ask Mnemo again each time.
    if (lastRefresh.key === key && Date.now() - lastRefresh.at < 30000) return;
    lastRefresh = { key, at: Date.now() };
    await refreshKey(key);
    if (key.startsWith('tv:') && seasons.length) await refreshKey(`${key}:s${seasonOf.get(key) ?? seasons[0]}`);
  }

  return {
    keyFor, panel, paint, syncLink, refresh,
    // The person's own overall for a title (0 when unrated, or with no TMDB match).
    ratingFor: (meta, kind) => { const key = keyFor(meta, kind); return key ? get(key, 'overall') : 0; },
    // Both open the same Mnemo page; only the title the page names is passed on.
    open(meta, kind) {
      const key = keyFor(meta, kind); if (!key || !linked()) return;
      const [type, id] = key.split(':');
      void api.openTitlePage({ site: 'mnemo', type, tmdbId: Number(id) });
    }
  };
}
