/** @typedef {{ id: string, kind?: string, group?: string, groupId?: string, seasonGroup?: string }} QueueItem */

// One show's episodes in one folder group; a different seasonGroup is a different run.
/** @param {QueueItem} a @param {QueueItem} b */
const sameShow = (a, b) => a.kind === 'show' && b.kind === 'show' && (a.groupId || a.group) === (b.groupId || b.group) && (a.seasonGroup || '') === (b.seasonGroup || '');

/** Saved queue ids as items; ids no longer in the library are left out of the list but not forgotten by callers. */
export function queueItems(ids, items) {
  const byId = new Map(items.map(item => [item.id, item]));
  return ids.flatMap(id => byId.get(id) || []);
}

/** What previous/next walk through: a show's queued episodes, or the whole queue for anything else. */
export const queueRun = (queue, current) => current.kind === 'show' ? queue.filter(item => sameShow(item, current)) : queue;

/**
 * The item after `current`: the same show's next queued episode first; when that run ends, the next other queued item.
 * Items that sit before `current` in the queue are never revisited.
 */
export function nextInQueue(queue, current) {
  const at = queue.findIndex(item => item.id === current.id);
  if (at < 0) return undefined;
  if (current.kind !== 'show') return queue[at + 1];
  return queue.slice(at + 1).find(item => sameShow(item, current)) || queue.slice(at + 1).find(item => !sameShow(item, current));
}

export function previousInQueue(queue, current) {
  const run = queueRun(queue, current), at = run.findIndex(item => item.id === current.id);
  return at > 0 ? run[at - 1] : undefined;
}

/**
 * The player queue for a play request. An episode puts its show's run first and keeps every other queued title;
 * a queued title keeps queue order; a movie that is not queued is appended.
 * @param {QueueItem[]} queue @param {QueueItem} item @param {QueueItem[]} group the opened title's files, in play order
 */
export function playQueue(queue, item, group = [item]) {
  if (item.kind === 'show') {
    const run = group.filter(entry => sameShow(entry, item)), used = new Set(run.map(entry => entry.id));
    return [...(run.some(entry => entry.id === item.id) ? run : [item]), ...queue.filter(entry => !used.has(entry.id) && entry.id !== item.id)];
  }
  return queue.some(entry => entry.id === item.id) ? queue : [...queue, item];
}

/** Everything that stays when the queue is cleared while `keep` plays. */
export const clearQueue = (queue, keep) => queue.filter(item => item.id === keep?.id);
export const clearWatched = (queue, done, keep) => queue.filter(item => item.id === keep?.id || !done(item));

/** Unwatched titles other than the one playing, and the whole queue. */
export function queueCounts(queue, done, playingId) {
  return { toGo: queue.filter(item => item.id !== playingId && !done(item)).length, total: queue.length };
}

export const queueMeta = ({ toGo, total }) => total ? `${toGo} to go · ${total} in queue` : 'Nothing waiting';

/** The hero is the first unwatched title; every other entry keeps queue order, watched ones included. */
export function splitQueue(queue, done) {
  const hero = queue.find(item => !done(item));
  return { hero, rest: queue.filter(item => item !== hero) };
}

export const autoplayHint = item => item?.kind === 'show' ? 'Plays the next episode when one ends' : 'Plays the next item when one ends';

export function queueToast(added, name) {
  return !added ? 'Already in your queue.' : added === 1 ? `Added “${name}” to the queue.` : `Added ${added} items to the queue.`;
}

/** Line above a queue entry: `Show · S1 E2`, `Movie · 2024`; watched entries are prefixed. */
export function queueKicker(item, { name, code, year, watched }) {
  const line = item.kind === 'show' ? `${name} · ${code}` : year ? `Movie · ${year}` : 'Movie';
  return watched ? `Watched · ${line}` : line;
}
