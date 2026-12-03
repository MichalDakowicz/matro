/** @typedef {import('./server.ts').Item} Item */
/** @typedef {import('./server.ts').Progress} Progress */
/** @typedef {Record<string, Progress>} ProgressMap */

/** @param {string} a @param {string} b */
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

/** @param {Item} a @param {Item} b */
export function compareEpisodes(a, b) {
  return Number(!!b.prelude) - Number(!!a.prelude)
    || Number(!!a.seasonGroup) - Number(!!b.seasonGroup) || byName(a.seasonGroup ?? '', b.seasonGroup ?? '')
    || (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0)
    || a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id);
}

/** Season 0 is Specials; an item with no season counts as season 1. @param {Item} item */
export const seasonOf = item => item.season ?? 1;

/** A season tab: a season number, or the name of a show's non-season folder ("Director's Cut"). @param {Item} item */
export const seasonKey = item => item.seasonGroup || seasonOf(item);

/** @param {number | string} season */
export const seasonLabel = season => typeof season === 'string' ? season : season === 0 ? 'Specials' : `Season ${season}`;

/** Numbered seasons first, then folder groups by name. @param {Item[]} items */
export const seasonKeys = items => [...new Set(items.map(seasonKey))]
  .sort((a, b) => Number(typeof a === 'string') - Number(typeof b === 'string') || (typeof a === 'string' ? byName(a, String(b)) : a - Number(b)));

/** Next episode and autoplay stay inside the numbered seasons or inside one folder group. @param {Item} a @param {Item} b */
export const sameRun = (a, b) => (a.seasonGroup || '') === (b.seasonGroup || '');

/** @param {Item} item */
function hasEditionLabel(item) {
  // The scanner uses the filename stem when it finds no cut or encode label.
  const filename = item.path?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '');
  return Boolean(item.editionLabel && item.editionLabel !== filename);
}

/** @param {Item} a @param {Item} b */
export function compareEditions(a, b) {
  return Number(hasEditionLabel(a)) - Number(hasEditionLabel(b))
    || (a.path ?? '').localeCompare(b.path ?? '', 'en') || a.id.localeCompare(b.id);
}

/** @param {Item[]} items */
export function groupTitles(items) {
  /** @type {Map<string, Item[]>} */
  const groups = new Map();
  for (const item of items) {
    const key = item.kind === 'show' ? item.groupId || item.group : item.editionGroup || item.id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/** @param {number} position @param {number} duration */
export function reachedPlaybackEnd(position, duration) {
  return Number.isFinite(duration) && duration > 0 && Number.isFinite(position)
    && position >= duration - Math.min(10, duration * .05);
}

/** @param {number} position @param {number} duration @param {{type: string, start: number}[]} markers */
export function reachedOutro(position, duration, markers) {
  return Number.isFinite(duration) && duration > 0 && Number.isFinite(position) && markers.some(marker => marker.type === 'outro'
    && marker.start > duration / 2 && marker.start < duration && position >= marker.start);
}

/** @param {number} position @param {number} duration @param {{type: string, start: number}[]} [markers] */
export function reachedCompletion(position, duration, markers = []) {
  return reachedPlaybackEnd(position, duration) || reachedOutro(position, duration, markers);
}

/** @param {number | null | undefined} value */
const seconds = value => value && value > 0 && Number.isFinite(value) ? value : 0;

/**
 * Seconds a played title runs: the probed file length when the library has one (a saved one can be stale), else the saved one.
 * 0 when nothing was played or saved, or neither length is known.
 * @param {Item | undefined} item @param {Progress | undefined} entry
 */
export const playedLength = (item, entry) => entry && (entry.position > 0 || entry.duration > 0) ? seconds(item?.duration) || seconds(entry.duration) : 0;

/**
 * A saved length that a probe has since corrected could not see the film end, so its "not finished" is judged again.
 * An explicit "not finished" saves the probed length (or resets the position), so it stays as it is.
 * @param {ProgressMap} progress @param {Item[]} items
 */
export function reconcileProgress(progress, items) {
  const lengths = new Map(items.map(item => [item.id, seconds(item.duration)]));
  return Object.fromEntries(Object.entries(progress).map(([id, entry]) => {
    const length = lengths.get(id);
    // A position well past the file's end belongs to some other length, so it proves nothing.
    const atEnd = length && entry && reachedPlaybackEnd(entry.position, length) && entry.position <= length + Math.min(10, length * .05);
    return [id, atEnd && entry.duration - length > 60 ? { ...entry, completed: true } : entry];
  }));
}

/**
 * Seconds a saved copy runs: the probed length when the copy was made from the file the library still has, else what
 * the copy itself measures (the length saved with it until that is known).
 * @param {Item} item @param {{ duration: number, bitrate?: number }} info @param {number} [measured]
 */
export function savedDuration(item, info, measured) {
  const length = seconds(item.duration);
  // bitrate is the source's size * 8 / duration, rounded, so it gives that size back within duration / 16 bytes.
  const sameSource = length && item.size && info.bitrate && Math.abs(info.bitrate * info.duration / 8 - item.size) <= info.duration;
  return sameSource ? length : seconds(measured) || info.duration;
}

/** @param {Progress | undefined} entry */
export function isCompleted(entry) {
  if (!entry) return false;
  return entry.completed ?? reachedCompletion(entry.position, entry.duration);
}

/** @param {ProgressMap} progress */
export function normalizeProgress(progress) {
  return Object.fromEntries(Object.entries(progress).map(([id, entry]) => {
    if (!entry || (entry.completed !== undefined && Number.isFinite(entry.updated))) return [id, entry];
    // Undated legacy records must stay older than later playback even after a full state save.
    const updated = Number.isFinite(entry.updated) ? entry.updated : 0;
    return [id, { ...entry, completed: isCompleted(entry), updated }];
  }));
}

/** @param {string[]} previous @param {string[]} next */
export function queueChange(previous, next) {
  // Appending the reordered suffix leaves any items added by other devices alone.
  let prefix = 0;
  for (const id of previous) if (id === next[prefix]) prefix++;
  const kept = new Set(next.slice(0, prefix));
  return { add: next.slice(prefix), remove: previous.filter(id => !kept.has(id)) };
}

/** @param {Progress | undefined} entry */
function hasActivity(entry) {
  return !!entry && (entry.position > 0 || isCompleted(entry));
}

/** @param {Item[]} items @param {ProgressMap} progress */
export function isContinueDismissed(items, progress) {
  return items.some(item => progress[item.id]?.hidden)
    && !items.some(item => !progress[item.id]?.hidden && hasActivity(progress[item.id]));
}

/** @param {Item[]} items @param {ProgressMap} previous @param {ProgressMap} current @param {ProgressMap} [resolved] */
export function dismissedProgress(items, previous, current, resolved = {}) {
  const ids = new Set([...items.map(item => item.id), ...Object.keys(resolved)]);
  /** @type {ProgressMap} */
  const patch = {};
  for (const id of ids) {
    const local = current[id], remote = resolved[id];
    if (remote && (remote.updated || 0) >= (local?.updated || 0)) patch[id] = remote;
    // Keep a newer local checkpoint, unless playback created it after the request started.
    else if (local && local === previous[id]) patch[id] = { ...local, hidden: true };
  }
  return patch;
}

/**
 * Progress changes that mark `items` (one episode, a season, a whole show or a few movies) watched or unwatched.
 * Items already in that state are skipped. A show dismissed from Continue watching stays dismissed.
 * @param {Item[]} items @param {ProgressMap} progress @param {boolean} completed
 * @param {{ now?: number, episodesOf?: (item: Item) => Item[], durationOf?: (item: Item) => number }} [options]
 */
export function markedProgress(items, progress, completed, { now = Date.now(), episodesOf = item => [item], durationOf = () => 0 } = {}) {
  /** @type {ProgressMap} */
  const patch = {};
  for (const item of items) {
    const previous = progress[item.id];
    if (isCompleted(previous) === completed) continue;
    const hidden = item.kind === 'show' && (!!previous?.hidden || isContinueDismissed(episodesOf(item), progress));
    patch[item.id] = { ...previous, position: completed ? previous?.position ?? 0 : 0, duration: previous?.duration || durationOf(item) || 0, completed, hidden,
      updated: Math.max(now, (previous?.updated || 0) + 1) };
  }
  return patch;
}

/**
 * What was actually watched, newest first. Each entry's last update is its date, and an entry needs a played position:
 * episodes that were only marked watched have none, so a bulk mark does not flood the history.
 * @param {Item[]} items @param {ProgressMap} progress @param {{ since?: number, limit?: number }} [options]
 */
export function watchHistory(items, progress, { since = 0, limit = Infinity } = {}) {
  const byId = new Map(items.map(item => [item.id, item]));
  return Object.entries(progress).flatMap(([id, entry]) => {
    const item = byId.get(id);
    return item && Number.isFinite(entry?.updated) && entry.updated > since && entry.position > 0 ? [{ item, entry, at: entry.updated }] : [];
  }).sort((a, b) => b.at - a.at).slice(0, limit);
}

/** "Today", "Yesterday" or "Tuesday, Nov 24" for a history heading (local time). @param {number} at @param {number} [now] */
export function dayLabel(at, now = Date.now()) {
  const day = new Date(at).toDateString();
  if (day === new Date(now).toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === yesterday.toDateString()) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
}

/** @param {Item[]} items @param {ProgressMap} progress */
function continuationForTitle(items, progress) {
  const anchor = items.filter(item => !progress[item.id]?.hidden && hasActivity(progress[item.id])).sort((a, b) => {
    const aTime = progress[a.id].updated || 0, bTime = progress[b.id].updated || 0;
    const order = compareEpisodes(a, b);
    if (aTime || bTime) return bTime - aTime || order;
    const aDone = isCompleted(progress[a.id]), bDone = isCompleted(progress[b.id]);
    return Number(aDone) - Number(bDone) || (aDone ? -order : order);
  })[0];
  if (!anchor) return undefined;
  const updated = progress[anchor.id].updated || 0;
  if (!isCompleted(progress[anchor.id])) return { item: anchor, updated };
  if (anchor.kind !== 'show') return undefined;

  const unfinished = items.filter(item => !isCompleted(progress[item.id]) && sameRun(item, anchor)).sort(compareEpisodes);
  const item = unfinished.find(item => compareEpisodes(item, anchor) > 0) || unfinished[0];
  return item ? { item, updated } : undefined;
}

/** @param {Item[][]} groups @param {ProgressMap} progress */
export function continueWatching(groups, progress) {
  return groups.flatMap(items => continuationForTitle(items, progress) ?? [])
    .sort((a, b) => b.updated - a.updated).map(({ item }) => item);
}

/** @param {Item[]} items @param {ProgressMap} progress @param {Item} [fallback] */
export function resumeTarget(items, progress, fallback = items[0]) {
  const continuation = continuationForTitle(items, progress);
  if (continuation) return continuation.item;

  // A dismissed show can still be resumed from its title page.
  const unfinished = items.filter(item => !isCompleted(progress[item.id])).sort(compareEpisodes);
  const partial = unfinished.filter(item => progress[item.id]?.position > 0)
    .sort((a, b) => (progress[b.id].updated || 0) - (progress[a.id].updated || 0) || compareEpisodes(a, b))[0];
  return partial || (fallback?.editionGroup ? fallback : unfinished[0] || fallback);
}
