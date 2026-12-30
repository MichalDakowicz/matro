const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpeg } = require('../../../packages/core/server/config');
const { createApp } = require('../../../packages/core/server');
const { createSigninCatalogue } = require('../../../packages/core/server/signin-catalogue');
const { sendBytes } = require('../../../packages/core/server/http');

const video = file => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
const poster = (file, color) => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=600x900`, '-frames:v', '1', file]);

test('the sign-in catalogue is public, holds only snapshot facts and posters, and can be turned off', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-signin-'));
  const media = path.join(root, 'media'), dataDir = path.join(root, 'data');
  const film = path.join(media, 'Movies', 'Harbour Lights'), show = path.join(media, 'Shows', 'Northbound'), bare = path.join(media, 'Movies', 'No Art');
  for (const dir of [film, path.join(show, 'Season 1'), bare]) await fs.mkdir(dir, { recursive: true });
  const clip = path.join(film, 'Harbour Lights.mp4');
  video(clip);
  poster(path.join(film, 'poster.jpg'), 'red');
  await fs.writeFile(path.join(film, 'movie.nfo'), `<movie><title>Harbour Lights</title><year>2021</year><tmdbid>603</tmdbid><plot>${'A quiet port town keeps a secret. '.repeat(20)}</plot></movie>`);
  for (const n of [1, 2]) await fs.copyFile(clip, path.join(show, 'Season 1', `Northbound.S01E0${n}.mp4`));
  poster(path.join(show, 'poster.jpg'), 'blue');
  await fs.copyFile(clip, path.join(bare, 'No Art.mp4'));

  const { app, server, db, library } = createApp({ dataDir, tmdb: { env: {} }, movieRequests: { env: {} } });
  t.after(async () => {
    app.downloads.close(); app.closePlayback?.();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    while (library.state.probing) await new Promise(resolve => setTimeout(resolve, 20));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  await app.createUser('head', 'signin-admin-pass', 'admin');
  await app.createUser('viewer', 'signin-viewer-pass', 'viewer');
  await library.addFolder(media);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`, jar = {};
  async function call(who, method, url, body, headers = {}) {
    const res = await fetch(base + url, { method, headers: { 'x-matro': '1', ...(jar[who] ? { cookie: jar[who] } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  }

  let titles = [];
  for (let i = 0; i < 200 && titles.length < 2; i++) {
    await app.signinCatalogue.rebuild();
    titles = (await call(null, 'GET', '/api/public/catalogue')).data.titles;
    if (titles.length < 2) await new Promise(resolve => setTimeout(resolve, 50));
  }
  const response = await call(null, 'GET', '/api/public/catalogue');
  assert.equal(response.status, 200);
  // Never cached, so an opt-out or a removed title is gone on the next request.
  assert.equal(response.headers.get('cache-control'), 'no-store');
  // Titles without a poster are left out; every field is a public fact.
  assert.deepEqual(response.data.titles.map(title => title.title).sort(), ['Harbour Lights', 'Northbound']);
  for (const title of response.data.titles) {
    assert.deepEqual(Object.keys(title).sort(), ['episodes', 'id', 'imdb', 'kind', 'overview', 'poster', 'rating', 'runtime', 'seasons', 'title', 'tmdb', 'year']);
    assert.match(title.poster, /^\/api\/public\/catalogue\/[a-f0-9]{16}\.jpg$/);
  }
  const text = JSON.stringify(response.data);
  for (const secret of [root, media, 'head', 'viewer', '.mp4']) assert.equal(text.includes(secret), false, secret);
  const movie = response.data.titles.find(title => title.kind === 'movie'), series = response.data.titles.find(title => title.kind === 'show');
  assert.equal(movie.year, 2021);
  assert.deepEqual([movie.tmdb, movie.imdb, series.tmdb, series.imdb], [603, null, null, null]);
  assert.ok(movie.overview.length <= 281 && movie.overview.endsWith('…'));
  assert.deepEqual([series.seasons, series.episodes], [1, 2]);

  // Posters load without a session and are downscaled copies.
  const image = await call(null, 'GET', movie.poster);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.equal(image.headers.get('cache-control'), 'no-store');
  assert.ok(image.data.length > 100 && image.data.length < (await fs.stat(path.join(film, 'poster.jpg'))).size);
  for (const range of ['bogus', 'bytes=-', `bytes=${image.data.length}-`]) {
    const invalid = await call(null, 'GET', movie.poster, null, { range });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('cache-control'), 'no-store');
    assert.equal(invalid.headers.get('content-range'), `bytes */${image.data.length}`);
  }
  const partial = await call(null, 'GET', movie.poster, null, { range: 'bytes=0-9' });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('cache-control'), 'no-store');
  // Only snapshot posters: not the art store, not other names, not path tricks.
  const art = (await fs.readdir(path.join(dataDir, 'tmdb', 'artwork'))).find(name => name.endsWith('.jpg'));
  assert.ok(art);
  for (const name of [art, 'catalogue.json', 'settings.json', '0123456789abcdef.jpg', '..%2Fcatalogue.json']) assert.equal((await call(null, 'GET', `/api/public/catalogue/${name}`)).status, 404, name);
  assert.equal((await call(null, 'GET', `/api/artwork/${art}`)).status, 401);

  // The setting is the head account's alone; off empties the list and refuses the posters.
  assert.equal((await call('viewer', 'POST', '/api/login', { username: 'viewer', password: 'signin-viewer-pass' })).status, 200);
  assert.equal((await call('viewer', 'PUT', '/api/admin/signin-catalogue', { enabled: false })).status, 403);
  assert.equal((await call(null, 'PUT', '/api/admin/signin-catalogue', { enabled: false })).status, 401);
  assert.equal((await call('admin', 'POST', '/api/login', { username: 'head', password: 'signin-admin-pass' })).status, 200);
  assert.deepEqual((await call('admin', 'GET', '/api/admin/signin-catalogue')).data, { enabled: true, titles: 2 });
  assert.equal((await call('admin', 'PUT', '/api/admin/signin-catalogue', { enabled: 'no' })).status, 400);
  assert.deepEqual((await call('admin', 'PUT', '/api/admin/signin-catalogue', { enabled: false })).data, { enabled: false, titles: 2 });
  assert.deepEqual((await call(null, 'GET', '/api/public/catalogue')).data, { titles: [] });
  assert.equal((await call(null, 'GET', movie.poster)).status, 404);
  assert.equal((await call(null, 'GET', movie.poster)).headers.get('cache-control'), 'no-store');
  assert.equal((await call('admin', 'PUT', '/api/admin/signin-catalogue', { enabled: true })).status, 200);
  assert.equal((await call(null, 'GET', '/api/public/catalogue')).data.titles.length, 2);
  // On again: the same posters load again.
  assert.equal((await call(null, 'GET', movie.poster)).status, 200);
});

// A stand-in library: titles with a real poster file, so the snapshot can be built without a scan.
async function standIn(t, names) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-signin-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  const art = path.join(root, 'art');
  await fs.mkdir(art);
  const group = (name, index) => ({ key: `local:${name}`, groupKey: name, items: [{ kind: 'movie', group: name, year: 2000 + index, added: index }], metadata: { title: name, poster: `artwork/${name}.jpg` } });
  if (names.length) {
    const first = path.join(art, `${names[0]}.jpg`);
    poster(first, 'green');
    for (const name of names.slice(1)) await fs.copyFile(first, path.join(art, `${name}.jpg`));
  }
  const library = { groups: names.map(group), onRead: null };
  const catalog = { read() { library.onRead?.(); return { groups: library.groups }; } };
  const tmdb = { artworkFile: name => path.join(art, name) };
  return { dataDir: path.join(root, 'data'), library, catalog, tmdb, group };
}

test('an unreadable sign-in setting hides the wall; only a missing one means on', async t => {
  const { dataDir, catalog, tmdb } = await standIn(t, []);
  const settings = path.join(dataDir, 'signin', 'settings.json');
  assert.equal((await createSigninCatalogue({ dataDir, catalog, tmdb }).settings()).enabled, true);
  await fs.mkdir(path.dirname(settings), { recursive: true });
  const warnings = [];
  t.mock.method(console, 'warn', message => warnings.push(message));
  for (const content of ['{"enabled":fal', '{"enabled":"yes"}', 'null', '[]']) {
    await fs.writeFile(settings, content);
    assert.equal((await createSigninCatalogue({ dataDir, catalog, tmdb }).settings()).enabled, false, content);
  }
  assert.equal(warnings.length, 4);
  await fs.rm(settings); await fs.mkdir(settings); // A folder where the file should be cannot be read either.
  assert.equal((await createSigninCatalogue({ dataDir, catalog, tmdb }).settings()).enabled, false);
});

test('concurrent setting changes apply in order and leave no temporary files', async t => {
  const { dataDir, catalog, tmdb } = await standIn(t, []);
  const wall = createSigninCatalogue({ dataDir, catalog, tmdb });
  const results = await Promise.all([false, true, false, true, false].map(value => wall.configure(value)));
  assert.deepEqual(results.map(result => result.enabled), [false, true, false, true, false]);
  assert.equal((await wall.settings()).enabled, false);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dataDir, 'signin', 'settings.json'), 'utf8')), { enabled: false });
  assert.deepEqual((await fs.readdir(path.join(dataDir, 'signin'))).filter(name => name.endsWith('.tmp')), []);
  await assert.rejects(wall.configure('off'), { status: 400 });
  assert.equal((await createSigninCatalogue({ dataDir, catalog, tmdb }).settings()).enabled, false);
});

test('a build overtaken by a library change never publishes, and removed titles leave at once', async t => {
  const { dataDir, library, catalog, tmdb, group } = await standIn(t, ['Alpha', 'Beta', 'Gamma']);
  const wall = createSigninCatalogue({ dataDir, catalog, tmdb, delay: 10 });
  t.after(() => wall.close());
  // The library changes while the first build reads it: that build is dropped and the pending rebuild publishes.
  library.onRead = () => { library.onRead = null; library.groups = library.groups.slice(0, 2); wall.changed(); };
  await wall.rebuild();
  assert.deepEqual(await wall.list(), []);
  await new Promise(resolve => setTimeout(resolve, 50));
  await wall.rebuild();
  assert.deepEqual((await wall.list()).map(title => title.title).sort(), ['Alpha', 'Beta']);
  const beta = (await wall.list()).find(title => title.title === 'Beta');
  assert.ok(await wall.poster(`${beta.id}.jpg`));
  // A removed folder: Beta stops being served before any rebuild runs.
  library.groups = [group('Alpha', 0)];
  wall.changed();
  assert.deepEqual((await wall.list()).map(title => title.title), ['Alpha']);
  assert.equal(await wall.poster(`${beta.id}.jpg`), null);
  // A steady stream of changes still rebuilds by the maximum delay.
  const busy = createSigninCatalogue({ dataDir, catalog, tmdb, delay: 1000, maxDelay: 60 });
  t.after(() => busy.close());
  const until = Date.now() + 400;
  while (Date.now() < until) { busy.changed(); await new Promise(resolve => setTimeout(resolve, 20)); }
  await busy.rebuild();
  assert.deepEqual((await busy.list()).map(title => title.title), ['Alpha']);
});

test('closing stops a build before it writes', async t => {
  const { dataDir, catalog, tmdb } = await standIn(t, ['Alpha', 'Beta']);
  // The build is held where it looks for the first thumbnail, so close() lands inside it on any machine.
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const access = fs.access;
  t.mock.method(fs, 'access', async (...args) => {
    started.resolve(); await release.promise;
    return access(...args);
  });
  const wall = createSigninCatalogue({ dataDir, catalog, tmdb });
  const running = wall.rebuild();
  await started.promise;
  const closing = wall.close();
  release.resolve();
  await Promise.all([closing, running]);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'signin')).catch(() => []), []);
  assert.deepEqual(await wall.list(), []);
});

test('five changes during a blocked build cancel old thumbnails and publish one follow-up', async t => {
  const { dataDir, library, catalog, tmdb } = await standIn(t, ['Old first', 'Old second', 'Current']);
  const [old, next, current] = library.groups;
  library.groups = [old, next];
  const lookedUp = [], originalArtworkFile = tmdb.artworkFile;
  tmdb.artworkFile = name => { lookedUp.push(name); return originalArtworkFile(name); };
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const access = fs.access;
  t.mock.method(fs, 'access', async (...args) => {
    if (lookedUp.length === 1) { started.resolve(); await release.promise; }
    return access(...args);
  });
  let publications = 0;
  const rename = fs.rename;
  t.mock.method(fs, 'rename', (source, target) => {
    if (path.basename(target) === 'catalogue.json') publications++;
    return rename(source, target);
  });
  const wall = createSigninCatalogue({ dataDir, catalog, tmdb, delay: 0 });
  t.after(() => wall.close());
  const running = wall.rebuild();
  await started.promise;
  try {
    library.groups = [current];
    for (let i = 0; i < 5; i++) {
      wall.changed();
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(publications, 0);
  } finally { release.resolve(); }
  await running;
  assert.deepEqual(lookedUp, ['Old second.jpg', 'Current.jpg']);
  assert.equal(publications, 1);
  assert.deepEqual((await wall.list()).map(row => row.title), ['Current']);
  assert.equal((await fs.readdir(path.join(dataDir, 'signin'))).length, 2);
});

test('startup checks cached posters and title facts against loaded library metadata', async t => {
  const options = await standIn(t, ['Removed', 'New poster', 'Updated']);
  const initial = createSigninCatalogue(options);
  await initial.rebuild();
  const original = Object.fromEntries((await initial.list()).map(row => [row.title, row]));
  await initial.close();
  const metadata = Promise.withResolvers(), cached = Promise.withResolvers();
  const readFile = fs.readFile;
  t.mock.method(fs, 'readFile', async (file, ...args) => {
    const data = await readFile(file, ...args);
    if (path.basename(file) === 'catalogue.json') cached.resolve();
    return data;
  });
  const wall = createSigninCatalogue({ ...options, tmdb: { ...options.tmdb, loaded: metadata.promise } });
  t.after(() => wall.close());
  const listing = wall.list();
  await cached.promise;
  await new Promise(resolve => setImmediate(resolve));
  const [removed, newPoster, updated] = options.library.groups;
  options.library.groups = [newPoster, updated];
  newPoster.metadata.poster = 'artwork/replacement.jpg';
  Object.assign(updated.metadata, { title: 'Current title', overview: 'Current overview', year: 2025, tmdbId: 123 });
  metadata.resolve();
  assert.deepEqual(await listing, [{ ...original.Updated, title: 'Current title', overview: 'Current overview', year: 2025, tmdb: 123 }]);
  for (const title of [removed, newPoster]) assert.equal(await wall.poster(`${original[title.groupKey].id}.jpg`), null);
});

test('cached rows must be valid and public responses expose only allowed fields', async t => {
  const options = await standIn(t, ['Valid', 'Mismatch', 'Malformed']);
  const initial = createSigninCatalogue(options);
  await initial.rebuild();
  const original = await initial.list();
  await initial.close();
  const file = path.join(options.dataDir, 'signin', 'catalogue.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const rows = Object.fromEntries(saved.titles.map(row => [row.title, row]));
  rows.Valid.internalPath = options.dataDir;
  rows.Mismatch.poster = rows.Valid.poster;
  rows.Malformed.rating = '8.5';
  saved.titles.push(null, { id: '0000000000000000' }, { ...rows.Valid });
  await fs.writeFile(file, JSON.stringify(saved));
  const wall = createSigninCatalogue(options);
  t.after(() => wall.close());
  const valid = original.find(row => row.title === 'Valid');
  assert.deepEqual(await wall.list(), [valid]);
  assert.ok(await wall.poster(`${valid.id}.jpg`));
  for (const title of ['Mismatch', 'Malformed']) assert.equal(await wall.poster(`${rows[title].id}.jpg`), null);
});

test('empty and HEAD range responses preserve the supplied cache policy', async () => {
  for (const [method, bytes, range, status] of [
    ['GET', '', undefined, 200],
    ['GET', '', 'bytes=0-', 416],
    ['HEAD', 'poster', undefined, 200],
    ['HEAD', 'poster', 'bytes=0-1', 206]
  ]) {
    const res = {
      writeHead(code, headers) { assert.equal(code, status); assert.equal(headers['Cache-Control'], 'private, no-store'); return this; },
      end(body) { assert.equal(body, undefined); }
    };
    await sendBytes({ method, headers: { range } }, res, Buffer.from(bytes), 'image/jpeg', { 'Cache-Control': 'private, no-store' });
  }
});
