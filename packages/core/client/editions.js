// Editions of one title: which one plays, how each is named, and which episode files the lists show.
import { chosenEdition, compareEditions, editionKey, groupEpisodes } from './watch-progress.js';
import { formatBytes, runtimeText } from './media-text.js';
export { chosenEdition, editionKey };

/** Film editions need a server that merges edition choices per key, or one pick would erase another. @param {{ features?: string[] } | null | undefined} server */
export const editionServer = server => server?.features?.includes('editionPrefs') === true;

/** @param {{ features?: string[] } | null | undefined} server */
export const episodeEditionServer = server => server?.features?.includes('episodeEditions') === true && editionServer(server);

/** @param {{ features?: string[] } | null | undefined} server */
export const attachEditionsServer = server => server?.features?.includes('attachEditions') === true && episodeEditionServer(server);

/** @typedef {{ id: string, kind?: string, prelude?: boolean, path?: string, title?: string, editionGroup?: string, episodeEditionGroup?: string, editionLabel?: string, size?: number, duration?: number | null, format?: string }} Edition */

/** Every file of the item's title that is a version of it, standard first. @template {Edition} T @param {T[]} items @param {T} item @returns {T[]} */
export function editionsOf(items, item) {
  const key = editionKey(item);
  if (!key) return [item];
  const matches = items.filter(other => other.kind === item.kind && editionKey(other) === key);
  return matches.length ? matches.sort(compareEditions) : [item];
}

const named = item => item.editionLabel && item.editionLabel !== item.path?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '');

/** A name for each edition: its label, or "Standard" for the one file that carries none. @param {Edition[]} editions @returns {Map<string, string>} */
export function editionNames(editions) {
  const plain = editions.filter(item => !named(item));
  return new Map(editions.map(item => [item.id, named(item) ? /** @type {string} */ (item.editionLabel) : plain.length === 1 ? 'Standard' : item.editionLabel || item.title || 'Edition']));
}

/** The quiet line under an edition's name: runtime, size, format. @param {Edition} item */
export const editionDetail = item => [item.duration ? runtimeText(item.duration / 60) : '', item.size ? formatBytes(item.size) : ''].filter(Boolean).join(' · ');

/** The episode list with one file per episode: the chosen edition stands in for its alternates. @template {Edition} T @param {T[]} episodes @param {any} preferences @param {Record<string, any>} progress @returns {T[]} */
export function collapseEpisodes(episodes, preferences, progress) {
  return groupEpisodes(episodes).map(group => chosenEdition(group.sort(compareEditions), preferences, progress).item);
}

/** The preferences patch that remembers a choice. @param {Edition} item */
export const rememberEdition = item => ({ editions: { [/** @type {string} */ (editionKey(item))]: item.id } });

/** A show file's title without its edition tag: "Show S01E01 - 4K" names the episode like "Show S01E01" does. @param {Edition} item */
export const titleWithoutEdition = item => {
  const raw = item.title ?? '';
  if (item.kind !== 'show') return raw;
  const title = raw.replace(/\s*\{edition-[^}]+\}/gi, '').replace(/[\s._\-–·:]+$/, '');
  const label = item.editionLabel;
  return label && title.toLowerCase().endsWith(label.toLowerCase()) ? title.slice(0, title.length - label.length).replace(/[\s._\-–·:()[\]]+$/, '') : title;
};
