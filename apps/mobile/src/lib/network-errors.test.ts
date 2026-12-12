import assert from 'node:assert/strict';
import test from 'node:test';
import { plainNotice } from './network-errors.ts';

test('raw transport errors never reach a notice', () => {
  const plain = 'Matro couldn’t reach the server. Check the connection, then try again.';
  assert.equal(plainNotice('fetch failed: java.io.IOException: unexpected end of stream on http://localhost:8485/...'), plain);
  assert.equal(plainNotice('TypeError: Network request failed'), plain);
  assert.equal(plainNotice('java.net.ConnectException: Failed to connect'), plain);
  assert.equal(plainNotice('That title is no longer in the library.'), 'That title is no longer in the library.');
});
