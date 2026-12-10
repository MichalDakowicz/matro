// Editions of one title: which one plays, how each is named, and which episode files the lists show.
// A server below api 3 sends no reliable edition data for episodes, so its clients keep the old behaviour (`enabled`).
import { compareEditions, isCompleted } from './watch-progress.js';
import { formatBytes, runtimeText } from './media-text.js';

/** @param {{ api?: number } | null | undefined} server */
export const editionServer = server => (server?.api ?? 0) >= 3;

/** @typedef {{ id: string, kind?: string, path?: string, title?: string, editionGroup?: string, editionLabel?: string, size?: number, duration?: number | null, format?: string }} Edition */

/** Every file of the item's title that is a version of it, standard first. @template {Edition} T @param {T[]} items @param {T} item @returns {T[]} */
export const editionsOf = (items, item) => item.editionGroup ? items.filter(other => other.editionGroup === item.editionGroup).sort(compareEditions) : [item];

const named = item => item.editionLabel && item.editionLabel !== item.path?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '');

/** A name for each edition: its label, or "Standard" for the one file that carries none. @param {Edition[]} editions @returns {Map<string, string>} */
export function editionNames(editions) {
  const plain = editions.filter(item => !named(item));
  return new Map(editions.map(item => [item.id, named(item) ? /** @type {string} */ (item.editionLabel) : plain.length === 1 ? 'Standard' : item.editionLabel || item.title || 'Edition']));
}

/** The quiet line under an edition's name: runtime, size, format. @param {Edition} item */
export const editionDetail = item => [item.duration ? runtimeText(item.duration / 60) : '', item.size ? formatBytes(item.size) : '', item.format].filter(Boolean).join(' · ');

/** The edition a title plays: the remembered one, else the one being watched, else the standard file; `ask` when nothing says. @template {Edition} T @param {T[]} editions @param {any} preferences @param {Record<string, any>} progress */
export function chosenEdition(editions, preferences, progress) {
  const group = editions[0]?.editionGroup, remembered = group && preferences?.editions?.[group];
  const kept = editions.find(item => item.id === remembered);
  if (kept) return { item: kept, ask: false };
  const watched = editions.filter(item => progress[item.id]?.updated || progress[item.id]?.position > 0 || isCompleted(progress[item.id]))
    .sort((a, b) => (progress[b.id].updated || 0) - (progress[a.id].updated || 0))[0];
  return watched ? { item: watched, ask: false } : { item: editions[0], ask: editions.length > 1 };
}

/** The episode list with one file per episode: the chosen edition stands in for its alternates. @template {Edition} T @param {T[]} episodes @param {any} preferences @param {Record<string, any>} progress @returns {T[]} */
export function collapseEpisodes(episodes, preferences, progress) {
  const skip = new Set();
  const seen = new Set();
  for (const item of episodes) {
    if (!item.editionGroup || seen.has(item.editionGroup)) continue;
    seen.add(item.editionGroup);
    const all = editionsOf(episodes, item), keep = chosenEdition(all, preferences, progress).item;
    for (const other of all) if (other !== keep) skip.add(other.id);
  }
  return skip.size ? episodes.filter(item => !skip.has(item.id)) : episodes;
}

/** The preferences patch that remembers a choice. @param {Edition} item */
export const rememberEdition = item => ({ editions: { [/** @type {string} */ (item.editionGroup)]: item.id } });
