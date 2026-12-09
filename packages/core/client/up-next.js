import { compareEpisodes, sameRun, seasonOf } from './watch-progress.js';

/** @typedef {{ id: string, title: string, kind: string, group?: string, groupId?: string, season?: number | null, episode?: number | null, prelude?: boolean, seasonGroup?: string }} EpisodeLike */

/** @param {EpisodeLike} a @param {EpisodeLike} b */
const sameShow = (a, b) => a.kind === 'show' && b.kind === 'show' && (a.groupId || a.group) === (b.groupId || b.group);

/**
 * Ordered episodes in the same play run as `currentId` (same show and same `seasonGroup`).
 * Returns an empty list for non-shows or an unknown id.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @returns {T[]}
 */
export function showRun(showEpisodes, currentId) {
  if (!currentId) return [];
  const current = showEpisodes.find(item => item.id === currentId);
  if (!current || current.kind !== 'show') return [];
  return showEpisodes.filter(item => sameShow(item, current) && sameRun(item, current)).sort(compareEpisodes);
}

/**
 * Remaining episodes after `currentId` in play order, each carrying its resolved season number.
 * Returns an empty list for non-shows, the last episode of a run, or an unknown id.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @returns {(T & { season: number })[]}
 */
export function upNext(showEpisodes, currentId) {
  const run = showRun(showEpisodes, currentId);
  const at = run.findIndex(item => item.id === currentId);
  if (at < 0) return [];
  return run.slice(at + 1).map(item => ({ ...item, season: seasonOf(item) }));
}

/**
 * The next episode after `currentId` in play order, or undefined at the end of a run or for non-shows.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @returns {T | undefined}
 */
export function nextEpisode(showEpisodes, currentId) {
  const run = showRun(showEpisodes, currentId);
  const at = run.findIndex(item => item.id === currentId);
  return at >= 0 ? run[at + 1] : undefined;
}

/**
 * The episode before `currentId` in play order, or undefined at the start of a run or for non-shows.
 * @template {EpisodeLike} T
 * @param {T[]} showEpisodes
 * @param {string | null | undefined} currentId
 * @returns {T | undefined}
 */
export function previousEpisode(showEpisodes, currentId) {
  const run = showRun(showEpisodes, currentId);
  const at = run.findIndex(item => item.id === currentId);
  return at > 0 ? run[at - 1] : undefined;
}
