const { createHash } = require('node:crypto');
const config = require('./config');
const { continueWatching, isCompleted, watchHistory } = require('../client/watch-progress.js');
const { cleanQuery } = require('../desktop/metadata.cjs');
const { parseTitleKey } = require('./title-catalog');
const { modelSuggestions } = require('./watch-suggestions-model');

const cacheMs = 30 * 60_000;
const maxOwned = 60;
const maxDiscover = 20;
const score = (seed, key) => createHash('sha256').update(`${seed}/${key}`).digest().readUInt32BE();
const simpleTitle = title => cleanQuery(title).toLowerCase();
const summary = (item, metadata) => ({ title: String(metadata?.title || item.group || item.title).slice(0, 180),
  year: Number(metadata?.year || item.year) || null, overview: metadata?.overview?.slice(0, 150), genres: metadata?.genres?.slice(0, 4) });

function makeOwned(catalog, state, watchlist, exclude, seed) {
  const continuation = new Map(continueWatching(catalog.groups.map(group => group.items), state.progress)
    .map((item, index) => [item.id, index]));
  const candidates = [];
  for (const { key, groupKey, items, metadata } of catalog.groups) {
    if (exclude.has(key)) continue;
    // A movie is one title even if another edition remains unwatched.
    if (items[0].kind === 'movie' && items.some(item => isCompleted(state.progress[item.id]))) continue;
    const next = items.find(item => continuation.has(item.id));
    const item = next || items.find(item => !isCompleted(state.progress[item.id]));
    if (!item) continue;
    const listed = watchlist.has(key) || watchlist.has(groupKey);
    const preference = next ? 'continue' : listed ? 'watchlist' : undefined;
    candidates.push({ key, itemId: item.id, ...summary(item, metadata), rating: state.ratings[key]?.value,
      preference, rank: next ? 0 : listed ? 1 : 2, order: next ? continuation.get(next.id) : score(seed, key) });
  }
  candidates.sort((a, b) => a.rank - b.rank || a.order - b.order || a.itemId.localeCompare(b.itemId));
  const unique = new Map();
  for (const item of candidates) if (!unique.has(item.key)) unique.set(item.key, item);
  return [...unique.values()].slice(0, maxOwned);
}

async function makeDiscover(tmdb, catalog, seeds, remote, exclude) {
  if (!tmdb.enabled || !seeds.length) return [];
  const lists = await Promise.all(seeds.map(({ type, tmdbId }) => tmdb.recommendations(type, tmdbId).catch(() => [])));
  const unmatched = new Map();
  for (const group of catalog.groups) {
    if (!group.key.startsWith('local:')) continue;
    const { title, year } = summary(group.items[0], group.metadata), name = simpleTitle(title);
    if (!unmatched.has(name)) unmatched.set(name, []);
    unmatched.get(name).push({ year, type: group.items[0].kind === 'show' ? 'tv' : 'movie' });
  }
  const found = new Map();
  for (const results of lists) {
    for (const item of results.slice(0, 12)) {
      if (catalog.matches.has(item.key) || exclude.has(item.key) || remote[item.key]?.watched) continue;
      const { type } = parseTitleKey(item.key);
      if (unmatched.get(simpleTitle(item.title))?.some(owned => owned.type === type && (!owned.year || !item.year || owned.year === item.year))) continue;
      const previous = found.get(item.key);
      if (previous) previous.count++;
      else found.set(item.key, { ...item, count: 1 });
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count).slice(0, maxDiscover);
}

function fallbackSuggestions(owned, discover) {
  return {
    picks: owned.slice(0, 3).map(item => ({ ...item, reason: item.preference === 'continue' ? 'Continue watching.' :
      item.preference === 'watchlist' ? 'On your watchlist.' : 'Unfinished in your library.' })),
    discover: discover.slice(0, 2).map(item => ({ ...item, reason: 'TMDB recommends it based on your recent viewing and ratings.' })),
    source: 'fallback'
  };
}

function createWhatToWatch({ tmdb, catalog, userState, mnemo, titleLists }, {
  url = config.ollamaUrl, model = config.ollamaModel, fetchImpl = fetch, timeoutMs = 15_000
} = {}) {
  const cache = new Map();
  async function generate(userId, snapshot, exclude, now) {
    const state = userState.read(userId), remote = mnemo.remoteItems(userId);
    const watchlist = Object.keys(remote).filter(key => remote[key].in_watchlist);
    const topRated = Object.entries(remote).filter(([, item]) => item.rating >= 4)
      .sort(([, a], [, b]) => b.rating - a.rating).slice(0, 15).map(([key, item]) => ({ key, rating: item.rating }));
    const ratings = Object.entries(state.ratings).filter(([, rating]) => rating.value !== null)
      .sort(([, a], [, b]) => b.updated - a.updated).slice(0, 40).map(([key, rating]) => ({ key, rating: rating.value }));
    const history = watchHistory(snapshot.items, state.progress, { limit: 40 }).map(({ item, entry }) => {
      const key = snapshot.keysById.get(item.id);
      return { key, title: summary(item, snapshot.metadata[item.kind === 'show' ? item.groupId : item.editionGroup || item.id]).title,
        completed: isCompleted(entry), rating: state.ratings[key]?.value };
    });
    const watched = history.filter(item => item.completed).map(item => item.key);
    const highlyRated = ratings.filter(item => item.rating >= 4).sort((a, b) => b.rating - a.rating).concat(topRated)
      .flatMap(item => parseTitleKey(item.key)?.titleKey ?? []);
    const seeds = [...new Set([...watched.filter(key => parseTitleKey(key)).slice(0, 3), ...highlyRated, ...watched, ...history.map(item => item.key)])]
      .map(parseTitleKey).filter(Boolean).slice(0, 6);
    const watchLater = titleLists.read(userId).find(list => list.id === 'watch-later')?.titles ?? [];
    const owned = makeOwned(snapshot, state, new Set([...watchlist, ...watchLater]), exclude, `${userId}/${Math.floor(now / cacheMs)}`);
    const discover = await makeDiscover(tmdb, snapshot, seeds, remote, exclude);
    let result;
    if (url && (owned.length || discover.length)) {
      try {
        result = await modelSuggestions({ url, model, fetchImpl, timeoutMs }, owned, discover,
          { history, ratings, topRated, watchlist: watchlist.slice(0, 30) });
      } catch { /* The same candidate set can be ranked without the model. */ }
    }
    result ||= fallbackSuggestions(owned, discover);
    return {
      source: result.source,
      picks: result.picks.map(({ key, itemId, title, year, reason }) => ({ key, itemId, title, year, reason })),
      discover: result.discover.map(({ key, title, year, reason }) => ({ key, title, year, reason }))
    };
  }
  return async function whatToWatch(user, excluded) {
    await tmdb.loaded;
    const snapshot = catalog.read(), linkedAt = mnemo.linkedAt(user.id), now = Date.now(), exclude = new Set(excluded);
    const cacheKey = JSON.stringify([...exclude].sort());
    for (const [id, entries] of cache) {
      for (const [key, entry] of entries) if (now >= entry.expires) entries.delete(key);
      if (!entries.size) cache.delete(id);
    }
    let entries = cache.get(user.id);
    if (!entries) cache.set(user.id, entries = new Map());
    let entry = entries.get(cacheKey);
    if (entry?.snapshot !== snapshot || entry.linkedAt !== linkedAt) {
      entry = { snapshot, linkedAt, expires: now + cacheMs, task: generate(user.id, snapshot, exclude, now) };
      entries.set(cacheKey, entry);
      if (entries.size > 8) entries.delete(entries.keys().next().value);
    }
    const result = await entry.task;
    return { ...result, canSearchDownloads: user.role === 'admin', canRequest: user.role === 'viewer' };
  };
}

module.exports = { createWhatToWatch };
