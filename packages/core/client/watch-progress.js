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

const QUALITY_ONLY_LABEL = /^(?:(?:\d{3,4}p|4k|uhd|x26[45]|h[ .]?26[45]|hevc|av1)(?:\s*·\s*)?)+$/i;

/** @param {Item} item */
function editionRank(item) {
  if (!hasEditionLabel(item)) return 0;
  return item.kind === 'show' && QUALITY_ONLY_LABEL.test(item.editionLabel || '') ? 1 : 2;
}

/** @param {Item} a @param {Item} b */
export function compareEditions(a, b) {
  return editionRank(a) - editionRank(b)
    || (a.path ?? '').localeCompare(b.path ?? '', 'en') || a.id.localeCompare(b.id);
}

/** @param {{ kind?: string, prelude?: boolean, episodeEditionGroup?: string, editionGroup?: string }} item */
export const editionKey = item => item.prelude ? undefined : item.kind === 'show' ? item.episodeEditionGroup : item.editionGroup;

/** @param {{ id: string, prelude?: boolean, episodeEditionGroup?: string }} item */
export const episodeKey = item => !item.prelude && item.episodeEditionGroup ? 'episode:' + item.episodeEditionGroup : 'file:' + item.id;

/** @template {{ id: string, prelude?: boolean, episodeEditionGroup?: string }} T @param {T[]} items */
export function groupEpisodes(items) {
  /** @type {Map<string, T[]>} */
  const groups = new Map();
  for (const item of items) {
    const key = episodeKey(item), group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/** Include the other files for each listed episode without adding any other episodes. @param {Item[]} items @param {Item[]} catalog */
export function includeEpisodeEditions(items, catalog) {
  const keys = new Set(items.filter(item => item.episodeEditionGroup && !item.prelude).map(episodeKey));
  if (!keys.size) return items;
  const ids = new Set(items.map(item => item.id));
  return [...items, ...catalog.filter(item => keys.has(episodeKey(item)) && !ids.has(item.id))];
}

/** The same answer as episodeCompleted for many items at once: the catalogue is read one time, not once per item. @param {Item[]} catalog @param {ProgressMap} progress */
export function episodeWatcher(catalog, progress) {
  const done = new Set(catalog.filter(item => item.episodeEditionGroup && !item.prelude && isCompleted(progress[item.id])).map(episodeKey));
  return /** @param {Item} item */ item => isCompleted(progress[item.id]) || Boolean(item.episodeEditionGroup && !item.prelude && done.has(episodeKey(item)));
}

/** @param {Item} item @param {Item[]} catalog @param {ProgressMap} progress */
export function episodeCompleted(item, catalog, progress) {
  return isCompleted(progress[item.id]) || Boolean(item.episodeEditionGroup && !item.prelude
    && catalog.some(other => episodeKey(other) === episodeKey(item) && isCompleted(progress[other.id])));
}

/** @template {{ id: string, kind?: string, prelude?: boolean, editionGroup?: string, episodeEditionGroup?: string }} T @param {T[]} editions @param {any} preferences @param {Record<string, any>} progress */
export function chosenEdition(editions, preferences, progress) {
  const group = editions[0] && editionKey(editions[0]), remembered = group && preferences?.editions?.[group];
  const kept = editions.find(item => item.id === remembered);
  if (kept) return { item: kept, ask: false };
  const watched = editions.filter(item => hasActivity(progress[item.id]))
    .sort((a, b) => (progress[b.id].updated || 0) - (progress[a.id].updated || 0))[0];
  return watched ? { item: watched, ask: false } : { item: editions[0], ask: editions.length > 1 };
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

/** @typedef {0 | 2 | 5 | 10} NearEndMinutes */
/** @type {readonly NearEndMinutes[]} */
export const NEAR_END_CHOICES = [0, 2, 5, 10];
/** @type {NearEndMinutes} */
export const DEFAULT_NEAR_END_MINUTES = 5;

/** Minutes before the end that count as watched when playback stops (0 disables it). @param {{ nearEndMinutes?: unknown } | null | undefined} preferences @returns {NearEndMinutes} */
export function nearEndMinutes(preferences) {
  const value = preferences?.nearEndMinutes;
  return NEAR_END_CHOICES.find(choice => choice === value) ?? DEFAULT_NEAR_END_MINUTES;
}

/** Near-end threshold in seconds from preferences (0 when off). @param {{ nearEndMinutes?: unknown } | null | undefined} preferences */
export const nearEndSeconds = preferences => nearEndMinutes(preferences) * 60;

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

/** Near-end completion caps the threshold at 25% of the title's length so shorter episodes and clips are not marked watched too early. @param {number} position @param {number} duration @param {number} nearEnd */
export function reachedNearEnd(position, duration, nearEnd) {
  return Number.isFinite(duration) && duration > 0 && Number.isFinite(position)
    && Number.isFinite(nearEnd) && nearEnd > 0 && position >= duration - Math.min(nearEnd, duration * .25);
}

/** @param {number} position @param {number} duration @param {{type: string, start: number}[]} [markers] @param {number} [nearEnd] */
export function reachedCompletion(position, duration, markers = [], nearEnd = 0) {
  return reachedPlaybackEnd(position, duration) || reachedOutro(position, duration, markers) || reachedNearEnd(position, duration, nearEnd);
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
 * A checkpoint at the corrected film end can be completed, including legacy entries without a manual flag.
 * @param {ProgressMap} progress @param {Item[]} items
 */
export function reconcileProgress(progress, items) {
  const lengths = new Map(items.map(item => [item.id, seconds(item.duration)]));
  return Object.fromEntries(Object.entries(progress).map(([id, entry]) => {
    const length = lengths.get(id);
    // A position well past the file's end belongs to some other length, so it proves nothing.
    const atEnd = length && entry && entry.manual !== true && !isCompleted(entry) && reachedPlaybackEnd(entry.position, length)
      && entry.position <= length + Math.min(10, length * .05);
    return [id, atEnd && entry.duration - length > 60 ? { ...entry, completed: true } : entry];
  }));
}

/**
 * Seconds a saved copy runs: the probed length when the copy was made from the file the library still has, else what
 * the copy itself measures (the length saved with it until that is known).
 * @param {Item} item @param {{ info: { duration: number }, sourceRevision?: string }} copy @param {number} [measured]
 */
export function savedDuration(item, copy, measured) {
  const length = seconds(item.duration);
  const sameSource = length && typeof copy.sourceRevision === 'string' && copy.sourceRevision && copy.sourceRevision === item.sourceRevision;
  return sameSource ? length : seconds(measured) || copy.info.duration;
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
  /** A show is dismissed or not for the whole batch, so it is worked out once per show. @type {Map<string, boolean>} */
  const dismissed = new Map();
  const showDismissed = (/** @type {Item} */ item) => {
    // Server rows name the show group_id, library items groupId or group.
    const key = item.groupId || item.group_id || item.group || item.id;
    if (!dismissed.has(key)) dismissed.set(key, isContinueDismissed(episodesOf(item), progress));
    return dismissed.get(key);
  };
  for (const item of items) {
    const previous = progress[item.id];
    if (isCompleted(previous) === completed) continue;
    const hidden = item.kind === 'show' && (!!previous?.hidden || showDismissed(item));
    patch[item.id] = { ...previous, position: completed ? previous?.position ?? 0 : 0, duration: previous?.duration || durationOf(item) || 0, completed, hidden, manual: true,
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

/** @param {Item[]} items @param {ProgressMap} progress @param {import('./server.ts').Preferences} [preferences] */
function continuationForTitle(items, progress, preferences) {
  const episodes = items[0]?.kind === 'show' ? groupEpisodes(items) : [];
  const completed = new Set(episodes.filter(group => group.some(item => isCompleted(progress[item.id]))).map(group => episodeKey(group[0])));
  const done = item => item.kind === 'show' ? completed.has(episodeKey(item)) : isCompleted(progress[item.id]);
  const anchor = items.filter(item => !progress[item.id]?.hidden && hasActivity(progress[item.id])).sort((a, b) => {
    const aTime = progress[a.id].updated || 0, bTime = progress[b.id].updated || 0;
    const order = compareEpisodes(a, b);
    if (aTime || bTime) return bTime - aTime || order;
    const aDone = done(a), bDone = done(b);
    return Number(aDone) - Number(bDone) || (aDone ? -order : order);
  })[0];
  if (!anchor) return undefined;
  const updated = progress[anchor.id].updated || 0;
  // The file being watched stays the target: the remembered edition only decides a fresh episode.
  if (!done(anchor)) return { item: anchor, updated };
  if (anchor.kind !== 'show') return undefined;

  const run = episodes.sort((a, b) => compareEpisodes(a[0], b[0]));
  const at = run.findIndex(group => episodeKey(group[0]) === episodeKey(anchor));
  const unfinished = group => !done(group[0]) && sameRun(group[0], anchor);
  const target = run.slice(at + 1).find(unfinished) || run.find(unfinished);
  const item = target && chosenEdition(target.sort(compareEditions), preferences, progress).item;
  return item ? { item, updated } : undefined;
}

/** @param {Item[][]} groups @param {ProgressMap} progress @param {import('./server.ts').Preferences} [preferences] */
export function continueWatching(groups, progress, preferences) {
  return groups.flatMap(items => continuationForTitle(items, progress, preferences) ?? [])
    .sort((a, b) => b.updated - a.updated).map(({ item }) => item);
}

/** @param {Item[]} items @param {ProgressMap} progress @param {Item} [fallback] @param {import('./server.ts').Preferences} [preferences] */
export function resumeTarget(items, progress, fallback = items[0], preferences) {
  const continuation = continuationForTitle(items, progress, preferences);
  if (continuation) return continuation.item;

  // A dismissed show can still be resumed from its title page.
  const unfinished = items.filter(item => !episodeCompleted(item, items, progress)).sort(compareEpisodes);
  const partial = unfinished.filter(item => progress[item.id]?.position > 0)
    .sort((a, b) => (progress[b.id].updated || 0) - (progress[a.id].updated || 0) || compareEpisodes(a, b))[0];
  if (partial || !unfinished[0] || fallback?.editionGroup && fallback.kind !== 'show') return partial || fallback;
  const first = unfinished.filter(item => episodeKey(item) === episodeKey(unfinished[0])).sort(compareEditions);
  return chosenEdition(first, preferences, progress).item;
}
