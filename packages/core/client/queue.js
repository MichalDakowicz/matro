import { compareEpisodes } from './watch-progress.js';

/** @typedef {{ id: string, kind?: string, group?: string, groupId?: string, seasonGroup?: string }} QueueItem */

// One show's episodes in one folder group; a different seasonGroup is a different run.
/** @param {QueueItem} a @param {QueueItem} b */
const sameShow = (a, b) => a.kind === 'show' && b.kind === 'show' && (a.groupId || a.group) === (b.groupId || b.group);
const sameRun = (a, b) => sameShow(a, b) && (a.seasonGroup || '') === (b.seasonGroup || '');

/** Saved queue ids as items; ids no longer in the library are left out of the list but not forgotten by callers.
 * @template {QueueItem} T @param {string[]} ids @param {T[]} items @returns {T[]} */
export function queueItems(ids, items) {
  const byId = new Map(items.map(item => [item.id, item]));
  return ids.flatMap(id => byId.get(id) || []);
}

/** What previous/next walk through: a show's queued episodes, or the whole queue for anything else.
 * @template {QueueItem} T @param {T[]} queue @param {QueueItem} current @returns {T[]} */
export const queueRun = (queue, current) => current.kind === 'show' ? queue.filter(item => sameRun(item, current)) : queue;

/**
 * The item after `current`: the same show's next queued episode (episode order) if any; otherwise the first entry in
 * queue order that is unwatched and outside the current show.
 * @template {QueueItem} T @param {T[]} queue @param {QueueItem & { season?: number | null, episode?: number | null }} current @param {(item: T) => boolean} [done] @returns {T | undefined}
 */
export function nextInQueue(queue, current, done = () => false) {
  if (!queue.some(item => item.id === current.id)) return undefined;
  const later = current.kind === 'show' ? queue.filter(item => sameRun(item, current) && compareEpisodes(item, current) > 0).sort(compareEpisodes)[0] : undefined;
  return later || queue.find(item => item.id !== current.id && !sameShow(item, current) && !done(item));
}

/** @template {QueueItem} T @param {T[]} queue @param {QueueItem} current @returns {T | undefined} */
export function previousInQueue(queue, current) {
  const run = queueRun(queue, current), at = run.findIndex(item => item.id === current.id);
  return at > 0 ? run[at - 1] : undefined;
}

/**
 * The player queue for a play request. An episode puts its show's run first and keeps every other queued title;
 * a queued title keeps queue order; a movie that is not queued is appended.
 * @template {QueueItem} T @param {T[]} queue @param {T} item @param {T[]} [group] the opened title's files, in play order @returns {T[]}
 */
export function playQueue(queue, item, group = [item]) {
  if (item.kind === 'show') {
    const run = group.filter(entry => sameRun(entry, item)), used = new Set(run.map(entry => entry.id));
    return [...(run.some(entry => entry.id === item.id) ? run : [item]), ...queue.filter(entry => !used.has(entry.id) && entry.id !== item.id)];
  }
  return queue.some(entry => entry.id === item.id) ? queue : [...queue, item];
}

/** Everything that stays when the queue is cleared while `keep` plays.
 * @template {QueueItem} T @param {T[]} queue @param {QueueItem} [keep] */
export const clearQueue = (queue, keep) => queue.filter(item => item.id === keep?.id);
/** @template {QueueItem} T @param {T[]} queue @param {(item: T) => boolean} done @param {QueueItem} [keep] */
export const clearWatched = (queue, done, keep) => queue.filter(item => item.id === keep?.id || !done(item));

/** Unwatched titles other than the one playing, and the whole queue.
 * @template {QueueItem} T @param {T[]} queue @param {(item: T) => boolean} done @param {string} [playingId] */
export function queueCounts(queue, done, playingId) {
  return { toGo: queue.filter(item => item.id !== playingId && !done(item)).length, total: queue.length };
}

/** @param {{ toGo: number, total: number }} counts */
export const queueMeta = ({ toGo, total }) => total ? `${toGo} to go · ${total} in queue` : 'Nothing waiting';

/** The hero is the first unwatched title; every other entry keeps queue order, watched ones included.
 * @template {QueueItem} T @param {T[]} queue @param {(item: T) => boolean} done */
export function splitQueue(queue, done) {
  const hero = queue.find(item => !done(item));
  return { hero, rest: queue.filter(item => item !== hero) };
}

/** @param {QueueItem} [item] */
export const autoplayHint = item => item?.kind === 'show' ? 'Plays the next episode when one ends' : 'Plays the next item when one ends';

/** @param {number} added @param {string} name */
export function queueToast(added, name) {
  return !added ? 'Already in your queue.' : added === 1 ? `Added “${name}” to the queue.` : `Added ${added} items to the queue.`;
}

/** Line above a queue entry: `Show · S1 E2` (just `S1 E2` without a `name`, as in the DOM player panel), `Movie · 2024`; watched entries are prefixed.
 * @param {QueueItem} item @param {{ name?: string, code?: string, year?: string | number, watched?: boolean }} info */
export function queueKicker(item, { name, code, year, watched }) {
  const line = item.kind === 'show' ? [name, code].filter(Boolean).join(' · ') : year ? `Movie · ${year}` : 'Movie';
  return watched ? `Watched · ${line}` : line;
}

/** Ids from `items` that the saved queue does not hold yet, each once. @param {string[]} saved @param {{ id: string }[]} items */
export const newIds = (saved, items) => [...new Set(items.map(item => item.id))].filter(id => !saved.includes(id));

/** The saved queue minus exactly the ids an action removes, so ids whose files are absent are kept. @param {string[]} saved @param {string[]} removed */
export const withoutIds = (saved, removed) => saved.filter(id => !removed.includes(id));

export const QUEUE_RECONNECT = 'Reconnect to change the queue.';

/** Ids both lists hold whose place relative to the rest changed: all but the longest run that kept its order.
 * @param {string[]} before @param {string[]} after @returns {Set<string>} */
function movedIds(before, after) {
  const at = new Map(before.map((id, index) => [id, index])), common = after.filter(id => at.has(id));
  if (common.every((id, index) => !index || at.get(common[index - 1]) < at.get(id))) return new Set();
  /** @type {string[][]} */
  const runs = [];
  for (const id of common) {
    let best = [];
    for (const run of runs) if (run.length > best.length && at.get(run[run.length - 1]) < at.get(id)) best = run;
    runs.push([...best, id]);
  }
  const kept = new Set(runs.reduce((a, b) => b.length > a.length ? b : a));
  return new Set(common.filter(id => !kept.has(id)));
}

/**
 * `current` without one failed change from `before` to `after`: removed ids go back beside their old neighbours,
 * added ids are dropped and moved ids return to their old order. Everything else stays where it is.
 * @param {string[]} current @param {string[]} before @param {string[]} after @returns {string[]}
 */
export function undoQueueChange(current, before, after) {
  const was = new Set(before), wanted = new Set(after), shown = new Set(current), moved = movedIds(before, after);
  const back = before.filter(id => wanted.has(id) ? moved.has(id) && shown.has(id) : !shown.has(id));
  const returning = new Set(back);
  const next = current.filter(id => !returning.has(id) && (was.has(id) || !wanted.has(id)));
  for (const id of back) {
    const index = before.indexOf(id);
    const previous = before.slice(0, index).reverse().find(other => next.includes(other));
    const following = before.slice(index + 1).find(other => next.includes(other));
    // With no old neighbour shown, it goes ahead of what was added since.
    const added = next.findIndex(other => !was.has(other));
    next.splice(previous !== undefined ? next.indexOf(previous) + 1 : following !== undefined ? next.indexOf(following) : added < 0 ? next.length : added, 0, id);
  }
  return next;
}

/**
 * Follows the queue writes that have no answer yet. `failed()` gives the function that undoes that write on whatever
 * is shown now, and takes it out of the pending writes issued after it, which were made on top of it.
 */
export function createQueueUndo() {
  /** @type {Set<{ before: string[], after: string[] }>} */
  const pending = new Set();
  /** @param {string[]} before @param {string[]} after */
  return (before, after) => {
    const write = { before, after };
    pending.add(write);
    return {
      kept: () => { pending.delete(write); },
      failed: () => {
        const issued = [...pending], later = issued.slice(issued.indexOf(write) + 1);
        pending.delete(write);
        const { before, after } = write;
        /** @param {string[]} ids */
        const revert = ids => undoQueueChange(ids, before, after);
        // shortcut: a pending write that re-sends a failed addition can put it on the server unseen; the next load shows it. Drop once no write sends the whole queue for servers without `queueChange`.
        for (const other of later) Object.assign(other, { before: revert(other.before), after: revert(other.after) });
        return revert;
      },
    };
  };
}

export const CLEAR_QUEUE_TITLE = 'Clear the queue?';
export const CLEAR_QUEUE_BODY = 'Everything waiting in the queue is removed. Your library and watch progress are not touched.';

/** Name of the credits action by where it really goes. @param {QueueItem} next */
export const nextLabel = next => next.kind === 'show' ? 'Next episode' : 'Next movie';
