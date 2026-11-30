import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingWrites } from './pending-writes.ts';

const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test('a reload waits for queue and progress writes, including failed ones', async () => {
  const writes = createPendingWrites(), queue = later<void>(), watched = later<void>(), order: string[] = [];
  writes.track(queue.promise.then(() => { order.push('queue saved'); }));
  writes.track(watched.promise).catch(() => {});
  const reload = writes.after(async () => { order.push('reload'); return 'fresh'; });
  queue.resolve();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(order, ['queue saved']);
  watched.reject(new Error('offline'));
  assert.equal(await reload, 'fresh');
  assert.deepEqual(order, ['queue saved', 'reload']);
});

test('a write that starts during the reload makes it load again after the write', async () => {
  const writes = createPendingWrites(), mark = later<void>();
  let loads = 0;
  const result = await writes.after(async () => {
    loads++;
    if (loads === 1) { writes.track(mark.promise); setTimeout(() => mark.resolve(), 5); return 'stale'; }
    return 'fresh';
  });
  assert.equal(result, 'fresh');
  assert.equal(loads, 2);
});

test('a reload with nothing pending loads once, and gives up waiting after a few rounds', async () => {
  const writes = createPendingWrites();
  let loads = 0;
  assert.equal(await writes.after(async () => ++loads), 1);
  loads = 0;
  assert.equal(await writes.after(async () => { writes.track(Promise.resolve()); return ++loads; }), 3);
});
