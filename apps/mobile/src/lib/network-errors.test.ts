import assert from 'node:assert/strict';
import test from 'node:test';
import { createQueueWrites, plainNotice } from './network-errors.ts';

const dropped = () => Promise.reject(new TypeError('fetch failed: java.io.IOException: unexpected end of stream'));
const answered = () => Promise.reject(Object.assign(new Error('The queue is full.'), { status: 400 }));

test('an unreachable server rolls the queue back to before the first lost write', async () => {
  const write = createQueueWrites<string>(), restored: string[] = [];
  const restore = (value: string) => { restored.push(value); };
  const results = await Promise.all([write('a b c', dropped, restore), write('b c', dropped, restore)]);
  assert.deepEqual(results, ['unreachable', 'unreachable']);
  assert.deepEqual(restored, ['a b c']);
  assert.equal(await write('a b c', async () => {}, restore), 'kept');
  assert.equal(restored.length, 1);
});

test('an answer from the server is not treated as a lost connection', async () => {
  const restored: string[] = [], result = await createQueueWrites<string>()('a', answered, value => { restored.push(value); });
  assert.equal((result as { refused: Error }).refused.message, 'The queue is full.');
  assert.deepEqual(restored, []);
});

test('raw transport errors never reach a notice', () => {
  const plain = 'Matro couldn’t reach the server. Check the connection, then try again.';
  assert.equal(plainNotice('fetch failed: java.io.IOException: unexpected end of stream on http://localhost:8485/...'), plain);
  assert.equal(plainNotice('Couldn’t save “Heat”. TypeError: Network request failed'), `Couldn’t save “Heat”. ${plain}`);
  assert.equal(plainNotice('java.net.ConnectException: Failed to connect'), plain);
  assert.equal(plainNotice('The queue is full.'), 'The queue is full.');
});
