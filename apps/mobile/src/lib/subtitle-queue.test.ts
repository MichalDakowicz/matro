import test from 'node:test';
import assert from 'node:assert/strict';
import { createSubtitleQueue, permanentFailure, type SubtitleUpload } from './subtitle-queue.ts';

const upload = (fileName = 'a.srt') => ({ accountId: 1, itemId: 'm1', fileName, size: 100, label: { name: 'English', language: 'en', kind: 'full' as const } });
const ready = async () => {};
type Deps = Parameters<typeof createSubtitleQueue>[0];
function setup(extra: Partial<Deps> = {}) {
  const store = new Map<string, string>(), forgotten: string[] = [], sent: string[] = [];
  const storage = { getItem: async (k: string) => store.get(k) ?? null, setItem: async (k: string, v: string) => { store.set(k, v); } };
  const make = () => createSubtitleQueue({
    storage, storageKey: 'q', uriFor: (_key, name) => `file:///q/${name}`, intact: () => true,
    send: async u => { sent.push(u.fileName); return {}; }, forget: uri => { forgotten.push(uri); }, now: () => 1000, ...extra,
  });
  return { store, storage, forgotten, sent, queue: make(), make };
}

test('an added upload persists and is found by a new queue on the same storage', async () => {
  const { queue, make } = setup();
  await queue.add(upload(), ready);
  const [row] = await make().list();
  assert.equal(row.fileName, 'a.srt');
  assert.equal(row.accountId, 1);
  assert.equal(row.preparing, false);
});

test('files are checked like the online upload, before anything is copied', async () => {
  const { queue } = setup();
  let prepared = 0;
  const prepare = async () => { prepared++; };
  await assert.rejects(queue.add(upload('a.txt'), prepare), /Choose an SRT, VTT, ASS or SSA file\./);
  await assert.rejects(queue.add({ ...upload(), size: 5 * 1024 * 1024 + 1 }, prepare), /smaller than 5 MB/);
  assert.equal(prepared, 0);
  assert.equal((await queue.list()).length, 0);
});

test('a failed storage read is not an empty queue', async () => {
  let broken = false;
  const store = new Map<string, string>();
  const { queue } = setup({ storage: { getItem: async k => { if (broken) throw new Error('read failed'); return store.get(k) ?? null; }, setItem: async (k, v) => { store.set(k, v); } } });
  await queue.add(upload('a.srt'), ready);
  broken = true;
  await assert.rejects(queue.add(upload('b.srt'), ready), /read failed/);
  await assert.rejects(queue.list(), /read failed/);
  broken = false;
  assert.deepEqual((await queue.list()).map(r => r.fileName), ['a.srt']);
  store.set('q', '{"not":"rows"}');
  await assert.rejects(queue.add(upload('c.srt'), ready), /could not be read/);
  assert.equal(store.get('q'), '{"not":"rows"}', 'a damaged queue is not overwritten');
});

test('uploads added in the same millisecond have their own ids, so one discard removes one', async () => {
  const { queue } = setup();
  await queue.add(upload(), ready); await queue.add(upload(), ready);
  const [first, second] = await queue.list();
  assert.notEqual(first.key, second.key);
  await queue.discard(first.key);
  assert.deepEqual((await queue.list()).map(r => r.key), [second.key]);
});

test('the row is stored before the file is prepared, and a failed prepare leaves nothing', async () => {
  const dropped: string[] = [];
  const { queue, forgotten } = setup({ dropped: u => { dropped.push(u.fileName); } });
  await assert.rejects(queue.add(upload(), async row => {
    assert.equal((await queue.list())[0].key, row.key);
    throw new Error('disk full');
  }), /disk full/);
  assert.equal((await queue.list()).length, 0);
  assert.deepEqual(forgotten, ['file:///q/a.srt']);
  assert.deepEqual(dropped, ['a.srt']);
});

test('an add cut off mid-way is sent when its file is whole and removed when it is not', async () => {
  for (const whole of [true, false]) {
    const { queue, store, forgotten, sent } = setup({ intact: () => whole });
    store.set('q', JSON.stringify([{ ...upload(), key: 'k', uri: 'file:///q/a.srt', queuedAt: 1, preparing: true }]));
    await queue.flush();
    assert.deepEqual(sent, whole ? ['a.srt'] : []);
    assert.deepEqual(forgotten, ['file:///q/a.srt']);
    assert.equal((await queue.list()).length, 0);
  }
});

test('reconnecting sends every upload oldest first and forgets the stored copies', async () => {
  const { queue, forgotten, sent } = setup();
  await queue.add(upload('a.srt'), ready); await queue.add(upload('b.srt'), ready);
  assert.deepEqual(await queue.flush(), { sent: 2, waiting: 0 });
  assert.deepEqual(sent, ['a.srt', 'b.srt']);
  assert.deepEqual(forgotten, ['file:///q/a.srt', 'file:///q/b.srt']);
});

test('a flush stops when its session ends, and the rest wait for the next one', async () => {
  let session = new AbortController();
  const sent: string[] = [];
  const { queue } = setup({ session: () => session.signal, send: async u => { sent.push(u.fileName); session.abort(); return {}; } });
  await queue.add(upload('a.srt'), ready); await queue.add(upload('b.srt'), ready);
  const flushing = queue.flush();
  assert.deepEqual(await flushing, { sent: 1, waiting: 1 });
  assert.deepEqual(sent, ['a.srt']);
  const stale = queue.flush();
  session = new AbortController();
  await stale;
  assert.deepEqual(sent, ['a.srt'], 'a flush asked for under the ended session sends nothing');
});

test('a request cut off by sign-out is not marked failed', async () => {
  const session = new AbortController();
  const { queue } = setup({ session: () => session.signal, send: async () => { session.abort(); throw Object.assign(new Error('gone'), { status: 400 }); } });
  await queue.add(upload(), ready);
  await queue.flush();
  assert.equal((await queue.list())[0].error, undefined);
});

test('transient failures wait; a permanent refusal keeps the error until retried', async () => {
  let failure: unknown = new TypeError('Network request failed');
  const { queue } = setup({ send: async () => { if (failure) throw failure; return {}; } });
  await queue.add(upload(), ready);
  assert.deepEqual(await queue.flush(), { sent: 0, waiting: 1 });
  failure = Object.assign(new Error('Too many'), { status: 429 });
  await queue.flush();
  assert.equal((await queue.list())[0].error, undefined);
  failure = Object.assign(new Error('Not a subtitle'), { status: 400 });
  assert.deepEqual(await queue.flush(), { sent: 0, waiting: 0 });
  const [row] = await queue.list();
  assert.equal(row.error, 'Not a subtitle');
  failure = null;
  assert.deepEqual(await queue.flush(), { sent: 0, waiting: 0 }, 'a failed upload is not retried by itself');
  assert.equal(await queue.retry(row.key), true);
  assert.equal((await queue.list()).length, 0);
});

test('a waiting upload can be retried or discarded by hand', async () => {
  let fail = true;
  const { queue, forgotten } = setup({ send: async () => { if (fail) throw Object.assign(new Error('busy'), { status: 503 }); return {}; } });
  await queue.add(upload('a.srt'), ready); await queue.add(upload('b.srt'), ready);
  await queue.flush();
  const [first, second] = await queue.list();
  fail = false;
  assert.equal(await queue.retry(first.key), true);
  await queue.discard(second.key);
  assert.equal((await queue.list()).length, 0);
  assert.deepEqual(forgotten.sort(), ['file:///q/a.srt', 'file:///q/b.srt']);
});

test('the saved track is swapped before the row and file go, and the swap stays pending until it works', async () => {
  let swaps = 0;
  const events: string[] = [];
  const { queue, forgotten, sent } = setup({
    send: async (u: SubtitleUpload) => { events.push(`send ${u.fileName}`); return { subtitle: { id: 9, language: 'en', name: 'x' } }; },
    sent: async (_u, server) => { events.push(`swap ${server?.id}`); if (++swaps === 1) throw new Error('storage busy'); },
  });
  await queue.add(upload(), ready);
  assert.deepEqual(await queue.flush(), { sent: 1, waiting: 1 });
  assert.deepEqual(forgotten, []);
  assert.deepEqual(await queue.flush(), { sent: 0, waiting: 0 });
  assert.deepEqual(events, ['send a.srt', 'swap 9', 'swap 9'], 'the file is not uploaded twice');
  assert.deepEqual(forgotten, ['file:///q/a.srt']);
  assert.deepEqual(sent, []);
});

test('statuses worth retrying are not permanent', () => {
  for (const status of [401, 408, 429, 500, 503]) assert.equal(permanentFailure({ status }), false);
  for (const status of [400, 404, 409, 413, 422]) assert.equal(permanentFailure({ status }), true);
  assert.equal(permanentFailure({ status: 409, code: 'account-changed' }), false);
  assert.equal(permanentFailure(new Error('offline')), false);
});
