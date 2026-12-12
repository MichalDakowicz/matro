const { canonicalHash, cleanMagnet, normalizeImdbId } = require('./release-discovery.cjs');
const { verifiedPackEpisodes } = require('./download-layout.cjs');
const { animeBatchRange } = require('./season-download.cjs');

const provider = 'The RarBg';
const origin = 'https://therarbg.com/';
const maxCandidates = 12;

function packTitle(name, season, episode, anime) {
  const tags = [...name.matchAll(/\b(?:S|Season[ ._-]+)(\d{1,2})(?=\b|E\d)/gi)];
  if (!tags.length) return anime && (animeBatchRange(name) || !Number(episode) && /\b(?:batch|complete)\b/i.test(name));
  if (tags.some(tag => Number(tag[1]) !== season)) return false;
  const tag = tags[0], tail = name.slice(tag.index + tag[0].length);
  if (/^[ ._]*[-~+&][ ._]*(?:S(?:eason[ ._-]+)?)?\d|\b(?:part|vol(?:ume)?|cour)[ ._-]*\d|\bcomplete[ ._-]+series\b/i.test(tail)) return false;
  if (Number(episode) > 0 || /^[ ._-]*E\d/i.test(tail)) {
    return /^[ ._-]*E\d{1,4}(?:[ ._]*[-~–][ ._]*(?:E)?\d{1,4}|[ ._-]*E\d{1,4})\b/i.test(tail);
  }
  return !/\b(?:episode|ep)[ ._-]*\d/i.test(tail);
}

function createRarbgCatalog({ request, json, url = origin }) {
  const base = new URL(url);
  const get = (url, signal) => request(url, { signal, headers: { Accept: 'application/json', 'User-Agent': 'Matro' } }).then(json);

  async function details(item, release, signal) {
    const url = new URL(item.url, base);
    if (url.origin !== base.origin || url.username || url.password || !url.pathname.startsWith(`/post-detail/${item.id}/`)) return false;
    url.search = '?format=json';
    const detail = await get(url, signal);
    if (detail?.eid !== item.id || canonicalHash(detail.info_hash) !== release.hash || !Array.isArray(detail.files) || detail.files.length > 10000) return false;
    try { verifiedPackEpisodes(detail.files, release); return true; }
    catch { return false; }
  }

  return {
    async seasonPacks(show, season, quality, expectedEpisodes, absoluteEpisodes) {
      const imdb = normalizeImdbId(show.imdb);
      if (!imdb || !expectedEpisodes.length) return { packs: [] };
      const candidates = new Map();
      const signal = AbortSignal.timeout(12000);
      for (let page = 1; page <= 3 && candidates.size < maxCandidates; page++) {
        const url = new URL('/api/v1/search/', base);
        url.search = new URLSearchParams({ imdb, season, sort: 'seeders', limit: 50, page, ...(quality ? { resolution: quality } : {}) });
        const data = await get(url, signal);
        if (!Array.isArray(data?.results)) throw new Error('Invalid season search response.');
        for (const item of data.results.slice(0, 50)) {
          if (!/^[a-z0-9]{1,20}$/i.test(item?.id) || typeof item.name !== 'string' || typeof item.url !== 'string'
            || normalizeImdbId(item.imdb) !== imdb || !packTitle(item.name.slice(0, 500), season, item.episode, !!absoluteEpisodes)) continue;
          const hash = canonicalHash(item.infoHash);
          const magnet = hash && cleanMagnet(item.magnet, hash)?.magnet;
          if (!magnet || candidates.has(hash)) continue;
          const release = { hash, magnet, title: show.title, year: show.year, kind: 'show', season, episode: 0,
            quality: typeof item.resolution === 'string' ? item.resolution.slice(0, 20) : '', expectedEpisodes, absoluteEpisodes };
          candidates.set(hash, { item, release });
          if (candidates.size === maxCandidates) break;
        }
        if (page >= Number(data.pages || 1)) break;
      }
      const packs = [], entries = [...candidates.values()];
      let failed = false;
      for (let offset = 0; offset < entries.length; offset += 4) {
        const checked = await Promise.allSettled(entries.slice(offset, offset + 4).map(async ({ item, release }) => {
          if (!await details(item, release, signal)) return null;
          const size = Number(item.size) || 0;
          return { release, hash: release.hash, title: item.name.slice(0, 500), season, quality: release.quality || 'Unknown',
            provider, seeds: Math.max(0, Number(item.seeders) || 0), size: size ? (size / 1073741824).toFixed(2) + ' GiB' : '',
            verified: true };
        }));
        for (const result of checked) {
          if (result.status === 'rejected') failed = true;
          else if (result.value) packs.push(result.value);
        }
      }
      return { packs, warning: failed ? 'Some file lists from The RarBg were unavailable.' : undefined };
    }
  };
}

module.exports = { createRarbgCatalog };
