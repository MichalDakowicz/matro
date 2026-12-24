// Shared TMDB matcher; credentials stay in the host process.
// VITE_-prefixed names the desktop's .env uses). Without them the server works exactly as before, on generated covers.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const vendor = require('../desktop/metadata.cjs');

// A tiny KEY=VALUE reader so a developer's .env next to the project works; real environment variables win.
function loadEnv(files) {
  const env = {};
  for (const file of files) {
    let text; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/); if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); }
  }
  return { ...env, ...process.env };
}

// What the matcher needs to know about a title, in the desktop's item shape.
const asItem = row => ({ folderId: row.folder_id, id: row.id, kind: row.kind, group: row.group_title, year: row.year, groupId: row.group_id, root: row.root, path: row.path, season: row.season, editionGroup: row.edition_group });
const keyOf = vendor.keyFor;

function createTmdb(db, { dataDir = config.dataDir, fetchImpl = fetch, onLocalChange, onUpdate, env = loadEnv([path.join(dataDir, '.env'), path.join(__dirname, '../../../apps/server/.env'), path.join(__dirname, '../../../.env')]) } = {}) {
  const auth = vendor && vendor.credentials(env);
  const rows = db.prepare('SELECT i.id, i.folder_id, i.kind, i.group_id, i.group_title, i.year, i.path, i.season, i.edition_group, f.path AS root FROM active_items i JOIN folders f ON f.id = i.folder_id');
  const items = () => rows.all().map(asItem);
  function matchingItems(key) {
    const matching = items().filter(item => keyOf(item) === key);
    if (!matching.length) throw Object.assign(new Error('That title is no longer in the library.'), { status: 404 });
    return matching;
  }
  const dir = path.join(dataDir, 'tmdb');
  fs.mkdirSync(dir, { recursive: true });
  const meta = vendor.createMetadata({ dir, auth, onUpdate, fetch: (url, options) => fetchImpl(url, { signal: AbortSignal.timeout(20000), ...options }) });
  if (onUpdate) void meta.loaded.then(() => onUpdate(), () => {});
  const preview = meta.preview;
  // With a folder id only that folder's titles are read again (an id with no titles left just drops their local data).
  async function refreshLocal(folderId) {
    const current = items(), scoped = folderId !== undefined;
    const changed = await meta.syncLocal(scoped ? current.filter(item => item.folderId === folderId) : current, scoped ? current : undefined);
    await meta.sync(current);
    return changed;
  }
  // The first library load starts the full read of local art and NFO files without waiting for it,
  // so a slow disk cannot hold up the catalog. Clients refetch when `onLocalChange` bumps the revision.
  let firstRead;
  // Download matches share the image cache, but are not part of viewers' library metadata.
  const snapshot = () => Object.fromEntries(Object.entries(meta?.snapshot() || {}).filter(([key]) => !key.startsWith('download:')));
  const recommendationCache = new Map();
  function recommendations(type, id) {
    const key = `${type}:${id}`, now = Date.now(), existing = recommendationCache.get(key);
    if (existing && existing.expires > now) return existing.task;
    const task = meta.recommendations(type, id).catch(error => {
      if (recommendationCache.get(key)?.task === task) recommendationCache.delete(key);
      throw error;
    });
    recommendationCache.delete(key);
    recommendationCache.set(key, { task, expires: now + 24 * 60 * 60_000 });
    if (recommendationCache.size > 1024) recommendationCache.delete(recommendationCache.keys().next().value);
    return task;
  }
  return {
    enabled: meta.enabled,
    loaded: meta.loaded,
    refreshLocal,
    snapshot,
    metadataOf: row => snapshot()[keyOf(asItem(row))],
    async preview(request) {
      const { enabled, results } = await preview(request);
      return { enabled, results: results.map(({ key, metadata }) => {
        if (!metadata) return { key, metadata };
        const artwork = { poster: metadata.poster ? `/api/${metadata.poster}` : null };
        if (metadata.backdrop) artwork.backdrop = `/api/${metadata.backdrop}`;
        return { key, metadata: { ...metadata, ...artwork } };
      }) };
    },
    async downloadArtwork(downloads) {
      if (!meta.enabled) return downloads;
      const titles = downloads.map(item => {
        const title = item.title || vendor.cleanQuery(item.name || ''), year = item.year || vendor.yearOf(item.name || '');
        const kind = item.kind === 'show' || (!item.kind && /\bS\d{1,2}(?:E\d{1,3})?\b|\b\d{1,2}x\d{2}\b/i.test(item.name || '')) ? 'show' : 'movie';
        const id = `download:${kind}:${title}:${year || ''}`;
        return { id, groupId: id, group: title + (year ? ` (${year})` : ''), kind, path: '', season: null };
      });
      await meta.sync(titles); // Matching is queued; download polling picks up newly cached images.
      const cached = meta.snapshot();
      return downloads.map((item, index) => {
        const match = cached[titles[index].id], banner = match?.backdrop || match?.poster;
        return { ...item, banner: banner ? `/api/${banner}` : null };
      });
    },
    sync: () => {
      firstRead ||= refreshLocal().then(changed => { if (changed) onLocalChange?.(); }, () => { firstRead = undefined; });
      void firstRead.then(() => meta.sync(items())).catch(() => {});
    },
    artworkFile: name => meta?.artworkFile(name) || null,
    search: (kind, query, year) => meta.enabled ? meta.search(kind, query, year) : Promise.reject(new Error('TMDB is not configured on this server.')),
    recommendations,
    async assign(key, tmdbId) {
      if (!meta.enabled) throw new Error('TMDB is not configured on this server.');
      await meta.assign(matchingItems(key), tmdbId ?? null);
      return snapshot();
    },
    async setLanguage(key, language) {
      if (!meta.enabled) throw new Error('TMDB is not configured on this server.');
      await meta.setLanguage(matchingItems(key), language);
      return snapshot();
    }
  };
}
module.exports = { createTmdb, loadEnv };
