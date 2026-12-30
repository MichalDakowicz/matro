const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { open } = require('../../../packages/core/server/db');
const { createApp } = require('../../../packages/core/server');
const { ffmpeg } = require('../../../packages/core/server/config');
const { idFor } = require('../../../packages/core/server/scan');

function makeVideo(file) {
  execFileSync(ffmpeg, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', file
  ]);
}

test('opening an existing database adds show_preludes in place and cascades on item delete', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-prelude-migration-'));
  let db;
  t.after(async () => {
    db?.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const database = path.join(root, 'matro.db');
  const legacy = new DatabaseSync(database);
  legacy.exec(`
    CREATE TABLE folders (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, added INTEGER NOT NULL);
    CREATE TABLE items (
      id TEXT PRIMARY KEY, folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE, path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL, group_id TEXT NOT NULL, group_title TEXT NOT NULL, year INTEGER,
      kind TEXT NOT NULL CHECK (kind IN ('movie', 'show')), season INTEGER, episode INTEGER,
      size INTEGER NOT NULL, mtime INTEGER NOT NULL, added INTEGER NOT NULL, duration REAL, probe TEXT
    );
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, hash TEXT, role TEXT, created INTEGER);
  `);
  legacy.prepare('INSERT INTO folders VALUES (1, ?, 1)').run(path.join(root, 'Media'));
  legacy.prepare(`INSERT INTO items (id, folder_id, path, title, group_id, group_title, kind, season, episode, size, mtime, added)
    VALUES ('ep1', 1, '/Media/Show/S01E01.mkv', 'Pilot', 'show-1', 'Show', 'show', 1, 1, 10, 1, 1)`).run();
  legacy.prepare(`INSERT INTO items (id, folder_id, path, title, group_id, group_title, kind, size, mtime, added)
    VALUES ('mov1', 1, '/Media/Prelude.mkv', 'Prelude', 'mov-1', 'Prelude', 'movie', 10, 1, 1)`).run();
  legacy.close();

  db = open(database);
  const columns = db.prepare('PRAGMA table_info(show_preludes)').all().map(c => c.name);
  assert.deepEqual(columns, ['group_id', 'item_id', 'created']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM items').get().n, 2);

  db.prepare('INSERT INTO show_preludes (group_id, item_id, created) VALUES (?, ?, ?)').run('show-1', 'mov1', 123);
  assert.equal(db.prepare('SELECT item_id FROM show_preludes WHERE group_id = ?').get('show-1').item_id, 'mov1');
  db.prepare('DELETE FROM items WHERE id = ?').run('mov1');
  assert.equal(db.prepare('SELECT item_id FROM show_preludes WHERE group_id = ?').get('show-1'), undefined);
});

test('server preludes enforce admin auth, validate targets, overlay library/info/progress and survive rescans', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-prelude-server-'));
  const media = path.join(root, 'media'), dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(media, 'Shows', 'Northbound', 'Season 2'), { recursive: true });
  await fs.mkdir(path.join(media, 'Shows', 'Seasonal', 'Season 2'), { recursive: true });
  await fs.mkdir(path.join(media, 'Shows', 'Seasonal', "Director's Cut"), { recursive: true });
  await fs.mkdir(path.join(media, 'Shows', 'Solo'), { recursive: true });
  await fs.mkdir(path.join(media, 'Shows', 'Other'), { recursive: true });
  await fs.mkdir(path.join(media, 'Movies', 'Film'), { recursive: true });
  await fs.mkdir(path.join(media, 'Movies', 'Cuts'), { recursive: true });

  const nb1 = path.join(media, 'Shows', 'Northbound', 'Season 2', 'Northbound.S02E01.mp4');
  const nb2 = path.join(media, 'Shows', 'Northbound', 'Season 2', 'Northbound.S02E02.mp4');
  const seasonal1 = path.join(media, 'Shows', 'Seasonal', 'Season 2', 'Seasonal.S02E01.mp4');
  const seasonalExtra = path.join(media, 'Shows', 'Seasonal', "Director's Cut", 'Alternate Cut.mp4');
  const solo1 = path.join(media, 'Shows', 'Solo', 'Solo.S01E01.mp4');
  const other1 = path.join(media, 'Shows', 'Other', 'Other.S01E01.mp4');
  const film = path.join(media, 'Movies', 'Film', 'Opening Short.mp4');
  const cutA = path.join(media, 'Movies', 'Cuts', 'Epic 1080p.mp4');
  const cutB = path.join(media, 'Movies', 'Cuts', 'Epic 2160p.mp4');
  makeVideo(nb1);
  for (const file of [nb2, seasonal1, seasonalExtra, solo1, other1, film, cutA, cutB]) await fs.copyFile(nb1, file);

  const created = createApp({ dataDir, tmdb: { env: {} }, movieRequests: { env: {} } });
  const { app, server, db, library } = created;
  t.after(async () => {
    app.downloads.close();
    app.closePlayback();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    while (library.state.probing) await new Promise(resolve => setTimeout(resolve, 20));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });

  await app.createUser('head', 'prelude-admin-pass', 'admin');
  await app.createUser('viewer', 'prelude-viewer-pass', 'viewer');
  const added = await library.addFolder(media);
  assert.equal(added.ok, true);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  async function call(who, method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: {
        'x-matro': '1',
        ...(who && jar[who] ? { cookie: jar[who] } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const set = res.headers.get('set-cookie');
    if (set && who) jar[who] = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  }

  assert.equal((await call('admin', 'POST', '/api/login', { username: 'head', password: 'prelude-admin-pass' })).status, 200);
  assert.equal((await call('viewer', 'POST', '/api/login', { username: 'viewer', password: 'prelude-viewer-pass' })).status, 200);

  const initial = (await call('admin', 'GET', '/api/library')).data;
  const nb = initial.items.find(i => i.id === idFor(nb1));
  const seasonal = initial.items.find(i => i.id === idFor(seasonal1));
  const extra = initial.items.find(i => i.id === idFor(seasonalExtra));
  const solo = initial.items.find(i => i.id === idFor(solo1));
  const other = initial.items.find(i => i.id === idFor(other1));
  const movie = initial.items.find(i => i.id === idFor(film));
  const edition = initial.items.find(i => i.id === idFor(cutA));
  assert.ok(nb && seasonal && extra && solo && other && movie && edition);
  assert.ok(edition.editionGroup);
  assert.equal(extra.seasonGroup, "Director's Cut");

  // Auth checks: unauthenticated -> 401, viewer -> 403.
  assert.equal((await call(null, 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: movie.id })).status, 401);
  assert.equal((await call('viewer', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: movie.id })).status, 403);
  assert.equal((await call('viewer', 'DELETE', `/api/admin/shows/${nb.groupId}/prelude`)).status, 403);

  // Validation checks: bad itemId, missing show/movie-as-show, missing item, sole episode of own or another show.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, {})).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/does-not-exist/prelude`, { itemId: movie.id })).status, 404);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${movie.groupId}/prelude`, { itemId: nb.id })).status, 404);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: 'no-such-item' })).status, 404);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${solo.groupId}/prelude`, { itemId: solo.id })).status, 400);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: solo.id })).status, 409);
  assert.equal((await call('admin', 'DELETE', '/api/admin/shows/does-not-exist/prelude')).status, 404);

  // Set movie as Northbound's prelude (whose first season is 2).
  const revBefore = initial.catalogRevision;
  const setRes = await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: movie.id });
  assert.equal(setRes.status, 200);
  assert.deepEqual(setRes.data, { groupId: nb.groupId, itemId: movie.id });

  // Library overlay for both admin and viewer: movie moves into Northbound as S2 E0 prelude and is not listed twice.
  for (const who of ['admin', 'viewer']) {
    const lib = (await call(who, 'GET', '/api/library')).data;
    if (who === 'admin') assert.notEqual(lib.catalogRevision, revBefore);
    const matches = lib.items.filter(i => i.id === movie.id);
    assert.equal(matches.length, 1);
    const prelude = matches[0];
    assert.equal(prelude.kind, 'show');
    assert.equal(prelude.groupId, nb.groupId);
    assert.equal(prelude.titlePath, nb.groupId);
    assert.equal(prelude.group, 'Northbound');
    assert.equal(prelude.season, 2);
    assert.equal(prelude.episode, 0);
    assert.equal(prelude.prelude, true);
  }

  // Single-item info also overlays prelude metadata, and direct stream still works on the prelude item id.
  const infoRes = await call('viewer', 'GET', `/api/items/${movie.id}/info`);
  assert.equal(infoRes.status, 200);
  assert.equal(infoRes.data.kind, 'show');
  assert.equal(infoRes.data.groupId, nb.groupId);
  assert.equal(infoRes.data.groupTitle, 'Northbound');
  assert.equal(infoRes.data.season, 2);
  assert.equal(infoRes.data.episode, 0);
  assert.equal(infoRes.data.prelude, true);
  const direct = await call('viewer', 'GET', `/api/items/${movie.id}/direct`);
  assert.equal(direct.status, 200);

  // Another show cannot steal an item that is already an active prelude.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${other.groupId}/prelude`, { itemId: movie.id })).status, 409);

  // Watch progress and Continue-watching dismissal treat the prelude as a sibling of its show.
  assert.equal((await call('viewer', 'PUT', '/api/state', {
    progress: { [movie.id]: { position: 1, duration: 2, updated: Date.now() }, [nb.id]: { position: 1, duration: 2, updated: Date.now() } }
  })).status, 200);
  const dismissed = await call('viewer', 'PATCH', `/api/items/${movie.id}/progress`, { dismiss: true });
  assert.equal(dismissed.status, 200);
  assert.equal(dismissed.data.progress[movie.id].hidden, true);
  assert.equal(dismissed.data.progress[nb.id].hidden, true);

  // Rescan preserves the prelude.
  assert.equal((await call('admin', 'POST', '/api/admin/rescan')).status, 200);
  const afterRescan = (await call('admin', 'GET', '/api/library')).data.items.find(i => i.id === movie.id);
  assert.equal(afterRescan.prelude, true);
  assert.equal(afterRescan.groupId, nb.groupId);

  // Picking one edition of a multi-edition movie clears editionGroup/editionLabel while overlaid.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: edition.id })).status, 200);
  const afterEdition = (await call('admin', 'GET', '/api/library')).data;
  const overlaidEdition = afterEdition.items.find(i => i.id === edition.id);
  assert.equal(overlaidEdition.prelude, true);
  assert.equal(overlaidEdition.editionGroup, undefined);
  assert.equal(overlaidEdition.editionLabel, undefined);
  const restoredMovie = afterEdition.items.find(i => i.id === movie.id);
  assert.equal(restoredMovie.kind, 'movie');
  assert.equal(restoredMovie.prelude, undefined);

  // Picking an episode from the same multi-episode show works as long as another episode remains.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: idFor(nb2) })).status, 200);
  const sameShowPrelude = (await call('admin', 'GET', '/api/library')).data.items.find(i => i.id === idFor(nb2));
  assert.equal(sameShowPrelude.prelude, true);
  assert.equal(sameShowPrelude.episode, 0);

  // Clearing the prelude restores regular episode numbering.
  const delRes = await call('admin', 'DELETE', `/api/admin/shows/${nb.groupId}/prelude`);
  assert.equal(delRes.status, 200);
  const cleared = (await call('admin', 'GET', '/api/library')).data.items.find(i => i.id === idFor(nb2));
  assert.equal(cleared.prelude, undefined);
  assert.equal(cleared.episode, 2);

  // Another show can pick one episode of a multi-episode show, but not leave it with none.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${other.groupId}/prelude`, { itemId: idFor(nb2) })).status, 200);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${solo.groupId}/prelude`, { itemId: nb.id })).status, 409);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${other.groupId}/prelude`, { itemId: nb.id })).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/admin/shows/${other.groupId}/prelude`)).status, 200);

  // Picking a prelude for a show with a season-group folder still uses the first regular season, and picking a season-group item strips seasonGroup.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${seasonal.groupId}/prelude`, { itemId: movie.id })).status, 200);
  const seasonalMovie = (await call('admin', 'GET', '/api/library')).data.items.find(i => i.id === movie.id);
  assert.equal(seasonalMovie.season, 2);
  assert.equal((await call('viewer', 'GET', `/api/items/${movie.id}/info`)).data.season, 2);
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${seasonal.groupId}/prelude`, { itemId: extra.id })).status, 200);
  const afterSeasonal = (await call('admin', 'GET', '/api/library')).data.items.find(i => i.id === extra.id);
  assert.equal(afterSeasonal.prelude, true);
  assert.equal(afterSeasonal.season, 2);
  assert.equal(afterSeasonal.seasonGroup, undefined);
  assert.equal((await call('viewer', 'GET', `/api/items/${extra.id}/info`)).data.season, 2);
  assert.equal((await call('admin', 'DELETE', `/api/admin/shows/${seasonal.groupId}/prelude`)).status, 200);

  // Soft-removing a prelude item removes it from the library and leaves no stale prelude on the show.
  assert.equal((await call('admin', 'PUT', `/api/admin/shows/${nb.groupId}/prelude`, { itemId: movie.id })).status, 200);
  await fs.unlink(film);
  assert.equal((await call('admin', 'POST', '/api/admin/rescan')).status, 200);
  const afterRemove = (await call('viewer', 'GET', '/api/library')).data;
  assert.equal(afterRemove.items.find(i => i.id === movie.id), undefined);
  assert.equal(afterRemove.items.some(i => i.groupId === nb.groupId && i.prelude), false);
  assert.equal(afterRemove.items.filter(i => i.groupId === nb.groupId).length, 2);
  assert.equal((await call('viewer', 'GET', `/api/items/${movie.id}/info`)).status, 404);
});
