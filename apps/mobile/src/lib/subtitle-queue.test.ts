import test from 'node:test';
import assert from 'node:assert/strict';
import { createSubtitleQueue, permanentFailure } from './subtitle-queue.ts';

const upload = (fileName = 'a.srt') => ({ itemId: 'm1', uri: `file:///q/${fileName}`, fileName, size: 100, label: { name: 'English', language: 'en', kind: 'full' as const } });
function setup(send: (u: unknown) => Promise<void>) {
  const store = new Map<string, string>(), forgotten: string[] = [];
  let tick = 0;
  const storage = { getItem: async (k: string) => store.get(k) ?? null, setItem: async (k: string, v: string) => { store.set(k, v); } };
  const make = () => createSubtitleQueue({ storage, storageKey: 'q', send, forget: uri => { forgotten.push(uri); }, now: () => ++tick });
  return { store, forgotten, queue: make(), make };
}

test('an enqueued upload persists and is found by a new queue on the same storage', async () => {
  const { queue, make } = setup(async () => {});
  await queue.enqueue(upload());
  assert.equal((await make().list()).length, 1);
  assert.equal((await queue.list())[0].fileName, 'a.srt');
});

test('files are checked like the online upload', async () => {
  const { queue } = setup(async () => {});
  await assert.rejects(queue.enqueue({ ...upload('a.txt') }), /Choose an SRT, VTT, ASS or SSA file\./);
  await assert.rejects(queue.enqueue({ ...upload(), size: 5 * 1024 * 1024 + 1 }), /smaller than 5 MB/);
  assert.equal((await queue.list()).length, 0);
});

test('reconnecting sends every upload oldest first and forgets the stored copies', async () => {
  const sent: string[] = [];
  const { queue, forgotten } = setup(async u => { sent.push((u as { fileName: string }).fileName); });
  await queue.enqueue(upload('a.srt')); await queue.enqueue(upload('b.srt'));
  assert.equal(await queue.flush(), 2);
  assert.deepEqual(sent, ['a.srt', 'b.srt']);
  assert.deepEqual(forgotten, ['file:///q/a.srt', 'file:///q/b.srt']);
  assert.equal((await queue.list()).length, 0);
});

test('a lost connection or 429 keeps the upload for the next try; a permanent refusal keeps the error', async () => {
  let failure: unknown = new TypeError('Network request failed');
  const { queue } = setup(async () => { throw failure; });
  await queue.enqueue(upload());
  assert.equal(await queue.flush(), 0);
  assert.equal((await queue.list())[0].error, undefined);
  failure = Object.assign(new Error('Too many'), { status: 429 });
  await queue.flush();
  assert.equal((await queue.list())[0].error, undefined);
  failure = Object.assign(new Error('Not a subtitle'), { status: 400 });
  await queue.flush();
  assert.equal((await queue.list())[0].error, 'Not a subtitle');
  assert.equal(await queue.flush(), 0, 'a failed upload is not retried by itself');
});

test('retry sends a failed upload again; discard drops it and its file', async () => {
  let fail = true;
  const { queue, forgotten } = setup(async () => { if (fail) throw Object.assign(new Error('Bad'), { status: 422 }); });
  await queue.enqueue(upload('a.srt')); await queue.enqueue(upload('b.srt'));
  await queue.flush();
  const [first, second] = await queue.list();
  assert.equal(first.error, 'Bad');
  fail = false;
  assert.equal(await queue.retry(first.key), true);
  await queue.discard(second.key);
  assert.equal((await queue.list()).length, 0);
  assert.deepEqual(forgotten.sort(), ['file:///q/a.srt', 'file:///q/b.srt']);
});

test('statuses worth retrying are not permanent', () => {
  for (const status of [401, 408, 429, 500, 503]) assert.equal(permanentFailure({ status }), false);
  for (const status of [400, 404, 413, 422]) assert.equal(permanentFailure({ status }), true);
  assert.equal(permanentFailure(new Error('offline')), false);
});

test('the saved title hears about a sent or discarded upload with its local id', async () => {
  const events: string[] = [];
  const store = new Map<string, string>();
  const queue = createSubtitleQueue({
    storage: { getItem: async k => store.get(k) ?? null, setItem: async (k, v) => { store.set(k, v); } }, storageKey: 'q',
    send: async () => ({ subtitle: { id: 9 } }), forget: () => {},
    sent: (u, result) => { events.push(`sent ${u.localId} ${(result as { subtitle: { id: number } }).subtitle.id}`); },
    dropped: u => { events.push(`dropped ${u.localId}`); },
  });
  await queue.enqueue({ ...upload('a.srt'), localId: -3 });
  await queue.enqueue({ ...upload('b.srt'), localId: -4 });
  const [, second] = await queue.list();
  await queue.discard(second.key);
  await queue.flush();
  assert.deepEqual(events, ['dropped -4', 'sent -3 9']);
});
