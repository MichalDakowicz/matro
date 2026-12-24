const test = require('node:test');
const assert = require('node:assert/strict');

const web = import('../apps/web/web/offline-store.js');
const ids = records => records.map(record => record.id);
const show = {
  items: [1, 2, 3].map(n => ({ id: `e${n}`, title: `e${n}`, kind: 'show', groupId: 'show', group: 'Show', season: 1, episode: n, size: 10 })),
  progress: {}, metadata: {},
};

async function setup() {
  const { createStore, memoryBackend } = await web;
  const backend = memoryBackend();
  return { backend, store: createStore(backend) };
}
/** A show that keeps two episodes ready, both queued as smart saves. */
async function smartQueue() {
  const context = await setup();
  await context.store.updateSmart({ key: 'show', rule: { keep: 2, removeWatched: false } });
  await context.store.reconcileSmart(show);
  return context;
}
const skipped = async store => Object.keys((await store.smartSettings()).skipped ?? {}).sort();

test('waiting saves list in queue order, ahead of finished saves with the newest first', async () => {
  const { backend, store } = await setup();
  for (const record of [
    { id: 'old', complete: true, savedAt: 1 }, { id: 'later', complete: false, queuedAt: 20, order: 0 },
    { id: 'second', complete: false, queuedAt: 10, order: 1, savedAt: 99 }, { id: 'new', complete: true, savedAt: 2 },
    { id: 'first', complete: false, queuedAt: 10, order: 0 },
  ]) await backend.set(`meta:${record.id}`, record);
  await store.enqueue([{ id: 'queued', title: 'Queued' }]);
  assert.deepEqual(ids(await store.list()), ['first', 'second', 'later', 'queued', 'new', 'old']);
});

test('web download rows overlay jobs in queue order and append jobs awaiting a stored row', async () => {
  const { offlineRows } = await import('../packages/core/client/offline-rows.js');
  const { store } = await setup();
  await store.enqueue([{ id: 'older', title: 'Older' }, { id: 'newer', title: 'Newer' }]);
  const job = { item: { id: 'newer' }, have: 5 }, jobOnly = { item: { id: 'newest' }, have: 0 };
  const rows = offlineRows(await store.list(), [jobOnly, job], job => job.item.id);
  assert.deepEqual(ids(rows), ['older', 'newer', 'newest']);
  assert.equal(rows[1].job, job);
  assert.equal(rows[2].record, undefined);
});

test('cancelling a smart batch keeps its episodes out until the show rule changes', async () => {
  const { store } = await smartQueue();
  await store.changeBatch('smart:show', 'cancel');
  assert.deepEqual(await skipped(store), ['e1', 'e2']);
  assert.deepEqual((await store.reconcileSmart(show)).records, []);

  await store.updateSmart({ capBytes: 1000 });
  assert.deepEqual(await skipped(store), ['e1', 'e2']);
  await store.updateSmart({ key: 'show', rule: { keep: 2, removeWatched: false } });
  assert.deepEqual(await skipped(store), ['e1', 'e2']);
  await store.updateSmart({ key: 'show', rule: { removeWatched: false, keep: 2 } });
  assert.deepEqual(await skipped(store), ['e1', 'e2']);
  await store.updateSmart({ key: 'show', rule: { keep: 3, removeWatched: false } });
  assert.deepEqual(await skipped(store), []);
  assert.deepEqual(ids((await store.reconcileSmart(show)).records), ['e1', 'e2', 'e3']);
});

test('removing a smart save skips it, and removing a manual save writes no skip', async () => {
  const { store } = await smartQueue();
  await store.remove('e1', { skip: true });
  assert.deepEqual(await skipped(store), ['e1']);
  assert.deepEqual((await store.reconcileSmart(show)).records, []);

  const manual = await setup();
  await manual.store.enqueue([{ id: 'movie', title: 'Movie' }]);
  await manual.store.remove('movie', { skip: true });
  assert.equal(await manual.backend.get('smart-settings'), undefined);
});

test('settings changes and removals made at the same moment lose neither cap nor skips', async () => {
  const { store } = await smartQueue();
  await Promise.all([store.remove('e1', { skip: true }), store.updateSmart({ capBytes: 100 }), store.remove('e2', { skip: true })]);
  const settings = await store.smartSettings();
  assert.deepEqual([settings.capBytes, Object.keys(settings.rules), await skipped(store)], [100, ['show'], ['e1', 'e2']]);
});

test('a smart save over the cap is marked capped without fetching', async () => {
  const { store } = await smartQueue();
  await store.updateSmart({ capBytes: 5 });
  const [record] = await store.list();
  const saved = await store.download({ id: record.id, requestId: record.requestId, size: 10, fetchRange: () => assert.fail('fetched') });
  assert.equal(saved.state, 'capped');
  assert.equal((await store.meta(record.id)).state, 'capped');
});

test('removing an unfinished save leaves a completed one alone', async () => {
  const { backend, store } = await setup();
  await backend.set('meta:done', { id: 'done', complete: true, chunks: 0 });
  await backend.set('meta:wait', { id: 'wait', complete: false, chunks: 0 });
  await store.remove('done', { unfinished: true });
  await store.remove('wait', { unfinished: true });
  assert.deepEqual(ids(await store.list()), ['done']);
});

// The real createOffline over a memory backend; `saved` records what reached the server, `error` is what it answers instead.
async function offlineCopy(subtitles, texts) {
  const { createOffline } = await import('../apps/web/web/offline.js');
  const { backend, store } = await setup();
  await backend.set('library', { items: [], progress: {}, preferences: { tracks: { show: { off: true } } } });
  await backend.set('meta:film', { id: 'film', complete: true, info: { subtitles }, subtitles: texts });
  const saved = [], server = { error: null, tries: 0 };
  const offline = createOffline({ id: 1, username: 'u', accountKey: 'k' }, { backend,
    sendSubtitle: async () => ({ subtitle: { id: 8 } }),
    saveTracks: async tracks => { server.tries++; if (server.error) throw server.error; saved.push(tracks); return true; } });
  return { backend, store, offline, saved, server, copy: async () => { const record = await store.meta('film'); return [record.info.subtitles.map(track => track.index), record.subtitles]; } };
}
const upload = (index, uploadId, more) => ({ index, language: 'en', title: 'Mine', uploaded: true, uploadId, ...more });
const queued = { index: -5, language: 'en', title: 'Mine', sidecar: true };

test('a subtitle deleted on the server leaves saved copies, and one still waiting to upload stays', async t => {
  const { backend, offline, copy } = await offlineCopy([{ index: 2, language: 'en' }, upload(100000007, 7), upload(100000009, 9), queued], { 2: 'embedded', 100000007: 'seven', 100000009: 'nine', '-5': 'waiting' });
  t.after(() => offline.shutdown());
  await backend.set('upload:-5', { id: 'film', queuedAt: 1 });
  await offline.keepUploads('film', [9]);
  assert.deepEqual(await copy(), [[2, 100000009, -5], { 2: 'embedded', 100000009: 'nine', '-5': 'waiting' }]);
  await offline.forgetUpload(9);
  assert.deepEqual(await copy(), [[2, -5], { 2: 'embedded', '-5': 'waiting' }]);
  await offline.discardSubtitle('upload:-5');
  assert.deepEqual(await copy(), [[2], { 2: 'embedded' }]);
});

test('a file added offline by 0.9.x stays in the copy until the server version is stored in it', async t => {
  const { store, offline, copy } = await offlineCopy([queued], { '-5': 'added offline' });
  t.after(() => offline.shutdown());
  // Someone else's file whose name only starts the same is not this one.
  await store.addSubtitle('film', 100000008, upload(100000008, 8, { title: 'Mine 2' }), 'another');
  await offline.keepUploads('film', [8]);
  assert.deepEqual(await copy(), [[-5, 100000008], { '-5': 'added offline', 100000008: 'another' }]);
  await store.addSubtitle('film', 100000009, upload(100000009, 9, { addedBy: 'other' }), 'same name');
  await offline.keepUploads('film', [9]);
  assert.deepEqual((await copy())[0], [-5, 100000009], 'another person used the same name');
  await store.addSubtitle('film', 100000008, upload(100000008, 8, { title: 'Mine (SDH)', addedBy: 'u' }), 'from the server');
  await offline.keepUploads('film', [8]);
  assert.deepEqual(await copy(), [[100000008], { 100000008: 'from the server' }]);
});

test('the choice of a queued file works offline and moves to the server id once uploaded', async t => {
  const { backend, offline, saved, server, copy } = await offlineCopy([queued], { '-5': 'mine' });
  t.after(() => offline.shutdown());
  await backend.set('upload:-5', { id: 'film', queuedAt: 1 });
  await offline.rememberPreferences({ tracks: { show: { added: { film: -5 } } } });
  // A library fetched before the upload says nothing about it.
  await backend.set('library', { items: [], progress: {}, preferences: {} });
  assert.deepEqual((await offline.library()).preferences.tracks.show.added, { film: -5 });
  server.error = new TypeError('Failed to fetch');
  await offline.flushSubtitles();
  assert.deepEqual(saved, []);
  assert.deepEqual((await offline.library()).preferences.tracks.show.added, { film: 8 }, 'the file arrived, its choice did not: not lost');
  assert.deepEqual(await copy(), [[100000008], { 100000008: 'mine' }]);
  server.error = null;
  await offline.sendPicks({ loading: true });
  assert.deepEqual(saved, [{ show: { added: { film: 8 } } }]);
});

test('another pick made while a file waits to upload is not overwritten by it', async t => {
  const { backend, offline, saved } = await offlineCopy([queued], { '-5': 'mine' });
  t.after(() => offline.shutdown());
  await backend.set('upload:-5', { id: 'film', queuedAt: 1 });
  await offline.rememberPreferences({ tracks: { show: { added: { film: -5 } } } });
  await offline.rememberPreferences({ tracks: { show: { off: true, added: { film: null } } } });
  await offline.flushSubtitles();
  await offline.sendPicks();
  assert.deepEqual(saved, [{ show: { off: true, added: { film: null } } }]);
});

test('a track picked offline holds over the server library until the server has it, the last pick of a title', async t => {
  const { offline, saved, server } = await offlineCopy([], {});
  t.after(() => offline.shutdown());
  const fromServer = { tracks: { show: { off: false, added: { film: 7 } } } };
  server.error = new TypeError('Failed to fetch');
  await offline.savePicks({ show: { off: false, added: { film: 9 } } });
  server.error = new Error('The server took too long to respond.');
  await offline.savePicks({ show: { off: true, added: { film: null } } });
  assert.deepEqual((await offline.withQueued(fromServer)).tracks.show, { off: true });
  server.error = null;
  const earlier = await offline.picks();
  await offline.sendPicks({ loading: true });
  assert.deepEqual(saved, [{ show: { off: true, added: { film: null } } }]);
  assert.deepEqual((await offline.withQueued(fromServer, earlier)).tracks.show, { off: true }, 'a library read just before the pick arrived');
  assert.deepEqual(await offline.withQueued(fromServer), fromServer);
});

test('a track pick the server refuses, or keeps failing on, is given up', async t => {
  const { offline, server } = await offlineCopy([], {});
  t.after(() => offline.shutdown());
  const { ApiError } = await import('../apps/web/web/http.js');
  for (const [status, tries] of [[400, 1], [500, 5]]) {
    Object.assign(server, { error: new ApiError(status, 'No'), tries: 0 });
    await offline.rememberPreferences({ tracks: { show: { off: true, added: { film: null } } } });
    for (let n = 0; n < 12; n++) await offline.sendPicks({ loading: true }).catch(() => {});
    assert.equal(server.tries, tries);
    assert.equal(await offline.picks(), undefined);
  }
});
