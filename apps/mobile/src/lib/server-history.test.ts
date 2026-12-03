import test from 'node:test';
import assert from 'node:assert/strict';
import { canForget, forgetFromHistory, HISTORY_LIMIT, rememberServer, savedServers, serverHost } from './server-history.ts';

test('latest server moves to the front without duplicates', () => {
  assert.deepEqual(rememberServer(['https://a.example', 'http://10.0.0.2:8484'], 'http://10.0.0.2:8484'), ['http://10.0.0.2:8484', 'https://a.example']);
});
test('history keeps the newest ten entries', () => {
  const list = Array.from({ length: HISTORY_LIMIT }, (_, n) => `https://${n}.example`);
  const next = rememberServer(list, 'https://new.example');
  assert.equal(next.length, HISTORY_LIMIT);
  assert.equal(next[0], 'https://new.example');
  assert.equal(next.at(-1), `https://${HISTORY_LIMIT - 2}.example`);
});
test('forget and host label', () => {
  assert.deepEqual(forgetFromHistory(['a', 'b'], 'a'), ['b']);
  assert.equal(serverHost('http://192.168.1.5:8484'), '192.168.1.5:8484');
});

test('saved servers include the open one even when an older install never saved it', () => {
  const list = savedServers(['https://a.example', 'http://10.0.0.2:8484'], 'http://10.0.0.2:8484');
  assert.deepEqual(list.map(s => [s.name, s.active]), [['a.example', false], ['10.0.0.2:8484', true]]);
  assert.deepEqual(savedServers([], 'https://a.example').map(s => s.base), ['https://a.example']);
  assert.equal(savedServers(['https://a.example'], 'https://b.example')[0].base, 'https://b.example');
});

test('adding, switching and forgetting servers never empties the list or forgets the open one', () => {
  let history = rememberServer([], 'https://a.example');
  history = rememberServer(history, 'https://b.example'); // add b: it becomes the open one
  assert.deepEqual(history, ['https://b.example', 'https://a.example']);
  history = rememberServer(history, 'https://a.example'); // switch back to a
  assert.deepEqual(savedServers(history, 'https://a.example').map(s => s.active), [true, false]);
  const [open, other] = savedServers(history, 'https://a.example');
  assert.equal(canForget(open), false);
  assert.equal(canForget(other), true);
  history = forgetFromHistory(history, other.base);
  assert.deepEqual(history, ['https://a.example']);
});
