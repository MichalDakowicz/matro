import { dayLabel, playedLength, watchHistory } from '../core/client/watch-progress.js';
import { stoppedAt } from '../core/client/title-text.js';

export function createHistoryView({ $, getLibrary, esc, cover, displayName, episodeName, code, fmt, applyStyles }) {
  let historyDays = 7;
  function openHistory() {
    let box = $('#history-dialog');
    if (!box) { box = document.createElement('dialog'); box.id = 'history-dialog'; box.className = 'match-dialog'; box.setAttribute('aria-labelledby', 'history-title'); document.body.append(box); }
    renderHistory(); box.showModal();
  }
  function renderHistory() {
    const box = $('#history-dialog'); if (!box) return;
    const library = getLibrary();
    const rows = watchHistory(library.items, library.progress, { since: historyDays ? Date.now() - historyDays * 864e5 : 0 });
    let last = '';
    const list = rows.map(({ item, entry, at }) => {
      const label = dayLabel(at), head = label === last ? '' : `<h3 class="season-heading">${esc(label)}</h3>`; last = label;
      const when = new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      const state = stoppedAt({ ...entry, duration: playedLength(item, entry) }, fmt);
      return `${head}<button class="match-row history-row" data-history-item="${esc(item.id)}">${cover(item)}<span class="min"><strong>${esc(displayName(item))}${item.kind === 'show' ? ` · ${code(item)}` : ''}</strong><small>${item.kind === 'show' ? esc(episodeName(item)) : item.kind === 'audio' ? 'Audio' : 'Movie'}</small><small>${esc(`${when} · ${state}`)}</small></span></button>`;
    }).join('');
    box.innerHTML = `<div class="section-heading"><h2 id="history-title">Watch history</h2><button class="icon-button" data-action="close-history" aria-label="Close">×</button></div>
      <div class="chip-row" role="group" aria-label="Period">${[[7, 'Last 7 days'], [30, 'Last 30 days'], [0, 'All time']].map(([days, text]) => `<button class="chip" data-history-days="${days}" aria-pressed="${historyDays === days}">${text}</button>`).join('')}</div>
      <div class="match-results" aria-live="polite"><p class="match-note">${rows.length ? `${rows.length} ${rows.length === 1 ? 'item' : 'items'} played` : historyDays ? 'Nothing played in this period.' : 'Your watch history is empty.'}</p>${list}</div>`;
    applyStyles(box);
  }
  function setDays(days) {
    historyDays = days;
    renderHistory();
    $(`[data-history-days="${days}"]`)?.focus();
  }
  document.addEventListener('matro:history', openHistory);
  return { open: openHistory, setDays };
}
