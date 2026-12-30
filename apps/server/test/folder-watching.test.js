const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../../../packages/core/server');

async function fixture(t, options) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'matro-watch-'));
  const { app, server, db, library } = createApp({
    dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} }, ...options
  });
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(async () => {
    if (server.listening) await stop();
    db.close();
    // Closing the server does not wait for ffprobe, which on Windows keeps the new file busy until it exits.
    await fs.promises.rm(root, { force: true, recursive: true, maxRetries: 20, retryDelay: 100 });
  });
  const media = path.join(root, 'media');
  await fs.promises.mkdir(media);
  return { app, server, db, library, root, media, stop };
}

async function until(check, description, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  assert.fail(description);
}

test('file changes update the client catalog revision and admin folder edits update watches', { timeout: 30000 }, async t => {
  const active = new Map(), nativeWatch = fs.watch;
  t.mock.method(fs, 'watch', (folder, options, listener) => {
    const handle = nativeWatch(folder, options, listener);
    active.set(folder, handle);
    handle.once('close', () => active.delete(folder));
    return handle;
  });

  const { app, server, library, root, media, stop } = await fixture(t, { watchDelay: 50 });
  await library.addFolder(media);
  const admin = app.auth.create(await app.createUser('head', 'test passphrase', 'admin'));
  const viewer = app.auth.create(await app.createUser('viewer', 'test passphrase', 'viewer'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (token, method, url, data) => {
    const res = await fetch(base + url, {
      method, headers: { authorization: `Bearer ${token}`, 'x-matro': '1', 'content-type': 'application/json' },
      body: JSON.stringify(data)
    });
    assert.ok(res.ok, `${method} ${url} returned ${res.status}`);
    return res.status === 204 ? undefined : res.json();
  };
  await until(() => active.has(media), 'The registered root should be watched at startup.');

  const added = path.join(root, 'added');
  await fs.promises.mkdir(added);
  const { id } = await request(admin, 'POST', '/api/admin/folders', { path: added });
  const handle = await until(() => active.get(added), 'The new root should be watched.');
  const before = await request(viewer, 'GET', '/api/library/revision');
  await fs.promises.writeFile(path.join(added, 'New film.mkv'), 'movie');
  await until(async () => {
    const next = await request(viewer, 'GET', '/api/library/revision');
    return next.catalogRevision !== before.catalogRevision && !next.scanStatus.scanning;
  }, 'The viewer should see a completed scan and a new catalog revision.', 22000);
  const refreshed = await request(viewer, 'GET', '/api/library');
  assert.deepEqual(refreshed.items.map(item => item.title), ['New film']);

  const removedWatch = once(handle, 'close');
  await request(admin, 'DELETE', `/api/admin/folders/${id}`);
  await removedWatch;
  assert.deepEqual([...active.keys()], [media]);
  const finalWatch = once(active.get(media), 'close');
  await stop();
  await finalWatch;
  assert.equal(active.size, 0);
});

test('disabling library watching skips subscriptions and keeps manual rescans', async t => {
  const watch = t.mock.method(fs, 'watch');
  const { server, library, root, media } = await fixture(t, { watchLibrary: false });
  await library.addFolder(media);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const added = path.join(root, 'added');
  await fs.promises.mkdir(added);
  await library.addFolder(added);
  await fs.promises.writeFile(path.join(media, 'New film.mkv'), 'movie');
  assert.equal(library.folders().find(folder => folder.path === media).items, 0);
  assert.equal(watch.mock.callCount(), 0);

  const { results } = await library.rescanAll();
  assert.equal(results.find(row => row.folder === media).items, 1);
});

test('the periodic rescan also watches folders registered outside the running app', async t => {
  const { createLibrary } = require('../../../packages/core/server/library');
  const watch = t.mock.method(fs, 'watch');
  const interval = t.mock.method(global, 'setInterval');
  const { server, db, library, media } = await fixture(t);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  await createLibrary(db, { autoProbe: false }).addFolder(media);
  assert.equal(watch.mock.callCount(), 0);
  const periodic = interval.mock.calls.find(call => call.arguments[1] === 30 * 60_000);
  periodic.arguments[0]();
  await until(() => watch.mock.calls.some(call => call.arguments[0] === media), 'The periodic scan should attach the new watch.');
  await library.rescanAll();
});
