import { upNext } from '../core/client/up-next.js';
import { episodeState, itemKicker, markLabel } from '../core/client/title-text.js';
import { runtimeText, timeLeftText } from '../core/client/media-text.js';
import { playedLength, seasonKey, seasonLabel } from '../core/client/watch-progress.js';

const empty = '<div class="empty-results"><strong>No more episodes</strong><p>You’re on the last episode.</p></div>';

export function createQueueView({ getLibrary, getCurrent, completed, displayName, episodeName, episodeInfo, hideEpisodeSpoilers, artFor, code, fmt, icon, esc }) {
  const done = item => completed(item.id);

  function row(item) {
    const { id } = item, watched = done(item), progress = getLibrary().progress[id];
    const length = playedLength(item, progress), pct = !watched && length ? Math.min(100, (progress?.position || 0) / length * 100) : 0;
    const episode = episodeInfo(item);
    const still = episode?.still;
    const duration = hideEpisodeSpoilers(item) ? episodeState(progress, fmt, watched) :
      (!watched && timeLeftText(length, progress?.position, fmt)) || runtimeText(episode?.runtime);
    const kicker = itemKicker(item, { code: code(item), watched });
    const label = markLabel(watched);
    return `<div class="queue-row ${watched ? 'done' : ''}">
      <button class="qplay" data-play="${esc(id)}" aria-label="Play ${esc(item.title)}">
        <span class="queue-thumb ${artFor(item)}">${still ? `<img src="${esc(still)}" alt="" draggable="false">` : ''}
          <span class="queue-code">${item.prelude ? 'Pre' : `E${item.episode}`}</span>
          ${pct && !hideEpisodeSpoilers(item) ? `<span class="progress-track"><span class="progress-fill" data-progress="${pct}"></span></span>` : ''}
        </span>
        <span class="queue-info"><small class="kicker">${esc(kicker)}</small>
          <strong>${esc(episodeName(item))}</strong><small>${esc([duration, item.format].filter(Boolean).join(' · '))}</small>
        </span>
      </button>
      <span class="queue-actions"><button class="icon-button" data-complete="${esc(id)}" aria-label="${label} ${esc(item.title)}" title="${label}">${icon('check')}</button></span>
    </div>`;
  }

  function markup() {
    const current = getCurrent();
    if (!current || current.kind !== 'show') return '';
    const list = upNext(getLibrary().items, current.id, { preferences: getLibrary().preferences, progress: getLibrary().progress });
    const subtitle = list.length ? `${list.length} ${list.length === 1 ? 'episode' : 'episodes'}` : 'No more episodes';
    const header = `<div class="queue-header"><div><h2 tabindex="-1">Up next</h2><p>${subtitle}</p></div></div>`;
    const autoplay = getLibrary().preferences.autoplay;
    const toggle = `<div class="autoplay"><div><strong>Autoplay next</strong><small>Plays the next episode when one ends</small></div>
      <button class="switch ${autoplay ? 'on' : ''}" data-action="autoplay" aria-label="Autoplay next" aria-pressed="${autoplay}"></button></div>`;
    const rows = list.map((item, index) => {
      const previous = list[index - 1];
      const heading = index === 0 || seasonKey(previous) !== seasonKey(item);
      return (heading ? `<h3 class="season-heading">${esc(displayName(item))} · ${esc(seasonLabel(seasonKey(item)))}</h3>` : '') + row(item);
    }).join('');
    return `${header}<div class="queue-items">${rows || empty}</div>${toggle}`;
  }

  return { markup };
}
