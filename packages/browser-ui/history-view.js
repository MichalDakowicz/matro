import { dayLabel, playedLength, watchHistory } from '../core/client/watch-progress.js';
import { itemKicker, stoppedAt } from '../core/client/title-text.js';
import { coverSeed } from '../core/client/cover-seed.js';

const PERIODS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [0, 'All time']];
// A long history shows this many rows at a time; "Show more" adds the next lot.
const PAGE = 100;
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

// Watch history is a page, as on the phone: the heading, how many were played, a period, then every day newest first with the
// art, what it was and where it stopped. It reads the progress already in memory, so there is nothing to load and nothing to fail.
// `nav` gives the browser history, so Back closes the page and Forward brings it back.
export function createHistoryView({ el, getLibrary, displayName, episodeName, code, fmt, artKey, image, hidden, year, openTitle, nav, layers }) {
  // Leaving and coming back keeps the period.
  let days = 7, limit = PAGE, layer = null, opener = null, onKey = null, list = null, status = null, empty = null, periods = null, closing = false;

  function row({ item, entry, at }) {
    const show = item.kind === 'show', name = displayName(item), title = show ? episodeName(item) : name;
    const time = clock.format(at);
    // A spoiler-safe episode that was not finished gives no length, as on the phone.
    const state = stoppedAt({ ...entry, duration: hidden(item) ? 0 : playedLength(item, entry) }, fmt);
    const kicker = itemKicker(item, { name, code: show ? code(item) : '', year: year(item) });
    const src = image(item), { hue, variant } = coverSeed(artKey(item));
    return el('li', {}, el('button', { type: 'button', class: 'hist-row', 'data-history-item': item.id, 'aria-label': `Open ${show ? `${name}, ${code(item)}, ${title}` : name}. ${time}. ${state}` },
      el('span', { class: `hist-art art v${variant}`, style: `--h:${hue}`, 'aria-hidden': 'true' }, src ? el('img', { src, alt: '', loading: 'lazy' }) : null),
      el('span', { class: 'hist-text' },
        el('span', { class: 'hist-kicker' }, kicker),
        el('span', { class: 'hist-title' }, title),
        el('span', { class: 'hist-state' }, el('time', { datetime: new Date(at).toISOString() }, time), ` · ${state}`))));
  }

  function paint(focusAt = -1) {
    const library = getLibrary(), now = Date.now();
    const rows = watchHistory(library.items, library.progress, { since: days ? now - days * 864e5 : 0 });
    // Both announcements live in elements that stay mounted, so a screen reader hears them change.
    status.textContent = rows.length ? `${plural(rows.length, 'item')} played` : '';
    empty.textContent = rows.length ? '' : days ? 'Nothing played in this period.' : 'Your watch history is empty.';
    const groups = new Map();
    for (const entry of rows.slice(0, limit)) {
      const key = new Date(entry.at).toDateString();
      if (!groups.has(key)) groups.set(key, { label: dayLabel(entry.at, now), rows: [] });
      groups.get(key).rows.push(entry);
    }
    const more = rows.length > limit ? el('button', { type: 'button', class: 'pill small hist-more', 'data-history-more': '', onclick: () => { const from = limit; limit += PAGE; paint(from); } }, `Show more (${rows.length - limit} left)`) : null;
    list.replaceChildren(...[...groups.values()].map(({ label, rows }, index) => el('section', { class: 'hist-day', 'aria-labelledby': `hist-day-${index}` },
      el('h2', { class: 'hist-day-label', id: `hist-day-${index}` }, label),
      el('ul', { class: 'hist-rows' }, rows.map(row)))), ...(more ? [more] : []));
    periods.querySelectorAll('.chip').forEach(chip => chip.setAttribute('aria-pressed', String(Number(chip.dataset.historyDays) === days)));
    if (focusAt >= 0) list.querySelectorAll('[data-history-item]')[focusAt]?.focus();
  }

  function setDays(value) {
    days = value; limit = PAGE;
    if (layer) paint();
    layer?.querySelector(`[data-history-days="${value}"]`)?.focus();
  }

  function open() {
    if (layer?.isConnected) return;
    opener = document.activeElement;
    const title = el('h1', { class: 'page-title', tabindex: -1 }, 'Watch history');
    status = el('p', { class: 'page-sub hist-status', role: 'status' });
    empty = el('p', { class: 'hist-empty', role: 'status' });
    periods = el('div', { class: 'hist-periods chip-row', role: 'group', 'aria-label': 'Period' },
      PERIODS.map(([value, text]) => el('button', { type: 'button', class: 'chip', 'data-history-days': value, onclick: () => setDays(value) }, text)));
    list = el('div', { class: 'hist-list' });
    // One listener for every row, whichever page of them is showing.
    list.addEventListener('click', event => { const id = event.target.closest('[data-history-item]')?.dataset.historyItem; if (id) { close(true); openTitle(id); } });
    const back = el('button', { class: 'web-back', type: 'button', 'aria-label': 'Close watch history', title: 'Back (Esc)', onclick: () => close() }, '←');
    layer = el('div', { class: 'web-layer set-layer hist-layer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Watch history' }, back,
      el('div', { class: 'page hist-page' }, el('header', { class: 'page-head' }, el('div', {}, title, status)), periods, empty, list));
    paint();
    // Esc steps back out of this page only. Like Settings it answers only while it is the top layer, so a Settings page underneath stays open.
    onKey = event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]') && [...document.querySelectorAll('.web-layer')].at(-1) === layer) { event.preventDefault(); event.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    closing = false;
    document.body.append(layer); document.body.classList.add('web-layer-open'); layers();
    nav()?.push();
    title.focus({ preventScroll: true });
  }

  // `internal`: the caller (a browser Back step, or leaving for a title) records the next browser history entry itself.
  function close(internal = false) {
    if (!layer) return;
    // A second Esc or click while the browser's Back step is still settling must not step back again, out of Settings or the app.
    if (!internal && closing) return;
    if (!internal && nav()?.backIf(state => state.history)) { closing = true; return; }
    closing = false;
    document.removeEventListener('keydown', onKey, true);
    layer.remove(); layer = null;
    if (!document.querySelector('.web-layer')) document.body.classList.remove('web-layer-open');
    layers();
    if (!internal) { if (nav()?.stateMatches(state => state.history)) nav().replace(); else nav()?.push(); }
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  document.addEventListener('matro:history', open);
  return { open, close, setDays, isOpen: () => !!layer?.isConnected };
}
