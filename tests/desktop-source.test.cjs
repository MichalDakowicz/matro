const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { UNREACHABLE, sharesHost, origin, loadSource, saveSource, loadServers, rememberServer, forgetServer, findServer, relaunchArgs } = require('../packages/core/desktop/desktop-source.cjs');
const { candidates } = require('../packages/core/client/server-address.js');

test('server candidates support private IPv4, bracketed IPv6 and local names', () => {
  for (const address of ['[::1]:8484', '[fd00::1234]', '127.0.0.1', '10.0.0.1', '172.31.0.1', '192.168.1.5:8484', 'matro.local', 'matro.lan', 'matro.home:8484', 'matro:8484']) {
    assert.deepEqual(candidates(` ${address}/ `), [`http://${address}`, `https://${address}`]);
  }
  assert.deepEqual(candidates('matro.example.com'), ['https://matro.example.com', 'http://matro.example.com']);
  assert.deepEqual(candidates('https://[::1]:8484/'), ['https://[::1]:8484']);
  assert.deepEqual(candidates('  '), []);
});

test('server choices validate origins, remember local mode and preserve the saved address', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-source-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.deepEqual(loadSource(dir), { url: '', enabled: false });
  await saveSource(dir, { url: 'http://192.168.100.6:8484/', enabled: true });
  assert.deepEqual(loadSource(dir), { url: 'http://192.168.100.6:8484', enabled: true });
  await saveSource(dir, { url: loadSource(dir).url, enabled: false });
  assert.deepEqual(loadSource(dir), { url: 'http://192.168.100.6:8484', enabled: false });
  for (const value of ['file:///a', 'https://user:secret@example.com', 'https://example.com/path', 'https://example.com?x=1', 'https://example.com/#x']) assert.throws(() => origin(value));
  await fs.writeFile(path.join(dir, 'server.json'), '{broken');
  assert.deepEqual(loadSource(dir), { url: '', enabled: false });
});

test('saved servers keep the ten newest and forgetting one keeps the rest', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-servers-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await saveSource(dir, { url: 'http://old.local', enabled: true });
  assert.deepEqual(loadServers(dir), ['http://old.local']);
  for (let n = 1; n <= 12; n++) await rememberServer(dir, `http://host${n}.local:8484/`);
  assert.equal(loadServers(dir).length, 10);
  await rememberServer(dir, 'http://host5.local:8484');
  assert.equal(loadServers(dir)[0], 'http://host5.local:8484');
  await saveSource(dir, { url: 'http://host5.local:8484', enabled: false });
  assert.ok(!(await forgetServer(dir, 'http://host5.local:8484')).includes('http://host5.local:8484'));
  assert.deepEqual(loadSource(dir), { url: '', enabled: false });
  assert.equal(loadServers(dir).length, 9);
  await fs.writeFile(path.join(dir, 'servers.json'), '{broken');
  assert.deepEqual(loadServers(dir), []);
});

test('concurrent remember and forget never lose a write, and cookies are shared per host', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-race-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await rememberServer(dir, 'http://a.local:1');
  await Promise.all([rememberServer(dir, 'http://b.local:2'), forgetServer(dir, 'http://a.local:1'), rememberServer(dir, 'http://c.local:3')]);
  assert.deepEqual(loadServers(dir), ['http://c.local:3', 'http://b.local:2']);
  assert.ok(sharesHost(['http://h.local:1', 'http://h.local:2'], 'http://h.local:1'));
  assert.ok(!sharesHost(['http://h.local:1', 'http://x.local:1'], 'http://h.local:1'));
  assert.match(UNREACHABLE, /^Couldn't reach a Matro server at that address\.\nCheck the address/);
});

test('a QR code is a square with its three finder patterns', async () => {
  const { qrCode } = require('../packages/core/client/qr.js');
  const { size, path: drawn } = qrCode('http://192.168.100.6:8484');
  assert.equal((size - 17) % 4, 0);
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) assert.ok(drawn.includes(`M${x} ${y}h1v1h-1z`) && drawn.includes(`M${x + 3} ${y + 3}h1v1h-1z`) && !drawn.includes(`M${x + 1} ${y + 1}h1v1h-1z`));
});

test('saved-title statuses use one wording on every platform', async () => {
  const copy = await import('../packages/core/client/offline-copy.js');
  assert.equal(copy.waitingText({ queued: true, offline: true }), 'Waiting for a connection');
  assert.equal(copy.waitingText({ queued: true }), 'Waiting for a free slot');
  assert.equal(copy.waitingText({ error: true }), 'Waiting to retry');
  assert.equal(copy.waitingText({ error: true, paused: true }), 'Download stopped');
  assert.equal(copy.waitingText({ capped: true }), 'Waiting for space under the storage cap');
  assert.equal(copy.waitingText({ paused: true }), 'Paused');
  assert.equal(copy.waitingText({}), 'Waiting to resume');
  assert.equal(copy.preparingText(.2), 'Preparing on the server · 20%');
  assert.equal(copy.transferText(0, 2e9, 1024 ** 2), '0 B of 2.0 GB · 1.0 MiB/s · 32m left');
  assert.equal(copy.capReached(1), 'Storage cap reached: 1 episode was not saved. Free space or raise the cap.');
  assert.equal(copy.savingMany(1), 'Saving 1 title. Follow progress under Saved.');
  assert.equal(copy.savingMany(3), 'Saving 3 titles. Follow progress under Saved.');
  assert.equal(copy.requestHandled('Dune (2021)'), 'Dune (2021) marked handled.');
  assert.equal(copy.requestDeclined('Dune (2021)'), 'Dune (2021) declined.');
  assert.equal(copy.removeRequestLabel('Dune (2021)'), 'Remove request for Dune (2021)');
  assert.equal(copy.subtitleUploadsWaiting(1), '1 subtitle upload waiting for a connection');
  assert.equal(copy.subtitleUploadsWaiting(2), '2 subtitle uploads waiting for a connection');
  assert.equal(copy.SUBTITLE_UPLOAD_COPY.retry, 'Retry upload');
  assert.equal(copy.REQUEST_COPY.nonePending, 'Nothing pending');
  assert.equal(copy.ACCOUNT_COPY.signOutTitle, 'Sign out?');
});

test('server detection accepts LAN addresses and verifies the Matro status response', async () => {
  const calls = [];
  const request = async (url, options) => { calls.push([url, options.redirect]); return { ok: true, json: async () => ({ setup: false }) }; };
  assert.equal(await findServer('192.168.100.6:8484', request), 'http://192.168.100.6:8484');
  assert.equal(await findServer('matro.example.com', request), 'https://matro.example.com');
  assert.equal(await findServer('[::1]:8484', request), 'http://[::1]:8484');
  assert.deepEqual(calls[0], ['http://192.168.100.6:8484/api/status', 'error']);
  await assert.rejects(findServer('http://localhost', async () => ({ ok: true, json: async () => ({ unrelated: true }) })), /Couldn't reach/);
  await assert.rejects(findServer(''), /Enter your/);
  assert.deepEqual(relaunchArgs(['electron', 'repo', '--server', 'http://localhost', '--local', '--user-data-dir=profile']), ['repo', '--user-data-dir=profile']);
});
