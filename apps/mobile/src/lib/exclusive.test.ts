import test from 'node:test';
import assert from 'node:assert/strict';
import { exclusive } from './exclusive.ts';

test('a second action while one runs is dropped, and the guard frees after a failure', async () => {
  const run = exclusive();
  let release!: () => void, calls = 0;
  const first = run(() => { calls++; return new Promise<void>(resolve => { release = resolve; }); });
  assert.equal(await run(async () => { calls++; }), false);
  release();
  assert.equal(await first, true);
  await assert.rejects(run(async () => { calls++; throw new Error('offline'); }));
  assert.equal(await run(async () => { calls++; }), true);
  assert.equal(calls, 3);
});
