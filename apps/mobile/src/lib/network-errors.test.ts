import assert from 'node:assert/strict';
import test from 'node:test';
import { createQueueWrites, plainNotice } from './network-errors.ts';

const dropped = () => Promise.reject(new TypeError('fetch failed: java.io.IOException: unexpected end of stream'));
const answered = () => Promise.reject(Object.assign(new Error('The queue is full.'), { status: 400 }));

test('a failed write is undone on its own, without bringing back a later successful removal', async () => {
  const write = createQueueWrites();
  const [lost, sent] = await Promise.all([
    write({ before: ['x', 'y', 'z'], after: ['y', 'z'] }, { before: ['x', 'y'], after: ['y'] }, dropped),
    write({ before: ['y', 'z'], after: ['z'] }, undefined, async () => {}),
  ]);
  assert.equal(sent.kind, 'kept');
  assert.ok(lost.kind === 'unreachable');
  assert.deepEqual(lost.saved(['z']), ['x', 'z']);
  assert.deepEqual(lost.playing!([]), ['x']);
});

test('an answer from the server is a refusal, and is undone too', async () => {
  const result = await createQueueWrites()({ before: ['a'], after: [] }, undefined, answered);
  assert.ok(result.kind === 'refused');
  assert.equal((result.error as Error).message, 'The queue is full.');
  assert.deepEqual(result.saved([]), ['a']);
});

test('raw transport errors never reach a notice', () => {
  const plain = 'Matro couldn’t reach the server. Check the connection, then try again.';
  assert.equal(plainNotice('fetch failed: java.io.IOException: unexpected end of stream on http://localhost:8485/...'), plain);
  assert.equal(plainNotice('Couldn’t save “Heat”. TypeError: Network request failed'), `Couldn’t save “Heat”. ${plain}`);
  assert.equal(plainNotice('java.net.ConnectException: Failed to connect'), plain);
  assert.equal(plainNotice('The queue is full.'), 'The queue is full.');
});
