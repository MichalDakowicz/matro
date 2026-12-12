import { chosenEdition, compareEditions, groupEpisodes } from './watch-progress.js';
/** @typedef {import('./server.ts').Item} Item */
/** @typedef {import('./server.ts').Progress} Progress */
/** @typedef {{keep: number, removeWatched: boolean}} SmartRule */
/** @typedef {{rules: Record<string, SmartRule>, capBytes: number | null}} SmartSettings */
/** @typedef {{id: string, bytes: number, complete: boolean, batch?: string, capped?: boolean}} Held */
/** @typedef {{id: string, label: string, waiting: number, paused: number}} Batch */

/** @param {string} [batch] */
export const isSmartBatch = batch => batch?.startsWith('smart:') === true;
/** @type {SmartSettings} */
export const NO_SMART = { rules: {}, capBytes: null };
/** @param {SmartRule} [a] @param {SmartRule} [b] */
export const sameSmartRule = (a, b) => a?.keep === b?.keep && a?.removeWatched === b?.removeWatched;
export const KEEP_CHOICES = [1, 3, 5, 10];
/** @type {[label: string, bytes: number | null][]} */
export const CAP_CHOICES = [['No cap', null], ['5 GB', 5 * 1024 ** 3], ['10 GB', 10 * 1024 ** 3], ['25 GB', 25 * 1024 ** 3], ['50 GB', 50 * 1024 ** 3]];
const GUESS = 1024 ** 3;

/**
 * Groups unfinished saves that were started together.
 * @param {{title: string, complete: boolean, paused?: boolean, batch?: string, batchLabel?: string}[]} records
 * @param {number} [minimum]
 * @returns {Batch[]}
 */
export function batchesOf(records, minimum = 2) {
  /** @type {Map<string, Batch>} */
  const batches = new Map();
  for (const record of records) {
    if (record.complete || !record.batch) continue;
    const batch = batches.get(record.batch) ?? { id: record.batch, label: record.batchLabel || record.title, waiting: 0, paused: 0 };
    if (record.paused) batch.paused++; else batch.waiting++;
    batches.set(record.batch, batch);
  }
  return [...batches.values()].filter(batch => batch.waiting + batch.paused >= minimum);
}

/**
 * `shows` maps a title key to that show's episodes in watching order.
 * @param {{shows: Record<string, Item[]>, progress: Record<string, Progress>, settings: SmartSettings, held: Held[],
 *   skipped?: Set<string>, estimate?: (item: Item) => number | undefined, preferences?: any}} input
 */
export function planSmart({ shows, progress, settings, held, skipped = new Set(), estimate = () => undefined, preferences = {} }) {
  const have = new Map(held.map(entry => [entry.id, entry]));
  /** @param {string} id */
  const watched = id => !!progress[id]?.completed;
  // Plans are per episode: one file each (the one already kept, else the remembered edition), watched once any edition is.
  /** @param {Item[]} group */
  const episodesOf = group => groupEpisodes(group).map(editions => ({
    editions, watched: editions.some(edition => watched(edition.id)),
    file: editions.find(edition => have.get(edition.id)?.complete) ?? editions.find(edition => have.has(edition.id)) ?? chosenEdition(editions.slice().sort(compareEditions), preferences, progress).item,
  }));
  const sizes = held.filter(entry => entry.complete && entry.bytes > 0).map(entry => entry.bytes);
  const typical = sizes.length ? sizes.reduce((sum, size) => sum + size, 0) / sizes.length : GUESS;
  /** @type {string[]} */
  const remove = [];
  /** @type {Item[]} */
  const save = [];
  let capped = 0, used = held.reduce((sum, entry) => sum + (entry.capped ? entry.bytes : entry.bytes || typical), 0);
  const ruled = Object.entries(settings.rules).flatMap(([key, rule]) => Object.hasOwn(shows, key) ? [{ group: shows[key], rule }] : []);
  for (const { group, rule } of ruled) {
    if (!rule.removeWatched) continue;
    for (const episode of episodesOf(group)) {
      if (!episode.watched) continue;
      for (const edition of episode.editions) {
        const record = have.get(edition.id);
        // A file with its own unfinished checkpoint is being watched: it stays, whatever the other editions did.
        const own = progress[edition.id];
        if (!record?.complete || !isSmartBatch(record.batch) || (own && !own.completed && own.position > 0)) continue;
        remove.push(edition.id);
        used -= record.bytes || typical;
      }
    }
  }
  for (const { group, rule } of ruled) {
    const wanted = episodesOf(group).filter(episode => !episode.watched).slice(0, rule.keep).map(episode => episode.file);
    for (const episode of wanted) {
      const record = have.get(episode.id);
      // Existing saves may be paused or have failed. Retry only ones blocked by the cap.
      if (skipped.has(episode.id) || (record && !record.capped)) continue;
      const extra = Math.max(0, (estimate(episode) || typical) - (record?.bytes || 0));
      if (settings.capBytes !== null && used + extra > settings.capBytes) { capped++; continue; }
      save.push(episode);
      used += extra;
    }
  }
  return { save, remove, capped };
}
