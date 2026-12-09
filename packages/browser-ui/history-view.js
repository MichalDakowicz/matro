import { dayLabel, playedLength, watchHistory } from '../core/client/watch-progress.js';
import { itemKicker, stoppedAt } from '../core/client/title-text.js';
import { coverSeed } from '../core/client/cover-seed.js';

const PERIODS = [[7, 'Last 7 days'], [30, 'Last 30 days'], [0, 'All time']];
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

// Watch history is a page, as on the phone: the heading, how many were played, a period, then every day newest first with the
// art, what it was and where it stopped. It reads the progress already in memory, so there is nothing to load and nothing to fail.
// `nav` gives the browser history, so Back closes the page and Forward brings it back.
export function createHistoryView({ el, getLibrary, displayName, episodeName, code, fmt, artKey, image, hidden, year, openTitle, nav }) {
  // Leaving and coming back keeps the period.
  let days = 7, layer = null, opener = null, onKey = null, list = null, status = null, empty = null, periods = null;

  function row({ item, entry, at }) {
    const show = item.kind === 'show', name = displayName(item), title = show ? episodeName(item) : name;
    const time = new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    // A spoiler-safe episode that was not finished gives no length, as on the phone.
    const state = stoppedAt({ ...entry, duration: hidden(item) ? 0 : playedLength(item, entry) }, fmt);
    const kicker = itemKicker(item, { name, code: show ? code(item) : '', year: year(item) });
    const src = image(item), { hue, variant } = coverSeed(artKey(item));
    return el('li', {}, el('button', { type: 'button', class: 'hist-row', 'data-history-item': item.id, 'aria-label': `Open ${show ? `${name}, ${code(item)}, ${title}` : name}. ${time}. ${state}`, onclick: () => { close(true); openTitle(item.id); } },
      el('span', { class: `hist-art art v${variant}`, style: `--h:${hue}`, 'aria-hidden': 'true' }, src ? el('img', { src, alt: '', loading: 'lazy' }) : null),
      el('span', { class: 'hist-text' },
        el('span', { class: 'hist-kicker' }, kicker),
        el('span', { class: 'hist-title' }, title),
        el('span', { class: 'hist-state' }, el('time', { datetime: new Date(at).toISOString() }, time), ` · ${state}`))));
  }

  function paint() {
    const library = getLibrary();
    const rows = watchHistory(library.items, library.progress, { since: days ? Date.now() - days * 864e5 : 0 });
    status.textContent = rows.length ? `${plural(rows.length, 'item')} played` : '';
    status.hidden = !rows.length;
    empty.textContent = rows.length ? '' : days ? 'Nothing played in this period.' : 'Your watch history is empty.';
    const groups = [];
    for (const entry of rows) {
      const label = dayLabel(entry.at);
      if (groups.at(-1)?.label !== label) groups.push({ label, rows: [] });
      groups.at(-1).rows.push(entry);
    }
    list.replaceChildren(...groups.map(({ label, rows }, index) => el('section', { class: 'hist-day', 'aria-labelledby': `hist-day-${index}` },
      el('h2', { class: 'hist-day-label', id: `hist-day-${index}` }, label),
      el('ul', { class: 'hist-rows' }, rows.map(row)))));
    periods.querySelectorAll('.chip').forEach(chip => chip.setAttribute('aria-pressed', String(Number(chip.dataset.historyDays) === days)));
  }

  function setDays(value) {
    days = value;
    if (layer) paint();
    layer?.querySelector(`[data-history-days="${value}"]`)?.focus();
  }

  function open() {
    if (layer?.isConnected) return;
    opener = document.activeElement;
    const title = el('h1', { class: 'page-title', tabindex: -1 }, 'Watch history');
    status = el('p', { class: 'page-sub', role: 'status' });
    empty = el('p', { class: 'hist-empty', role: 'status' });
    periods = el('div', { class: 'hist-periods chip-row', role: 'group', 'aria-label': 'Period' },
      PERIODS.map(([value, text]) => el('button', { type: 'button', class: 'chip', 'data-history-days': value, onclick: () => setDays(value) }, text)));
    list = el('div', { class: 'hist-list' });
    const back = el('button', { class: 'web-back', type: 'button', 'aria-label': 'Close watch history', title: 'Back (Esc)', onclick: () => close() }, '←');
    layer = el('div', { class: 'web-layer set-layer hist-layer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Watch history' }, back,
      el('main', { class: 'page hist-page' }, el('header', { class: 'page-head' }, el('div', {}, title, status)), periods, empty, list));
    paint();
    // Esc steps back out of the page; it listens first so a Settings page underneath stays open.
    onKey = event => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { event.preventDefault(); event.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    document.body.append(layer); document.body.classList.add('web-layer-open');
    nav()?.push();
    title.focus({ preventScroll: true });
  }

  // `internal`: the caller (a browser Back step, or leaving for a title) records the next browser history entry itself.
  function close(internal = false) {
    if (!layer) return;
    if (!internal && nav()?.backIf(state => state.history)) return;
    document.removeEventListener('keydown', onKey, true);
    layer.remove(); layer = null;
    if (!document.querySelector('.web-layer')) document.body.classList.remove('web-layer-open');
    if (!internal) { if (nav()?.stateMatches(state => state.history)) nav().replace(); else nav()?.push(); }
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  document.addEventListener('matro:history', open);
  return { open, close, setDays, isOpen: () => !!layer?.isConnected };
}
