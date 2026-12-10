const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const config = require('./config');

// The library wall on the sign-in page. Anyone can read it, so it is a prebuilt snapshot of public facts only
// (no paths, accounts or watch state) with its own small poster copies. Nothing here calls TMDB.
const LIMIT = 60, WIDTH = 240, OVERVIEW = 280;
const THUMB = /^[a-f0-9]{16}\.jpg$/;
const short = text => {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (text.length <= OVERVIEW) return text;
  const cut = text.slice(0, OVERVIEW), space = cut.lastIndexOf(' ');
  return `${(space > OVERVIEW * .6 ? cut.slice(0, space) : cut).replace(/[\s,.;:—-]+$/, '')}…`;
};
const number = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null);
const cancelled = () => Object.assign(new Error('cancelled'), { cancelled: true });

// `delay` waits for a burst of library changes to settle; `maxDelay` caps how long a steady stream can hold a rebuild back.
function createSigninCatalogue({ dataDir, catalog, tmdb, delay = 5000, maxDelay = 60_000 }) {
  const dir = path.join(dataDir, 'signin'), file = path.join(dir, 'catalogue.json'), settingsFile = path.join(dir, 'settings.json');
  // `keys` maps a served poster id to its title's library group (stable while metadata loads), never sent to clients,
  // so a removed title leaves the list at once.
  let titles = [], keys = new Map(), enabled = true, closed = false, generation = 0, stale = false;
  let timer, firstChange = 0, building = Promise.resolve(), settingsWrites = Promise.resolve();
  const abort = new AbortController();
  const ready = (async () => {
    try {
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (Array.isArray(saved.titles) && saved.keys && typeof saved.keys === 'object') { titles = saved.titles; keys = new Map(Object.entries(saved.keys)); }
    } catch { /* Built on the next library change. */ }
    // Only a missing file means the default. Anything unreadable after an opt-out fails closed.
    try {
      const value = JSON.parse(await fs.readFile(settingsFile, 'utf8'))?.enabled;
      if (typeof value !== 'boolean') throw new Error('enabled is not true or false');
      enabled = value;
    } catch (error) {
      if (error.code !== 'ENOENT') { enabled = false; console.warn(`sign-in catalogue settings unreadable, wall hidden: ${error.message}`); }
    }
  })();
  async function writeAtomic(target, data) {
    await fs.mkdir(dir, { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, data);
      await fs.rename(temporary, target);
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
  }
  const ffmpeg = args => new Promise((resolve, reject) => {
    execFile(config.ffmpeg, args, { encoding: 'buffer', maxBuffer: 8 * 1024 ** 2, timeout: 30000, windowsHide: true, signal: abort.signal }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
  async function thumbnail(source, target) {
    try { await fs.access(target); return true; } catch { /* Make it. */ }
    const jpeg = await ffmpeg(['-v', 'error', '-nostdin', '-i', source, '-frames:v', '1', '-vf', `scale='min(${WIDTH},iw)':-2`, '-q:v', '4', '-f', 'mjpeg', 'pipe:1']).catch(() => null);
    if (closed) throw cancelled();
    if (!jpeg?.length) return false;
    await writeAtomic(target, jpeg);
    return true;
  }
  async function build() {
    await ready;
    // Before cached metadata is read every title looks posterless; building then would empty the wall at each start.
    await tmdb.loaded?.catch(() => {});
    if (closed) return;
    const started = generation;
    const { groups } = catalog.read(), latest = group => Math.max(...group.items.map(item => item.added || 0));
    const picked = [], ids = new Map();
    for (const group of [...groups].sort((a, b) => latest(b) - latest(a))) {
      if (picked.length >= LIMIT) break;
      if (closed) return;
      const first = group.items[0], meta = group.metadata || {};
      if (!['movie', 'show'].includes(first.kind) || typeof meta.poster !== 'string') continue;
      const source = tmdb.artworkFile(path.basename(meta.poster));
      if (!source) continue;
      const id = createHash('sha256').update(path.basename(meta.poster)).digest('hex').slice(0, 16);
      if (ids.has(id) || !await thumbnail(source, path.join(dir, `${id}.jpg`))) continue;
      ids.set(id, group.groupKey);
      const show = first.kind === 'show', seasons = new Set(group.items.map(item => item.season).filter(season => season !== null && season !== undefined));
      picked.push({ id, title: String(meta.title || first.group || first.title).slice(0, 200), year: number(meta.year ?? first.year), kind: first.kind,
        runtime: show ? null : number(meta.runtime), seasons: show ? seasons.size || number(meta.seasonCount) : null, episodes: show ? group.items.length : null,
        rating: number(meta.rating), overview: short(meta.overview), poster: `/api/public/catalogue/${id}.jpg`,
        // Public ids for the card's links; the link's type follows the title's kind.
        tmdb: Number.isSafeInteger(meta.tmdbId) && meta.tmdbId > 0 ? meta.tmdbId : null, imdb: /^tt\d{5,12}$/.test(meta.imdbId || '') ? meta.imdbId : null });
    }
    // The library changed while this ran: the pending rebuild publishes instead, so a stale list never overwrites a newer one.
    if (closed || started !== generation) return;
    await writeAtomic(file, JSON.stringify({ built: Date.now(), titles: picked, keys: Object.fromEntries(ids) }));
    if (closed || started !== generation) return;
    titles = picked; keys = ids; stale = false;
    for (const name of await fs.readdir(dir).catch(() => [])) if (THUMB.test(name) && !ids.has(name.slice(0, 16))) await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
  function prune() {
    if (!stale) return;
    stale = false;
    try {
      const live = new Set(catalog.read().groups.map(group => group.groupKey));
      if ([...keys.values()].some(key => !live.has(key))) {
        keys = new Map([...keys].filter(([, key]) => live.has(key)));
        titles = titles.filter(title => keys.has(title.id));
      }
    } catch (error) { titles = []; keys = new Map(); console.warn('sign-in catalogue:', error.message); }
  }
  const rebuild = () => (building = building.then(build).catch(error => { if (!closed && !error.cancelled) console.warn('sign-in catalogue:', error.message); }));
  return {
    rebuild,
    // A library change: titles no longer in the library stop being served from the next request; the full rebuild follows
    // once changes settle. The catalog is read then, not here, so this never fills its cache ahead of other changes.
    changed() {
      if (closed) return;
      generation++;
      stale = true;
      const now = Date.now();
      if (!timer) firstChange = now;
      clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; rebuild(); }, Math.max(0, Math.min(delay, firstChange + maxDelay - now))).unref();
    },
    // Stops any ffmpeg run and resolves once nothing more will touch the data folder.
    async close() {
      closed = true; clearTimeout(timer); abort.abort();
      await Promise.all([building, settingsWrites]);
    },
    async list() { await ready; prune(); return enabled ? titles : []; },
    async poster(name) { await ready; prune(); return enabled && THUMB.test(name) && keys.has(name.slice(0, 16)) ? path.join(dir, name) : null; },
    async settings() { await ready; return { enabled, titles: titles.length }; },
    configure(value) {
      if (typeof value !== 'boolean') return Promise.reject(Object.assign(new Error('Send enabled as true or false.'), { status: 400 }));
      // One write at a time, in arrival order; the served state changes only after the file holds it.
      const write = settingsWrites.then(async () => {
        await ready;
        if (closed) throw Object.assign(new Error('The server is shutting down.'), { status: 503 });
        await writeAtomic(settingsFile, JSON.stringify({ enabled: value }));
        enabled = value;
        return { enabled, titles: titles.length };
      });
      settingsWrites = write.catch(() => {});
      return write;
    }
  };
}

module.exports = { createSigninCatalogue };
