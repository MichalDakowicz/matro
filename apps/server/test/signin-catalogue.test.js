const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpeg } = require('../../../packages/core/server/config');
const { createApp } = require('../../../packages/core/server');

const video = file => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1', '-pix_fmt', 'yuv420p', file]);
const poster = (file, color) => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=600x900`, '-frames:v', '1', file]);

test('the sign-in catalogue is public, holds only snapshot facts and posters, and can be turned off', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-signin-'));
  const media = path.join(root, 'media'), dataDir = path.join(root, 'data');
  const film = path.join(media, 'Movies', 'Harbour Lights'), show = path.join(media, 'Shows', 'Northbound'), bare = path.join(media, 'Movies', 'No Art');
  for (const dir of [film, path.join(show, 'Season 1'), bare]) await fs.mkdir(dir, { recursive: true });
  video(path.join(film, 'Harbour Lights.mp4'));
  poster(path.join(film, 'poster.jpg'), 'red');
  await fs.writeFile(path.join(film, 'movie.nfo'), `<movie><title>Harbour Lights</title><year>2021</year><plot>${'A quiet port town keeps a secret. '.repeat(20)}</plot></movie>`);
  for (const n of [1, 2]) video(path.join(show, 'Season 1', `Northbound.S01E0${n}.mp4`));
  poster(path.join(show, 'poster.jpg'), 'blue');
  video(path.join(bare, 'No Art.mp4'));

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
  async function call(who, method, url, body) {
    const res = await fetch(base + url, { method, headers: { 'x-matro': '1', ...(jar[who] ? { cookie: jar[who] } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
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
  assert.match(response.headers.get('cache-control'), /^public, max-age=\d+$/);
  // Titles without a poster are left out; every field is a public fact.
  assert.deepEqual(response.data.titles.map(title => title.title).sort(), ['Harbour Lights', 'Northbound']);
  for (const title of response.data.titles) {
    assert.deepEqual(Object.keys(title).sort(), ['episodes', 'id', 'kind', 'overview', 'poster', 'rating', 'runtime', 'seasons', 'title', 'year']);
    assert.match(title.poster, /^\/api\/public\/catalogue\/[a-f0-9]{16}\.jpg$/);
  }
  const text = JSON.stringify(response.data);
  for (const secret of [root, media, 'head', 'viewer', '.mp4']) assert.equal(text.includes(secret), false, secret);
  const movie = response.data.titles.find(title => title.kind === 'movie'), series = response.data.titles.find(title => title.kind === 'show');
  assert.equal(movie.year, 2021);
  assert.ok(movie.overview.length <= 281 && movie.overview.endsWith('…'));
  assert.deepEqual([series.seasons, series.episodes], [1, 2]);

  // Posters load without a session and are downscaled copies.
  const image = await call(null, 'GET', movie.poster);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.ok(image.data.length > 100 && image.data.length < (await fs.stat(path.join(film, 'poster.jpg'))).size);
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
  assert.equal((await call('admin', 'PUT', '/api/admin/signin-catalogue', { enabled: true })).status, 200);
  assert.equal((await call(null, 'GET', '/api/public/catalogue')).data.titles.length, 2);
  // On again: the same posters load again.
  assert.equal((await call(null, 'GET', movie.poster)).status, 200);
});
