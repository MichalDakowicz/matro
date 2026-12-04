import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteFor, MAX_CODE_LENGTH, parseServerCode, serverTarget } from './server-code.ts';
import { candidates } from '../../../../packages/core/client/server.ts';

test('a server URL reads as its canonical origin', () => {
  assert.deepEqual(parseServerCode('https://matro.example.com/'), { address: 'https://matro.example.com' });
  assert.deepEqual(parseServerCode('  http://192.168.1.5:8484 \n'), { address: 'http://192.168.1.5:8484' });
  assert.deepEqual(parseServerCode('HTTPS://Matro.Example.com/base/'), { address: 'https://matro.example.com' });
  assert.deepEqual(parseServerCode('https://matro.example.com:443'), { address: 'https://matro.example.com' });
});
test('invite code rides along as ?invite=', () => {
  assert.deepEqual(parseServerCode('https://matro.example.com?invite=abcd-efgh-jkmn'), { address: 'https://matro.example.com', invite: 'ABCD-EFGH-JKMN' });
  assert.deepEqual(parseServerCode('http://10.0.0.2:8484/?x=1&invite=ABCDEFGHJKMN#top'), { address: 'http://10.0.0.2:8484', invite: 'ABCDEFGHJKMN' });
  assert.deepEqual(parseServerCode('https://matro.example.com?invite=WXYZ-2345-6789'), { address: 'https://matro.example.com', invite: 'WXYZ-2345-6789' });
});
test('a bad invite is dropped, the server still links', () => {
  for (const invite of ['%E0%A4%A', '<script>', '', 'ABCD-EFGHJKMN', 'ABCDEFGH-JKMN', 'ABCD-EFGH-JKM0', 'ABCD-EFGH-JKMI', 'ABCD-EFGH-JKML', 'ABCD-EFGH-JKMO', 'ABCD+EFGH+JKMN', 'ABCD%20EFGH%20JKMN', 'ABCD-EFGH-JKMNP'])
    assert.deepEqual(parseServerCode(`https://matro.example.com?invite=${invite}`), { address: 'https://matro.example.com' }, invite);
});
test('only http and https links are accepted', () => {
  for (const data of ['', 'matro.example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://matro.example.com', 'intent://x', 'https://', 'https://a b.com', 'WIFI:S:home;P:secret;;', 'https://matro.example.com/\tx'])
    assert.equal(parseServerCode(data), null, data);
});
test('links with userinfo are refused', () => {
  for (const data of ['http://user:pass@matro.example.com', 'http://good.example@evil.host', 'https://good.example:443@evil.host/?invite=ABCD-EFGH-JKMN', 'http://@evil.host', 'http://:@evil.host'])
    assert.equal(parseServerCode(data), null, data);
});
test('payloads past the length cap are refused before parsing', () => {
  const base = 'https://matro.example.com/?pad=';
  assert.ok(parseServerCode(base + 'a'.repeat(MAX_CODE_LENGTH - base.length)));
  assert.equal(parseServerCode(base + 'a'.repeat(MAX_CODE_LENGTH - base.length + 1)), null);
});
test('the address normalises exactly like typed input', () => {
  assert.deepEqual(candidates(parseServerCode('https://matro.example.com/?invite=ABCD-EFGH-JKMN')!.address), ['https://matro.example.com']);
});

test('fragment invite links work for pasting and scanning without a query string', () => {
  const base = 'https://matro.example.com';
  assert.deepEqual(parseServerCode(base + '/#/join/abcd-efgh-jkmn'), { address: base, invite: 'ABCD-EFGH-JKMN' });
  assert.deepEqual(parseServerCode(base + '/#/join/ABCD-EFGH-JKML'), { address: base });
  assert.deepEqual(parseServerCode(base + '/#/join/ABCD-EFGH-JKMN/extra'), { address: base });
});

test('only an origin or a bare address is probed, and malformed invite links are refused', () => {
  const code = 'ABCD-EFGH-JKMN';
  assert.deepEqual(serverTarget(`https://a.example/#/join/${code}`), { address: 'https://a.example', invite: code });
  assert.deepEqual(serverTarget(`https://a.example?invite=${code}`), { address: 'https://a.example', invite: code });
  assert.deepEqual(serverTarget(' 192.168.1.5:8484 '), { address: '192.168.1.5:8484' });
  assert.deepEqual(serverTarget('https://a.example'), { address: 'https://a.example' });
  for (const input of [`a.example?invite=${code}`, `a.example/#/join/${code}`, `a.example/join/${code}`, 'https://a.example?invite=nope', 'https://a.example/#/join/nope', `https://u:p@a.example?invite=${code}`, `https://a.example/ ?invite=${code}`])
    assert.equal(serverTarget(input), null, input);
});
test('an invite link for another server is not used', () => {
  const code = 'ABCD-EFGH-JKMN', base = 'https://b.example';
  assert.deepEqual(inviteFor(code, base), { code });
  assert.deepEqual(inviteFor(`https://b.example/#/join/${code}`, base), { code });
  assert.deepEqual(inviteFor(`https://a.example/#/join/${code}`, base), { error: 'That invite is for a.example. Change server to use it.' });
  for (const input of [`a.example/#/join/${code}`, 'https://b.example/#/join/nope', `?invite=${code}`])
    assert.ok('error' in inviteFor(input, base), input);
});
