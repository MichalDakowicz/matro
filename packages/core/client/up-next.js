import { collapseEpisodes } from './editions.js';
import { compareEpisodes, episodeKey, sameRun } from './watch-progress.js';

/** @typedef {{ id: string, title: string, kind: string, group?: string, groupId?: string, season?: number | null, episode?: number | null, prelude?: boolean, seasonGroup?: string, episodeEditionGroup?: string }} EpisodeLike */
/** @typedef {{ preferences?: import('./server.ts').Preferences, progress?: import('./watch-progress.js').ProgressMap }} RunOptions */

/** @param {EpisodeLike} a @param {EpisodeLike} b */
const sameShow = (a, b) => a.kind === 'show' && b.kind === 'show' && (a.groupId || a.group) === (b.groupId || b.group);

/**
 * Ordered episodes in the same play run as `currentId` (same show and same `seasonGroup`).
 * Returns an empty list for non-shows or an unknown id.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @param {RunOptions} [options]
 * @returns {T[]}
 */
export function showRun(showEpisodes, currentId, { preferences, progress = {} } = {}) {
  if (!currentId) return [];
  const current = showEpisodes.find(item => item.id === currentId);
  if (!current || current.kind !== 'show') return [];
  const run = showEpisodes.filter(item => sameShow(item, current) && sameRun(item, current)).sort(compareEpisodes);
  return collapseEpisodes(run, preferences, progress);
}

/** @param {EpisodeLike[]} run @param {EpisodeLike[]} items @param {string | null | undefined} id */
function runIndex(run, items, id) {
  const current = items.find(item => item.id === id);
  return current ? run.findIndex(item => episodeKey(item) === episodeKey(current)) : -1;
}

/**
 * Remaining episodes after `currentId` in play order.
 * Returns an empty list for non-shows, the last episode of a run, or an unknown id.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @param {RunOptions} [options]
 * @returns {T[]}
 */
export function upNext(showEpisodes, currentId, options) {
  const run = showRun(showEpisodes, currentId, options);
  const at = runIndex(run, showEpisodes, currentId);
  return at >= 0 ? run.slice(at + 1) : [];
}

/**
 * The next episode after `currentId` in play order, or undefined at the end of a run or for non-shows.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @param {RunOptions} [options]
 * @returns {T | undefined}
 */
export function nextEpisode(showEpisodes, currentId, options) {
  return upNext(showEpisodes, currentId, options)[0];
}

/**
 * The episode before `currentId` in play order, or undefined at the start of a run or for non-shows.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @param {RunOptions} [options]
 * @returns {T | undefined}
 */
export function previousEpisode(showEpisodes, currentId, options) {
  const run = showRun(showEpisodes, currentId, options);
  const at = runIndex(run, showEpisodes, currentId);
  return at > 0 ? run[at - 1] : undefined;
}
