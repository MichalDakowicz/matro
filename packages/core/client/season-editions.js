// Turning a show's non-season subfolder ("DC", "Director's Cut", "Extended") into playable editions of its numbered episodes.
// Pure helpers shared by server, desktop and browser UI.

const LABEL_ALIASES = new Map([
  ['dc', "Director's Cut"],
  ['ext', 'Extended'],
]);

const RELEASE_TOKEN = /\b(?:480p|720p|1080p|2160p|4k|uhd|\d{3,4}x\d{3,4}|blu[ ._-]?ray|bdrip|remux|web[ ._-]?(?:dl|rip)|dvdrip|hdtv|[xh][ .]?26[45]|hevc|av1|10bit|8bit|aac|ac3|eac3|dts|flac|hdr10?\+?|dv|dovi)\b/i;
const RELEASE_START = /(?:\s*[[(]\s*|\s+|[._-])(?:480p|720p|1080p|2160p|4k|uhd|\d{3,4}x\d{3,4}|blu[ ._-]?ray|bdrip|remux|web[ ._-]?(?:dl|rip)|dvdrip|hdtv|[xh][ .]?26[45]|hevc|av1)\b.*$/i;
const TRAILING_PART = /\b(?:part|pt)[ ._-]*\d+\b/i;
const EDITION_TAG = /\s*\{edition-[^}]+\}/gi;
const EPISODE_CODE = /S(\d{1,2})[ ._-]*E(\d{1,4})(?!\d)|(?<!\d)(\d{1,2})x(\d{2,4})(?!\d)/i;
const EXPLICIT_NUMBER = /(?:^|[ ._-])(?:chapter|episode|ep|e)[ ._-]*(\d{1,4})(?!\d)/i;

/** @param {string} file */
export const fileBase = file => String(file || '').split(/[\\/]/).pop() || '';

/** @param {string} file */
export function fileParts(file) {
  const name = fileBase(file);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot) } : { stem: name, ext: '' };
}

/** @param {string} value */
export function sanitizeEditionLabel(value) {
  return String(value ?? '')
    .replace(/[\\/:*?"<>|{}\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/** @param {string} seasonGroup */
export function defaultEditionLabel(seasonGroup) {
  const cleaned = sanitizeEditionLabel(String(seasonGroup ?? '').replace(/[._]+/g, ' '));
  return LABEL_ALIASES.get(cleaned.toLowerCase()) || cleaned;
}

/** @param {string} value */
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Strip release tags, years and the show's own title so only episode-identifying text remains.
 * @param {string} stem
 * @param {string} [showTitle]
 * @param {string} [seasonGroup]
 */
function stripNoise(stem, showTitle = '', seasonGroup = '') {
  let text = stem.replace(EDITION_TAG, ' ');
  // Remove bracketed/parenthesized years and release tags first: "(1995)", "[720p]", "[1080p HEVC]".
  text = text.replace(/[[(]([^[\]()]+)[\])]/g, (full, inner) => {
    const trimmed = inner.trim();
    if (/^(?:19|20)\d{2}$/.test(trimmed) || RELEASE_TOKEN.test(trimmed)) return ' ';
    return full;
  });
  text = text.replace(RELEASE_START, ' ');
  text = text.replace(/[._]+/g, ' ');
  if (showTitle) {
    const cleanTitle = showTitle.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanTitle.length >= 2) {
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(cleanTitle).replace(/\s+/g, '[\\s._\\-:]+')}(?![\\p{L}\\p{N}])`, 'giu');
      text = text.replace(pattern, ' ');
    }
  }
  if (seasonGroup) {
    const cleanGroup = seasonGroup.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanGroup) {
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(cleanGroup).replace(/\s+/g, '[\\s._\\-:]+')}(?![\\p{L}\\p{N}])`, 'giu');
      text = text.replace(pattern, ' ');
    }
  }
  // Remove bare release years that weren't inside brackets.
  text = text.replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Extract a likely { season, episode } pair from a sub-season file's name.
 * @param {{ path?: string, title?: string, group?: string }} source
 * @param {string} [seasonGroup]
 * @returns {{ season: number | null, episode: number } | null}
 */
export function parseSubSeasonEpisode(source, seasonGroup = '') {
  const { stem } = fileParts(source.path || source.title || '');
  const tagged = stem.replace(EDITION_TAG, ' ');
  const code = tagged.match(EPISODE_CODE);
  if (code) {
    const season = Number(code[1] ?? code[3]);
    const episode = Number(code[2] ?? code[4]);
    if (Number.isInteger(season) && Number.isInteger(episode)) return { season, episode };
  }
  const reduced = stripNoise(stem, source.group || '', seasonGroup);
  if (!reduced) return null;
  const explicit = reduced.match(EXPLICIT_NUMBER);
  if (explicit) return { season: null, episode: Number(explicit[1]) };
  const leading = reduced.match(/^[\s\-–·:]*(\d{1,4})(?!\d)/);
  if (leading) return { season: null, episode: Number(leading[1]) };
  const standalone = [...reduced.matchAll(/(?<!\d)(\d{1,4})(?!\d)/g)].map(m => Number(m[1]));
  if (standalone.length === 1) return { season: null, episode: standalone[0] };
  return null;
}

/**
 * Guess the standard episode a sub-season file belongs to.
 * @template {{ id: string, path?: string, title?: string, group?: string, season?: number | null, episode?: number | null }} T
 * @param {T} source
 * @param {T[]} standardEpisodes
 * @param {string} [seasonGroup]
 * @returns {T | null}
 */
export function suggestEditionTarget(source, standardEpisodes, seasonGroup = '') {
  if (!standardEpisodes.length) return null;
  const parsed = parseSubSeasonEpisode(source, seasonGroup);
  if (!parsed) return null;
  if (parsed.season !== null) {
    return standardEpisodes.find(ep => (ep.season ?? 1) === parsed.season && ep.episode === parsed.episode) || null;
  }
  const matches = standardEpisodes.filter(ep => ep.episode === parsed.episode);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1 && source.season != null) {
    const sameSeason = matches.find(ep => (ep.season ?? 1) === source.season);
    if (sameSeason) return sameSeason;
  }
  return null;
}

/**
 * Suggest target standard episodes for every file in a sub-season, avoiding duplicate auto-matches.
 * @template {{ id: string, path?: string, title?: string, group?: string, season?: number | null, episode?: number | null }} T
 * @param {T[]} subSeasonItems
 * @param {T[]} standardEpisodes
 * @param {string} [seasonGroup]
 * @returns {Map<string, string | null>}
 */
export function suggestSeasonAttachments(subSeasonItems, standardEpisodes, seasonGroup = '') {
  const result = new Map();
  const used = new Set();
  for (const item of subSeasonItems) {
    const match = suggestEditionTarget(item, standardEpisodes, seasonGroup);
    if (match && !used.has(match.id)) {
      result.set(item.id, match.id);
      used.add(match.id);
    } else {
      result.set(item.id, null);
    }
  }
  return result;
}

/**
 * Split trailing release/quality metadata off a filename stem unless doing so would cut a Part number.
 * @param {string} stem
 */
function splitReleaseTail(stem) {
  const match = stem.match(RELEASE_START);
  if (!match || match.index === 0) return { base: stem.trim(), tail: '' };
  const tail = stem.slice(match.index).trim();
  if (TRAILING_PART.test(tail)) return { base: stem.trim(), tail: '' };
  return { base: stem.slice(0, match.index).replace(/[\s._\-]+$/, ''), tail };
}

/**
 * Build the renamed filename for attaching `sourcePath` to `targetPath` under `label`.
 * Places `{edition-...}` before any trailing release tags and preserves the source's extension and release tags.
 * @param {string} targetPath
 * @param {string} sourcePath
 * @param {string} label
 */
export function editionFilename(targetPath, sourcePath, label) {
  const cleanLabel = sanitizeEditionLabel(label);
  if (!cleanLabel) throw new Error('Enter an edition label.');
  const target = fileParts(targetPath);
  const source = fileParts(sourcePath);
  const targetStem = target.stem.replace(EDITION_TAG, '').replace(/\s+/g, ' ').trim();
  const { base: targetBase } = splitReleaseTail(targetStem);
  const sourceStem = source.stem.replace(EDITION_TAG, '').replace(/\s+/g, ' ').trim();
  const { tail: sourceTail } = splitReleaseTail(sourceStem);
  const tag = `{edition-${cleanLabel}}`;
  const stem = [targetBase || targetStem, tag, sourceTail].filter(Boolean).join(' ');
  return stem + (source.ext || target.ext);
}
