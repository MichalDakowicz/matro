const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createApp } = require('../../../packages/core/server');

// Episode editions travel in their own field behind a feature flag, so a phone that predates them reads a show as it always did.
test('the library payload keeps episode editions out of editionGroup and advertises them as a feature', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-episode-editions-'));
  const show = path.join(root, 'media', 'Show', 'Season 1'), film = path.join(root, 'media', 'Film');
  await fs.mkdir(show, { recursive: true });
  await fs.mkdir(film, { recursive: true });
  for (const [dir, name] of [[show, 'Show.S01E01.mkv'], [show, 'Show.S01E01.Extended.mkv'], [show, 'Show.S01E02.mkv'], [film, 'Film (1999).mkv'], [film, 'Film (1999) Extended.mkv']]) await fs.writeFile(path.join(dir, name), name);
  const created = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} }, movieRequests: { env: {} } });
  const { app, server, db, library } = created;
  t.after(async () => {
    app.downloads.close(); app.closePlayback(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    while (library.state.probing) await new Promise(resolve => setTimeout(resolve, 20));
    db.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  await app.createUser('head', 'episode-editions-pass', 'admin');
  assert.equal((await library.addFolder(path.join(root, 'media'))).ok, true);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'x-matro': '1', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'head', password: 'episode-editions-pass' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const data = await (await fetch(base + '/api/library', { headers: { 'x-matro': '1', cookie } })).json();
  assert.equal(data.api, 3, 'phones that read api 3 keep working');
  assert.ok(data.features.includes('episodeEditions') && data.features.includes('editionPrefs'));
  const episodes = data.items.filter(item => item.kind === 'show'), films = data.items.filter(item => item.kind === 'movie');
  assert.ok(episodes.every(item => item.editionGroup === undefined), 'a show carries no editionGroup');
  assert.equal(episodes.filter(item => item.episodeEditionGroup).length, 2);
  assert.equal(new Set(episodes.filter(item => item.episodeEditionGroup).map(item => item.episodeEditionGroup)).size, 1);
  assert.ok(films.every(item => item.editionGroup && item.episodeEditionGroup === undefined));
});
