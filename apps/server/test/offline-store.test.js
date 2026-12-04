const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', '..', 'web', 'web', 'offline-store.js')).href);
const bytes = n => new Blob([new Uint8Array(n).fill(7)]);
// Serves slices of a pretend file of `size` bytes and can be told to fail on the Nth request.
const source = (size, failAt = Infinity) => { const calls = []; return { calls, fetchRange: async (start, end) => { calls.push([start, end]); if (calls.length === failAt) throw new TypeError('network down'); return bytes(end - start + 1); } }; };
const show = (...numbers) => numbers.map(episode => ({ id: `ep${episode}`, title: `Episode ${episode}`, kind: 'show', groupId: 'show', group: 'Show', season: 1, episode, size: 5 }));
const watched = (...ids) => Object.fromEntries(ids.map(id => [id, { completed: true, updated: 1 }]));
const finish = (store, record, size = 5, fetchRange = source(size).fetchRange) => store.download({
  ...record, size, version: 'ready', type: 'video/mp4', fetchRange,
});

test('smart saves refill by episode order, remove watched smart copies and preserve manual saves across reload', async () => {
  const { createStore, memoryBackend } = await load();
  const backend = memoryBackend(), store = createStore(backend);
  const [manual] = await store.enqueue([{ id: 'ep1', title: 'Manual episode' }]);
  await finish(store, manual);
  await store.updateSmart({ key: 'show', rule: { keep: 2, removeWatched: true }, capBytes: 15 });
  const library = { items: show(4, 2, 1, 3), progress: watched('ep1') };
  const first = await store.reconcileSmart(library);
  assert.deepEqual(first.records.map(record => record.id), ['ep2', 'ep3']);
  assert.ok(first.records.every(record => record.batch === 'smart:show'));
  await Promise.all(first.records.map(record => finish(store, record)));

  const reloaded = createStore(backend);
  assert.equal((await reloaded.smartSettings()).capBytes, 15);
  const next = await reloaded.reconcileSmart({ ...library, progress: watched('ep1', 'ep2') });
  assert.deepEqual(next.removed, ['ep2']);
  assert.deepEqual(next.records.map(record => record.id), ['ep4']);
  assert.equal(await reloaded.file('ep2'), null);
  assert.equal((await reloaded.file('ep1')).size, 5);
});

test('prepared sizes are checked against the cap atomically and blocked saves can resume', async () => {
  const { createStore, memoryBackend } = await load();
  const store = createStore(memoryBackend()), library = { items: show(1, 2, 3), progress: {} };
  await store.updateSmart({ key: 'show', rule: { keep: 3, removeWatched: false }, capBytes: 10 });
  const first = await store.reconcileSmart(library);
  assert.equal(first.capped, 1);
  assert.deepEqual(first.records.map(record => record.id), ['ep1', 'ep2']);
  const unused = source(6);
  const results = await Promise.all(first.records.map(record => finish(store, record, 6, unused.fetchRange)));
  assert.deepEqual(results.map(record => record.state), ['complete', 'capped']);
  assert.equal(unused.calls.length, 1);
  assert.equal((await store.reconcileSmart(library)).capped, 2);
  await store.updateSmart({ capBytes: 18 });
  const resumed = await store.reconcileSmart(library);
  assert.deepEqual(resumed.records.map(record => record.id), ['ep2', 'ep3']);
  await Promise.all(resumed.records.map(record => finish(store, record, 6)));
  assert.deepEqual(await store.usage(), { bytes: 18, titles: 3 });
});

test('manual saves take ownership of queued and capped smart episodes', async () => {
  const { createStore, memoryBackend } = await load();
  const store = createStore(memoryBackend()), library = { items: show(1, 2), progress: {} };
  await store.updateSmart({ key: 'show', rule: { keep: 2, removeWatched: true }, capBytes: 10 });
  const { records: [one, two] } = await store.reconcileSmart(library);
  assert.equal((await finish(store, two, 11)).state, 'capped');

  const [manualOne, manualTwo] = await store.enqueue(library.items);
  assert.equal(manualOne.requestId, one.requestId);
  assert.notEqual(manualTwo.requestId, two.requestId);
  for (const manual of [manualOne, manualTwo]) {
    assert.equal(manual.batch, undefined);
    assert.equal(manual.batchLabel, undefined);
    assert.equal((await finish(store, manual, 11)).complete, true);
  }
  const plan = await store.reconcileSmart({ ...library, progress: watched(one.id, two.id) });
  assert.deepEqual(plan.removed, []);
  assert.equal((await store.file(one.id)).size, 11);
  assert.equal((await store.file(two.id)).size, 11);
});

test('batch pause invalidates transfers and cancel preserves completed titles and the smart rule', async () => {
  const { createStore, memoryBackend } = await load();
  const backend = memoryBackend(), store = createStore(backend), library = { items: show(1, 2, 3), progress: {} };
  await store.updateSmart({ key: 'show', rule: { keep: 3, removeWatched: false } });
  const { records: [one, two, three] } = await store.reconcileSmart(library);
  await finish(store, one);
  const { promise: requested, resolve: markRequested } = Promise.withResolvers();
  const { promise: piece, resolve: release } = Promise.withResolvers();
  const transfer = finish(store, two, 5, () => { markRequested(); return piece; });
  await requested;
  await store.changeBatch(two.batch, 'pause');
  const aborted = assert.rejects(transfer, { name: 'AbortError' });
  release(bytes(5));
  await aborted;
  const reloaded = createStore(backend);
  assert.deepEqual((await reloaded.reconcileSmart(library)).records, []);
  const resumed = await reloaded.changeBatch(two.batch, 'resume');
  assert.equal(resumed.length, 2);
  assert.ok(resumed.every(record => record.state === 'queued' && ![two.requestId, three.requestId].includes(record.requestId)));
  assert.ok(resumed.every(record => record.batch === two.batch));
  await reloaded.changeBatch(two.batch, 'cancel');
  assert.deepEqual((await reloaded.list()).map(record => record.id), [one.id]);
  assert.equal((await reloaded.file(one.id)).size, 5);
  assert.equal((await reloaded.smartSettings()).rules.show.keep, 3);
  assert.deepEqual((await reloaded.reconcileSmart(library)).records, []);
});

test('reusing a completed legacy save records its source revision without downloading pieces', async () => {
  const { createStore, memoryBackend, metaKey } = await load();
  const backend = memoryBackend(), store = createStore(backend);
  const legacy = { id: 'film', version: 'ready', size: 5, type: 'video/mp4', chunks: 1, have: 1, complete: true, savedAt: 123 };
  await backend.set(metaKey(legacy.id), legacy);
  await backend.set(`chunk:${legacy.id}:0`, bytes(legacy.size));

  const sourceRevision = '5:1234:2';
  const reuse = revision => store.download({ id: legacy.id, size: legacy.size, version: legacy.version,
    sourceRevision: revision, fetchRange: () => assert.fail('requested a range for an existing copy') });
  const updated = { ...legacy, sourceRevision };
  assert.deepEqual(await reuse(sourceRevision), updated);
  assert.deepEqual(await reuse(undefined), updated);
  const reloaded = await createStore(backend).read(legacy.id);
  assert.deepEqual(reloaded.record, updated);
  assert.deepEqual(await reloaded.file.bytes(), new Uint8Array(legacy.size).fill(7));
});

test('chunk ranges tile the file exactly', async () => {
  const { CHUNK, chunkCount, chunkRange } = await load();
  const size = CHUNK * 2 + 5;
  assert.equal(chunkCount(size), 3);
  assert.deepEqual(chunkRange(size, 0), { start: 0, end: CHUNK - 1 });
  assert.deepEqual(chunkRange(size, 2), { start: CHUNK * 2, end: size - 1 });
});

test('a download stores the file, its info and subtitles, and plays back as one blob', async () => {
  const { createStore, memoryBackend, CHUNK } = await load();
  const store = createStore(memoryBackend()), size = CHUNK + 100, src = source(size);
  const progress = [];
  const record = await store.download({ id: 'a', size, type: 'video/mp4', info: { duration: 9 }, subtitles: { 3: 'WEBVTT' }, title: 'Heat', fetchRange: src.fetchRange, onProgress: (d, t) => progress.push([d, t]) });
  assert.equal(record.complete, true);
  assert.equal(progress.at(-1)[0], size);
  const file = await store.file('a');
  assert.equal(file.size, size);
  assert.equal(file.type, 'video/mp4');
  assert.deepEqual((await store.meta('a')).subtitles, { 3: 'WEBVTT' });
  assert.deepEqual(await store.usage(), { bytes: size, titles: 1 });
});

test('a dropped connection resumes from the last stored piece', async () => {
  const { createStore, memoryBackend, CHUNK } = await load();
  const store = createStore(memoryBackend()), size = CHUNK * 3;
  const first = source(size, 3);
  await assert.rejects(store.download({ id: 'b', size, type: 'video/mp4', info: {}, fetchRange: first.fetchRange }), TypeError);
  assert.equal(await store.file('b'), null, 'a partial download is not playable');
  assert.equal((await store.usage()).titles, 0);
  assert.equal((await store.usage()).bytes, CHUNK * 2);
  const second = source(size);
  await store.download({ id: 'b', size, type: 'video/mp4', info: {}, fetchRange: second.fetchRange });
  assert.equal(second.calls.length, 1, 'only the missing piece is requested');
  assert.equal((await store.file('b')).size, size);
});

test('a file that changed on the server starts over, and an abort keeps progress', async () => {
  const { createStore, memoryBackend, CHUNK } = await load();
  const store = createStore(memoryBackend());
  await store.download({ id: 'c', size: CHUNK, type: 'video/mp4', info: {}, fetchRange: source(CHUNK).fetchRange });
  const next = source(CHUNK + 1);
  await store.download({ id: 'c', size: CHUNK + 1, type: 'video/mp4', info: {}, fetchRange: next.fetchRange });
  assert.equal(next.calls.length, 2, 'a different size means a different file');
  const controller = new AbortController(); controller.abort();
  await assert.rejects(store.download({ id: 'd', size: CHUNK * 2, type: 'video/mp4', info: {}, fetchRange: source(1).fetchRange, signal: controller.signal }), { name: 'AbortError' });
  assert.equal((await store.list()).length, 2);
});

test('removing a title frees every piece', async () => {
  const { createStore, memoryBackend, CHUNK } = await load();
  const backend = memoryBackend(), store = createStore(backend);
  await store.download({ id: 'e', size: CHUNK * 2, type: 'video/mp4', info: {}, fetchRange: source(1).fetchRange });
  await store.remove('e');
  assert.deepEqual(await backend.keys(''), []);
  assert.deepEqual(await store.usage(), { bytes: 0, titles: 0 });
});

test('a late chunk from a replaced file cannot overwrite the new download', async () => {
  const { createStore, memoryBackend, CHUNK } = await load();
  const backend = memoryBackend(), oldTab = createStore(backend), newTab = createStore(backend);
  const size = CHUNK + 1, args = { id: 'race', size, info: {}, type: 'video/mp4' };
  const { promise: requested, resolve: markRequested } = Promise.withResolvers();
  const { promise: lastPiece, resolve: release } = Promise.withResolvers();
  const old = oldTab.download({ ...args, version: 'old', fetchRange: async (start, end) => {
    if (start === 0) return bytes(end - start + 1);
    markRequested();
    return lastPiece;
  } });
  await requested;
  await newTab.download({ ...args, version: 'new', fetchRange: async (start, end) => new Blob([new Uint8Array(end - start + 1).fill(9)]) });
  const rejected = assert.rejects(old, { name: 'AbortError' });
  release(bytes(1));
  await rejected;
  assert.equal((await newTab.meta('race')).version, 'new');
  const file = await oldTab.file('race');
  assert.deepEqual([...new Uint8Array(await file.slice(CHUNK - 1).arrayBuffer())], [9, 9]);
});

test('a completed legacy save remains readable through its original chunk keys', async () => {
  const { createStore, memoryBackend } = await load();
  const backend = memoryBackend(), store = createStore(backend);
  await backend.set('meta:legacy', { id: 'legacy', size: 1, type: 'video/mp4', chunks: 1, have: 1, complete: true });
  await backend.set('chunk:legacy:0', bytes(1));
  assert.equal((await store.file('legacy')).size, 1);
  await store.remove('legacy');
  assert.deepEqual(await backend.keys(''), []);
});

test('subtitles added offline are kept with the saved title; SRT becomes WebVTT, ASS waits for the server', async () => {
  const { createStore, memoryBackend, toVtt, CHUNK } = await load();
  assert.equal(toVtt('1\r\n00:00:01,500 --> 00:00:02,000\r\nHi\r\n', 'a.srt'), 'WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.000\nHi\n');
  assert.equal(toVtt('WEBVTT\n\nx', 'a.vtt'), 'WEBVTT\n\nx');
  assert.equal(toVtt('[Script Info]', 'a.ass'), null);
  const store = createStore(memoryBackend());
  assert.equal(await store.addSubtitle('missing', '1', {}, 'x'), false);
  await store.download({ id: 'f', size: CHUNK, type: 'video/mp4', info: { subtitles: [{ index: 10005, language: 'pl', uploaded: true, uploadId: 5 }] }, subtitles: { 10005: 'WEBVTT old' }, fetchRange: source(CHUNK).fetchRange });
  assert.equal(await store.addSubtitle('f', '77', { index: 77, language: 'pl' }, 'WEBVTT'), true);
  assert.equal(await store.addSubtitle('f', '100000005', { index: 100_000_005, language: 'pl', uploaded: true, uploadId: 5 }, 'WEBVTT updated'), true);
  const record = await store.meta('f');
  assert.deepEqual(record.info.subtitles.map(s => s.index), [77, 100_000_005]);
  assert.equal(record.subtitles[77], 'WEBVTT');
  assert.equal(record.subtitles[10005], undefined);
  assert.equal(record.subtitles[100_000_005], 'WEBVTT updated');
});
