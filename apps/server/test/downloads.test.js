const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../../packages/core/server');
const { createDownloads } = require('../../../packages/core/server/downloads');

test('host downloads enforce roles, protect credentials and prepare without deleting files', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-downloads-'));
  const media = path.join(root, 'library'), dataDir = path.join(root, 'data');
  fs.mkdirSync(media);
  const calls = [], hash = 'a'.repeat(40);
  let torrent = null, files = [{ index: 0, name: 'Example.mkv', size: 100, priority: 1 }];
  const reply = value => new Response(typeof value === 'string' ? value : JSON.stringify(value));
  async function mock(url, options = {}) {
    const pathname = new URL(url).pathname, route = pathname.split('/api/v2/')[1], body = options.body;
    calls.push({ route, body: body?.toString() });
    if (pathname === '/catalog/list_movies.json') return reply({ status: 'ok', data: { movie_count: 1, movies: [{ id: 1, title: 'Example', year: 2024, torrents: [{ hash, quality: '1080p', seeds: 23 }] }] } });
    if (pathname === '/prowlarr/api/v1/search') return reply([{ title: 'Example.2024.1080p', protocol: 'torrent', indexerId: 7, guid: 'example', seeders: 12, downloadUrl: 'http://127.0.0.1/prowlarr/7/download?link=fixture&file=example.torrent' }]);
    if (pathname === '/prowlarr/7/download') return new Response(null, { status: 302, headers: { location: `magnet:?xt=urn:btih:${hash}` } });
    if (route === 'auth/login') return new Response('Ok.', { headers: { 'set-cookie': 'SID=mock' } });
    if (route === 'app/version') return reply('v5.1.4');
    if (route === 'torrents/add') { torrent = { hash, tags: body.get('tags'), save_path: body.get('savepath'), progress: 0, state: 'stoppedDL' }; return reply('Ok.'); }
    if (route === 'torrents/info') return reply(torrent ? [torrent] : []);
    if (route === 'torrents/files') return reply(files);
    if (route === 'torrents/renameFile') files[0].name = body.get('newPath');
    if (route === 'torrents/setLocation') torrent.save_path = body.get('location');
    if (route === 'torrents/start') torrent.state = 'downloading';
    if (route === 'torrents/delete') torrent = null;
    return reply('');
  }
  const created = createApp({ dataDir, downloads: { fetch: mock, catalog: 'http://127.0.0.1/catalog/', prowlarr: { url: 'http://127.0.0.1/prowlarr/', key: 'fixture-prowlarr-key' }, hostConfig: { url: 'http://127.0.0.1:8080', movieRoot: path.join(media, 'Movies'), showRoot: path.join(media, 'Shows') } }, tmdb: { env: {} } });
  const { app, server, db, library } = created;
  t.after(async () => {
    app.downloads.close();
    await new Promise(resolve => server.close(resolve));
    while (library.state.probing) await new Promise(resolve => setTimeout(resolve, 20));
    db.close(); fs.rmSync(root, { recursive: true, force: true });
  });
  await library.addFolder(media);
  await app.createUser('head', 'head password', 'admin');
  await app.createUser('viewer', 'viewer password', 'viewer');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (cookie, route, body) => {
    const res = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-matro': '1', cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const head = (await request('', '/api/login', { username: 'head', password: 'head password' })).cookie;
  const viewer = (await request('', '/api/login', { username: 'viewer', password: 'viewer password' })).cookie;
  const api = '/api/admin/downloads/';
  for (const [route, body] of [['config'], ['list'], ['jobs'], ['configure', {}], ['add', {}], ['remove', {}], ['retry', {}], ['search', {}], ['series-search', {}], ['series-releases', {}], ['discover', {}], ['preview', {}]]) {
    assert.equal((await request('', api + route, body)).status, 401);
    assert.equal((await request(viewer, api + route, body)).status, 403);
  }
  const discovered = await request(head, api + 'discover', { kind: 'movie' });
  assert.equal(discovered.status, 200);
  assert.equal(discovered.body.result.results[0].seeds, 23);
  assert.ok(discovered.body.result.results[0].selectionId);
  assert.ok(!JSON.stringify(discovered.body).includes('http://127.0.0.1'));
  const hashless = discovered.body.result.results.find(item => item.hash === null);
  assert.ok(hashless?.selectionId);
  assert.deepEqual((await request(head, api + 'preview', { titles: [{ key: 'example', title: 'Example', kind: 'movie' }] })).body.result,
    { enabled: false, results: [{ key: 'example', metadata: null }] });
  const storage = { movieRoot: path.join(media, 'Movies'), showRoot: path.join(media, 'Shows') };
  const settings = { target: 'server', url: 'http://127.0.0.1:8080', username: 'test', password: 'private-test-password', storage };
  assert.equal((await request(head, api + 'configure', { ...settings, target: 'local' })).status, 400);
  // Browser-supplied addresses and paths cannot override the server destination.
  assert.equal((await request(head, api + 'configure', { ...settings, url: 'http://invalid.example', storage: { ...storage, movieRoot: root } })).status, 200);
  const saved = await request(head, api + 'configure', { username: settings.username, password: settings.password });
  assert.equal(saved.body.result.server.url, settings.url + '/');
  assert.equal(saved.body.result.server.storage.movieRoot, storage.movieRoot);
  assert.equal(saved.body.result.server.storage.showRoot, storage.showRoot);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.result.server.passwordSaved, true);
  assert.ok(!JSON.stringify(saved.body).includes(settings.password));
  assert.ok(!fs.readFileSync(path.join(dataDir, 'downloads.json'), 'utf8').includes(settings.password));
  // The seeding choice reaches the stored settings: set, kept when left out, and cleared back to asking.
  for (const [seeding, stored] of [['yes', true], [undefined, true], ['ask', null]]) {
    assert.equal((await request(head, api + 'configure', { username: settings.username, password: '', seeding })).body.result.seeding, stored);
  }
  // Anything else is refused before qBittorrent is contacted.
  const before = calls.length;
  for (const seeding of ['maybe', true, null, '']) assert.equal((await request(head, api + 'configure', { username: settings.username, password: '', seeding })).status, 400);
  assert.equal(calls.length, before);
  const reopened = createDownloads({ dataDir, library, tmdb: app.tmdb, fetch: mock, hostConfig: { url: settings.url, ...storage } });
  await reopened.configure({ ...settings, password: '' }); reopened.close();
  const legacy = await request(head, api + 'add', { target: 'server', magnet: `magnet:?xt=urn:btih:${hash}`, title: 'Example', kind: 'movie', seed: false });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.result.hash, undefined);
  const selection = { target: 'server', selectionId: hashless.selectionId, seed: false };
  assert.deepEqual((await request(head, api + 'add', selection)).body.result, { duplicate: true, hash });
  for (let i = 0; i < 5; i++) await app.downloads.process();
  assert.equal((await request(head, api + 'jobs')).body.result[0].phase, 'ready');
  assert.ok(calls.some(c => c.route === 'torrents/start'));
  assert.equal((await request('', '/api/library/revision')).status, 401);
  const initial = (await request(viewer, '/api/library')).body;
  const finished = path.join(storage.movieRoot, files[0].name);
  fs.mkdirSync(path.dirname(finished), { recursive: true });
  fs.writeFileSync(finished, 'mock transfer contents');
  await library.rescanAll();
  assert.equal((await request(viewer, '/api/library')).body.items.length, 0);
  assert.equal((await request(viewer, '/api/library/revision')).body.catalogRevision, initial.catalogRevision);
  torrent.progress = 1; torrent.state = 'stoppedUP';
  await app.downloads.process();
  const next = (await request(viewer, '/api/library')).body;
  assert.deepEqual(next.items.map(item => item.group), ['Example']);
  assert.notEqual(next.catalogRevision, initial.catalogRevision);
  assert.equal((await request(viewer, '/api/library/revision')).body.catalogRevision, next.catalogRevision);
  assert.equal((await request(head, api + 'jobs')).body.result[0].phase, 'complete');
  const kept = path.join(media, 'keep.txt'); fs.writeFileSync(kept, 'keep');
  assert.equal((await request(head, api + 'remove', { target: 'server', hash })).status, 200);
  assert.equal(fs.readFileSync(kept, 'utf8'), 'keep');
  assert.ok(calls.some(c => c.route === 'torrents/delete' && c.body.includes('deleteFiles=false')));
  assert.deepEqual((await request(head, api + 'jobs')).body.result, []);
  const selected = await request(head, api + 'add', selection);
  assert.equal(selected.status, 200);
  assert.equal(selected.body.result.hash, hash);
  assert.equal(selected.body.result.preparing, true);
});

test('Docker path mappings check existing files through the library mount', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-path-map-'));
  let checked = false;
  const downloads = createDownloads({ dataDir: path.join(root, 'data'), library: { folders: () => [{ path: root }] }, tmdb: {}, pathMap: { '/host/movies': root }, hostConfig: { movieRoot: '/host/movies', showRoot: '/host/movies/Shows' }, fetch: async url => {
    checked = true; return new URL(url).pathname.endsWith('/auth/login') ? new Response('Ok.', { headers: { 'set-cookie': 'SID=test' } }) : new Response('v5.1.4');
  } });
  try {
    await downloads.configure({ target: 'server', url: 'http://localhost:8080', storage: { movieRoot: '/host/movies', showRoot: '/host/movies/Shows' } });
    assert.equal(checked, true);
  } finally { downloads.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('season packs are verified before selection and again before server downloads start', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-season-packs-'));
  const showRoot = path.join(root, 'Shows');
  const imdb = 'tt0903747', torrents = new Map(), submitted = new Map(), inspections = [];
  const hash = id => id.repeat(40);
  const files = Array.from({ length: 7 }, (_, index) => ({ index, name: `Example.S01E0${index + 1}.mkv`, size: 100, priority: 1 }));
  const pack = (id, name, seeders, episode) => ({
    id, name, imdb, infoHash: hash(id), magnet: `magnet:?xt=urn:btih:${hash(id)}&tr=udp://tracker.example/announce`,
    url: `https://therarbg.com/post-detail/${id}/example/`, seeders, episode, resolution: '1080p'
  });
  const downloads = createDownloads({
    dataDir: path.join(root, 'data'), library: { folders: () => [{ path: root }] }, imdb: false,
    hostConfig: { movieRoot: path.join(root, 'Movies'), showRoot },
    fetch: async (url, options) => {
      const { pathname, searchParams, hostname } = url;
      if (pathname === '/search/shows') return Response.json([{ show: { id: 169, name: 'Example', externals: { imdb } } }]);
      if (pathname === '/shows/169/episodes') return Response.json(files.map((_, index) => ({ season: 1, number: index + 1 })));
      if (pathname === '/api/v1/search/') {
        assert.equal(hostname, 'therarbg.com'); assert.equal(searchParams.get('imdb'), imdb);
        assert.equal(searchParams.get('season'), '1'); assert.equal(searchParams.get('sort'), 'seeders');
        return Response.json({ results: [
          pack('c', 'Example S01E07', 150, 7), pack('d', 'Example S01-S05', 140), pack('e', 'Example S01 Complete', 100),
          pack('b', 'Example S01E01-07', 20, 1), pack('a', 'Example S01 Complete', 40)
        ] });
      }
      if (pathname.startsWith('/post-detail/')) {
        const id = pathname.split('/')[2];
        assert.equal(searchParams.get('format'), 'json'); inspections.push(id);
        return Response.json({ eid: id, info_hash: hash(id).toUpperCase(), files: id === 'e' ? files.slice(1) : files });
      }
      if (pathname.endsWith('/auth/login')) return new Response('Ok.', { headers: { 'set-cookie': 'SID=mock' } });
      if (pathname.endsWith('/app/version')) return new Response('v5.1.4');
      if (pathname.endsWith('/torrents/info')) {
        const item = torrents.get(searchParams.get('hashes'));
        return Response.json(item ? [item] : []);
      }
      if (pathname.endsWith('/torrents/add')) {
        const form = options.body, id = new URL(form.get('urls')).searchParams.get('xt').split(':').at(-1);
        submitted.set(id, form);
        torrents.set(id, { hash: id, tags: form.get('tags'), save_path: form.get('savepath'), state: 'stoppedDL', progress: 0,
          files: structuredClone(id === hash('b') ? files.slice(1) : files) });
        return new Response('Ok.');
      }
      if (pathname.endsWith('/torrents/files')) return Response.json(torrents.get(searchParams.get('hash')).files);
      if (pathname.endsWith('/torrents/stop')) return new Response('');
      const form = options.body, torrent = torrents.get(form?.get('hashes') || form?.get('hash'));
      if (pathname.endsWith('/torrents/renameFile')) torrent.files.find(file => file.name === form.get('oldPath')).name = form.get('newPath');
      else if (pathname.endsWith('/torrents/setLocation')) torrent.save_path = form.get('location');
      else if (pathname.endsWith('/torrents/start')) torrent.state = 'downloading';
      else assert.fail(`Unexpected request ${pathname}`);
      return new Response('');
    }
  });
  t.after(async () => { await downloads.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await downloads.seriesSearch({ query: 'Example' });
  const season = await downloads.seriesReleases({ id: '169', season: 1, seasonDownload: true });
  assert.deepEqual(inspections.sort(), ['a', 'b', 'e']);
  assert.deepEqual(season.packs.map(item => [item.hash, item.verified, item.seeds]), [[hash('a'), true, 40], [hash('b'), true, 20]]);
  assert.equal(submitted.size, 0);
  await downloads.configure({ username: 'test', seeding: 'no' });
  for (const pack of season.packs) {
    const result = await downloads.add({ target: 'server', seasonPackId: pack.packId });
    const form = submitted.get(pack.hash);
    assert.equal(result.hash, pack.hash);
    assert.ok(form.get('urls').includes('tracker.example'));
    assert.ok(form.get('savepath').startsWith(path.join(showRoot, '.matro-pending')));
    assert.equal(form.get('stopCondition'), 'MetadataReceived');
  }
  for (let i = 0; i < 5; i++) await downloads.process();
  const [good, incomplete] = await downloads.jobs('server');
  assert.equal(good.phase, 'ready');
  assert.equal(torrents.get(good.hash).save_path, showRoot);
  assert.equal(torrents.get(good.hash).files[6].name, 'Example/S01/S01E07 Example [1080p].mkv');
  assert.equal(incomplete.phase, 'error');
  assert.match(incomplete.error, /missing episodes/);
  assert.equal(torrents.get(incomplete.hash).state, 'stoppedDL');
});

test('movie search responds without waiting for TMDB', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-search-art-'));
  const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
  const catalog = async () => json({ status: 'ok', data: { movie_count: 1, movies: [{ id: 1, title: 'Example', year: 2024, torrents: [] }] } });
  let tmdbCalls = 0;
  const tmdbFetch = () => { tmdbCalls++; return new Promise(() => {}); };
  const { app, server, db, library } = createApp({ dataDir: root, downloads: { fetch: catalog, catalog: 'http://127.0.0.1/catalog/' }, tmdb: { env: { TMDB_API_KEY: 'test-key' }, fetchImpl: tmdbFetch } });
  t.after(async () => { app.downloads.close(); await new Promise(resolve => server.close(resolve)); while (library.state.probing) await new Promise(resolve => setTimeout(resolve, 20)); db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await app.createUser('head', 'head password', 'admin');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body, cookie = '', signal) => fetch(base + route, { method: 'POST', headers: { 'x-matro': '1', cookie, 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const login = await post('/api/login', { username: 'head', password: 'head password' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await post('/api/admin/downloads/search', { query: 'Example' }, cookie, AbortSignal.timeout(2000));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result.movies[0].title, 'Example');
  assert.equal(tmdbCalls, 0);
});
