const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const config = require('./config');
const { run } = require('./media');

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

function createSigninCatalogue({ dataDir, catalog, tmdb, delay = 5000 }) {
  const dir = path.join(dataDir, 'signin'), file = path.join(dir, 'catalogue.json'), settingsFile = path.join(dir, 'settings.json');
  let titles = [], enabled = true, timer, closed = false, building = Promise.resolve();
  const ready = (async () => {
    try { titles = JSON.parse(await fs.readFile(file, 'utf8')).titles || []; } catch { /* Built on the next library change. */ }
    try { enabled = JSON.parse(await fs.readFile(settingsFile, 'utf8')).enabled !== false; } catch { /* On by default. */ }
  })();
  async function writeAtomic(target, data) {
    await fs.mkdir(dir, { recursive: true });
    const temporary = `${target}.${process.pid}.tmp`;
    await fs.writeFile(temporary, data);
    await fs.rename(temporary, target);
  }
  async function thumbnail(source, target) {
    try { await fs.access(target); return true; } catch { /* Make it. */ }
    const jpeg = await run(config.ffmpeg, ['-v', 'error', '-nostdin', '-i', source, '-frames:v', '1', '-vf', `scale='min(${WIDTH},iw)':-2`, '-q:v', '4', '-f', 'mjpeg', 'pipe:1'], { encoding: 'buffer' }).catch(() => null);
    if (!jpeg?.length) return false;
    await writeAtomic(target, jpeg);
    return true;
  }
  async function build() {
    await ready;
    const { groups } = catalog.read(), latest = group => Math.max(...group.items.map(item => item.added || 0));
    const picked = [], seen = new Set();
    for (const group of [...groups].sort((a, b) => latest(b) - latest(a))) {
      if (picked.length >= LIMIT || closed) break;
      const first = group.items[0], meta = group.metadata || {};
      if (!['movie', 'show'].includes(first.kind) || typeof meta.poster !== 'string') continue;
      const source = tmdb.artworkFile(path.basename(meta.poster));
      if (!source) continue;
      const id = createHash('sha256').update(path.basename(meta.poster)).digest('hex').slice(0, 16);
      if (seen.has(id) || !await thumbnail(source, path.join(dir, `${id}.jpg`))) continue;
      seen.add(id);
      const show = first.kind === 'show', seasons = new Set(group.items.map(item => item.season).filter(season => season !== null && season !== undefined));
      picked.push({ id, title: String(meta.title || first.group || first.title).slice(0, 200), year: number(meta.year ?? first.year), kind: first.kind,
        runtime: show ? null : number(meta.runtime), seasons: show ? seasons.size || number(meta.seasonCount) : null, episodes: show ? group.items.length : null,
        rating: number(meta.rating), overview: short(meta.overview), poster: `/api/public/catalogue/${id}.jpg` });
    }
    if (closed) return;
    await writeAtomic(file, JSON.stringify({ built: Date.now(), titles: picked }));
    titles = picked;
    for (const name of await fs.readdir(dir).catch(() => [])) if (THUMB.test(name) && !seen.has(name.slice(0, 16))) await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
  }
  const rebuild = () => (building = building.then(build).catch(error => { if (!closed) console.warn('sign-in catalogue:', error.message); }));
  return {
    rebuild,
    changed() {
      clearTimeout(timer);
      if (!closed) timer = setTimeout(rebuild, delay).unref();
    },
    close() { closed = true; clearTimeout(timer); },
    async list() { await ready; return enabled ? titles : []; },
    async poster(name) { await ready; return enabled && THUMB.test(name) && titles.some(title => title.id === name.slice(0, 16)) ? path.join(dir, name) : null; },
    async settings() { await ready; return { enabled, titles: titles.length }; },
    async configure(value) {
      if (typeof value !== 'boolean') throw Object.assign(new Error('Send enabled as true or false.'), { status: 400 });
      await ready;
      await writeAtomic(settingsFile, JSON.stringify({ enabled: value }));
      enabled = value;
      return { enabled, titles: titles.length };
    }
  };
}

module.exports = { createSigninCatalogue };
