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

test('a deleted subtitle leaves the saved copy, also one first added offline, and the rest stay', async () => {
  const { store, backend } = await setup();
  const added = (index, uploadId) => ({ index, language: 'en', uploaded: true, uploadId });
  await backend.set('meta:film', { id: 'film', complete: true, info: { subtitles: [{ index: 2, language: 'en' }, added(100000007, 7), { index: -5, language: 'en', sidecar: true }] },
    subtitles: { 2: 'embedded', 100000007: 'deleted', '-5': 'added offline' } });
  await store.uploadedSubtitle('film', -5, 8);
  await store.dropSubtitles('film', track => track.uploadId === 7);
  const record = await store.meta('film');
  assert.deepEqual(record.info.subtitles.map(track => track.index), [2, 100000008]);
  assert.deepEqual(record.subtitles, { 2: 'embedded', 100000008: 'added offline' });
});
