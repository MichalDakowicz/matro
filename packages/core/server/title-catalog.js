const { keyFor } = require('../desktop/metadata.cjs');
const { compareEditions, compareEpisodes } = require('../client/watch-progress.js');

const validId = id => Number.isSafeInteger(id) && id > 0 && id <= 999999999;
function parseTitleKey(key) {
  const match = /^(movie|tv):([1-9]\d{0,8})(?::s(0|[1-9]\d{0,9}))?$/.exec(key);
  if (!match || match[0] !== key) return null;
  const [, type, id, seasonText] = match, tmdbId = Number(id), season = seasonText === undefined ? null : Number(seasonText);
  if (!validId(tmdbId) || (season !== null && (type !== 'tv' || season > 2147483647))) return null;
  return { type, tmdbId, season, titleKey: `${type}:${tmdbId}` };
}

function matchedTitleKey(item, metadata) {
  const itemType = item.kind === 'show' ? 'tv' : 'movie';
  const match = metadata[keyFor(item)];
  // An NFO supplies an id without a type. The catalog supplies its type in that case.
  return validId(match?.tmdbId) && (!match.type || match.type === itemType) ? `${itemType}:${match.tmdbId}` : null;
}

function createTitleCatalog(db, tmdb) {
  const select = db.prepare(`SELECT i.id, i.path, i.kind, i.title, i.year, i.season, i.episode, i.added,
    i.group_id AS groupId, i.group_title AS 'group', i.edition_group AS editionGroup,
    i.edition_label AS editionLabel, i.season_group AS seasonGroup
    FROM active_items i JOIN active_folders f ON f.id = i.folder_id ORDER BY i.path, i.id`);
  let snapshot;
  return {
    invalidate() { snapshot = undefined; },
    read() {
      if (snapshot) return snapshot;
      const items = select.all(), metadata = tmdb.snapshot();
      const groups = new Map(), matches = new Map(), keysById = new Map();
      for (const item of items) {
        const groupKey = keyFor(item), match = matchedTitleKey(item, metadata), key = match || `local:${groupKey}`;
        if (!groups.has(groupKey)) groups.set(groupKey, { key, groupKey, items: [], metadata: metadata[groupKey] });
        groups.get(groupKey).items.push(item);
        keysById.set(item.id, key);
        if (match) {
          if (!matches.has(match)) matches.set(match, []);
          matches.get(match).push(item);
        }
      }
      for (const group of groups.values()) group.items.sort(group.items[0].kind === 'show' ? compareEpisodes : compareEditions);
      snapshot = { items, metadata, keysById, groups: [...groups.values()], matches };
      return snapshot;
    }
  };
}

module.exports = { createTitleCatalog, matchedTitleKey, parseTitleKey };
