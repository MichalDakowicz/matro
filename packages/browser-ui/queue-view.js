import { autoplayHint, CLEAR_QUEUE_BODY, CLEAR_QUEUE_TITLE, clearQueue, clearWatched, newIds, withoutIds, createQueueUndo, QUEUE_RECONNECT, queueCounts, queueItems, queueKicker, queueMeta, queueToast, splitQueue } from '../core/client/queue.js';
import { episodeState, markLabel } from '../core/client/title-text.js';
import { runtimeText, timeLeftText } from '../core/client/media-text.js';
import { compareEpisodes, playedLength, seasonKey, seasonLabel } from '../core/client/watch-progress.js';

const empty = '<div class="empty-results"><strong>Nothing up next</strong><p>Add episodes or movies from their title page.</p></div>';

function confirmClear() {
  const dialog = document.createElement('dialog');
  dialog.className = 'match-dialog';
  dialog.setAttribute('aria-labelledby', 'clear-queue-title');
  dialog.innerHTML = `<form method="dialog"><h2 id="clear-queue-title">${CLEAR_QUEUE_TITLE}</h2>
    <p>${CLEAR_QUEUE_BODY}</p>
    <div class="match-footer"><button class="pill" value="cancel" autofocus>Cancel</button><button class="pill primary" value="clear">Clear all</button></div>
  </form>`;
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { resolve(dialog.returnValue === 'clear'); dialog.remove(); }, { once: true });
    dialog.showModal();
  });
}

export function createQueueView({ getLibrary, getCurrent, completed, saveQueue, refresh, toast, viewQueue, sameTitle, displayName, episodeName, episodeInfo, hideEpisodeSpoilers, meta, artFor, code, fmt, icon, esc }) {
  const items = () => queueItems(getLibrary().queue, getLibrary().items);
  const done = item => completed(item.id);
  const name = item => item.kind === 'show' ? episodeName(item) : displayName(item);
  const unwatchedCount = () => queueCounts(items(), done).toGo;

  function row(item, panel, hero = false) {
    const { id } = item, now = id === getCurrent()?.id, watched = done(item), progress = getLibrary().progress[id];
    const length = playedLength(item, progress), pct = !watched && length ? Math.min(100, (progress?.position || 0) / length * 100) : 0;
    const episode = episodeInfo(item), title = meta(item), show = item.kind === 'show';
    const still = show ? episode?.still : title?.backdrop;
    const duration = hideEpisodeSpoilers(item) ? episodeState(progress, fmt) :
      (!watched && timeLeftText(length, progress?.position, fmt)) || runtimeText(show ? episode?.runtime : title?.runtime);
    const kicker = queueKicker(item, { name: panel ? undefined : displayName(item), code: code(item), year: title?.year || item.year, watched });
    const label = markLabel(watched);
    return `<div class="queue-row ${now ? 'current' : ''} ${watched ? 'done' : ''} ${hero ? 'queue-hero' : ''}">
      <button class="qplay" data-play="${esc(id)}" aria-label="Play ${esc(item.title)}">
        <span class="queue-thumb ${artFor(item)}">${still ? `<img src="${esc(still)}" alt="" draggable="false">` : ''}
          <span class="queue-code ${show ? '' : 'queue-format'}">${show ? (item.prelude ? 'Pre' : `E${item.episode}`) : esc(item.format)}</span>
          ${pct && !hideEpisodeSpoilers(item) ? `<span class="progress-track"><span class="progress-fill" data-progress="${pct}"></span></span>` : ''}
        </span>
        <span class="queue-info"><small class="kicker">${now ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>Now playing · ' : ''}${esc(kicker)}</small>
          <strong>${esc(name(item))}</strong><small>${esc([duration, item.format].filter(Boolean).join(' · '))}</small>
        </span>${hero ? icon('play') : ''}
      </button>
      ${now ? '' : `<span class="queue-actions"><button class="icon-button" data-complete="${esc(id)}" aria-label="${label} ${esc(item.title)}" title="${label}">${icon('check')}</button>
        <button class="icon-button" data-remove-queue="${esc(id)}" aria-label="Remove ${esc(item.title)} from queue" title="Remove from queue">${icon('close')}</button></span>`}
    </div>`;
  }

  function markup(panel = false) {
    const list = items(), current = getCurrent(), { hero, rest } = splitQueue(list, done);
    const header = `<div class="queue-header"><div><h2 tabindex="-1">Queue</h2><p>${queueMeta(queueCounts(list, done, current?.id))}</p></div><div class="queue-header-actions">
      ${panel ? '' : '<button class="text-button" data-action="history">Watch history</button>'}
      ${list.some(done) ? '<button class="text-button" data-action="clear-watched">Clear watched</button>' : ''}
      ${list.some(item => item.id !== current?.id) ? '<button class="text-button" data-action="clear-queue">Clear all</button>' : ''}
    </div></div>`;
    const autoplay = getLibrary().preferences.autoplay;
    const toggle = `<div class="autoplay"><div><strong>Autoplay next</strong><small>${autoplayHint(current || hero)}</small></div>
      <button class="switch ${autoplay ? 'on' : ''}" data-action="autoplay" aria-label="Autoplay next" aria-pressed="${autoplay}"></button></div>`;
    if (panel) {
      const rows = list.map((item, index) => {
        const previous = list[index - 1];
        const heading = item.kind === 'show' && (previous?.kind !== 'show' || !sameTitle(previous, item) || seasonKey(previous) !== seasonKey(item));
        return (heading ? `<h3 class="season-heading">${esc(displayName(item))} · ${esc(seasonLabel(seasonKey(item)))}</h3>` : '') + row(item, true);
      }).join('');
      return `${header}<div class="queue-items">${rows || empty}</div>${toggle}`;
    }
    const rows = list.length
      ? `${hero ? row(hero, false, true) : ''}${rest.length ? `<h3>Up next</h3>${rest.map(item => row(item, false)).join('')}` : ''}`
      : `${empty}<button class="pill" data-tab="home">Browse library</button>`;
    return `<section class="queue-page">${header}<div class="queue-list">${rows}</div>${toggle}</section>`;
  }

  const queueRegion = () => document.querySelector('.queue-page, #queue:not([hidden])');

  function focusQueue(index) {
    if (index === null) return;
    const region = queueRegion();
    if (!region) return;
    const rows = region.querySelectorAll('.qplay');
    (rows[Math.min(index, rows.length - 1)] || region.querySelector('.queue-header h2'))?.focus();
  }

  const track = createQueueUndo();

  // Saves the queue already shown; a failed write takes back only its own change, says why and resolves to false.
  async function commit(previous, shown = () => {}) {
    const write = track(previous, getLibrary().queue);
    try { await new Promise(resolve => resolve(saveQueue(previous))); write.kept(); return true; }
    catch (error) {
      const revert = write.failed(), library = getLibrary();
      library.queue = revert(library.queue);
      refresh();
      shown();
      // fetch rejects with these when the server gave no answer.
      toast(error instanceof TypeError || error?.name === 'TimeoutError' ? QUEUE_RECONNECT : error?.message || String(error));
      return false;
    }
  }

  async function update(next, focusIndex = null) {
    const library = getLibrary(), previous = library.queue;
    library.queue = next;
    refresh();
    focusQueue(focusIndex);
    return commit(previous, () => focusQueue(focusIndex));
  }

  async function enqueue(id, all = false) {
    const library = getLibrary(), item = library.items.find(entry => entry.id === id);
    if (!item) return;
    const candidates = all ? library.items.filter(entry => entry.kind === 'show' && sameTitle(entry, item)).sort(compareEpisodes) : [item];
    const added = newIds(library.queue, candidates);
    if (added.length && !await update([...library.queue, ...added])) return;
    toast(queueToast(added.length, name(candidates.find(entry => entry.id === added[0]) || item)), { label: 'View queue', run: viewQueue });
  }

  async function clear(watchedOnly) {
    if (!watchedOnly && !await confirmClear()) return;
    const list = items(), current = getCurrent();
    const kept = watchedOnly ? clearWatched(list, done, current) : clearQueue(list, current);
    const removed = list.filter(item => !kept.includes(item)).map(item => item.id);
    await update(withoutIds(getLibrary().queue, removed), 0);
  }

  function remove(id) {
    const region = queueRegion();
    const rows = [...(region?.querySelectorAll('.qplay') || [])];
    const index = rows.findIndex(row => row.dataset.play === id);
    const focusIndex = index < 0 ? null : index;
    return update(withoutIds(getLibrary().queue, [id]), focusIndex);
  }

  return { markup, unwatchedCount, enqueue, clear, remove, commit };
}
