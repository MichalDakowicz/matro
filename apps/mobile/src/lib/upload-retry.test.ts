import test from 'node:test';
import assert from 'node:assert/strict';
import { createUploadRetry, RETRY_FIRST, RETRY_LIMIT, RETRY_MAX } from './upload-retry.ts';

test('waiting uploads are retried with doubling, capped waits and a bounded count', async () => {
  let time = 0, calls = 0;
  const retry = createUploadRetry(() => time);
  const flush = async () => { calls++; return { sent: 0, waiting: 1 }; };
  await retry.run(flush);
  for (let n = 0; n < RETRY_LIMIT - 1; n++) {
    time += Math.min(RETRY_MAX, RETRY_FIRST * 2 ** n) - 1;
    assert.equal(await retry.run(flush), null, 'not due yet');
    time += 1;
    assert.ok(await retry.run(flush));
  }
  time += RETRY_MAX * 10;
  assert.equal(await retry.run(flush), null, 'gives up after the limit');
  assert.equal(calls, RETRY_LIMIT);
  retry.reset();
  assert.ok(await retry.run(flush));
});

test('an empty queue starts over, and a failing flush backs off', async () => {
  const retry = createUploadRetry(() => 0);
  await retry.run(async () => ({ sent: 1, waiting: 0 }));
  await assert.rejects(retry.run(async () => { throw new Error('read failed'); }), /read failed/);
  assert.equal(await retry.run(async () => ({ sent: 0, waiting: 0 })), null);
});
