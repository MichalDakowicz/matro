import test from 'node:test';
import assert from 'node:assert/strict';
import { parseServerCode } from './server-code.ts';
import { candidates } from '../../../../packages/core/client/server.ts';

test('plain server URL reads as the address, trailing slash dropped', () => {
  assert.deepEqual(parseServerCode('https://matro.example.com/'), { address: 'https://matro.example.com' });
  assert.deepEqual(parseServerCode('  http://192.168.1.5:8484 \n'), { address: 'http://192.168.1.5:8484' });
  assert.deepEqual(parseServerCode('HTTPS://matro.example.com/base/'), { address: 'HTTPS://matro.example.com/base' });
});
test('invite code rides along as ?invite=', () => {
  assert.deepEqual(parseServerCode('https://matro.example.com?invite=abcd-efgh-jkmn'), { address: 'https://matro.example.com', invite: 'ABCD-EFGH-JKMN' });
  assert.deepEqual(parseServerCode('http://10.0.0.2:8484/?x=1&invite=ABCDEFGHJKMN#top'), { address: 'http://10.0.0.2:8484', invite: 'ABCDEFGHJKMN' });
});
test('a bad invite is dropped, the server still links', () => {
  assert.deepEqual(parseServerCode('https://matro.example.com?invite=%E0%A4%A'), { address: 'https://matro.example.com' });
  assert.deepEqual(parseServerCode('https://matro.example.com?invite=<script>'), { address: 'https://matro.example.com' });
  assert.deepEqual(parseServerCode('https://matro.example.com?invite='), { address: 'https://matro.example.com' });
});
test('only http and https links are accepted', () => {
  for (const data of ['', 'matro.example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://matro.example.com', 'intent://x', 'https://', 'https://a b.com', 'WIFI:S:home;P:secret;;'])
    assert.equal(parseServerCode(data), null, data);
});
test('the address normalises exactly like typed input', () => {
  assert.deepEqual(candidates(parseServerCode('https://matro.example.com/?invite=ABCD-EFGH-JKMN')!.address), ['https://matro.example.com']);
});
