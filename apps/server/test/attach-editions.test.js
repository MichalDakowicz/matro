const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../../packages/core/server');
const { idFor } = require('../../../packages/core/server/scan');

test('attach-editions renames sub-season files onto standard episodes, migrates progress/subtitles/markers, cleans empty folders and enforces admin auth', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-attach-editions-'));
  const media = path.join(root, 'Media');
  const show = path.join(media, 'Shows', 'Neon Genesis Evangelion');
  const s01 = path.join(show, 'S01');
  const dc = path.join(show, 'DC');
  const specials = path.join(show, 'Specials');
  await fs.mkdir(s01, { recursive: true });
  await fs.mkdir(dc, { recursive: true });
  await fs.mkdir(specials, { recursive: true });

  for (const n of [21, 22, 23, 24]) {
    await fs.writeFile(path.join(s01, `S01E${n} Neon Genesis Evangelion (1995) [720p].mkv`), `std-${n}`);
    await fs.writeFile(path.join(dc, `DC ${n} Neon Genesis Evangelion (1995) [720p].mkv`), `dc-${n}`);
  }
  await fs.writeFile(path.join(dc, 'DC 21 Neon Genesis Evangelion (1995) [720p].en.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHi\n');
  await fs.writeFile(path.join(specials, 'S00E01 Special.mkv'), 'special');

  const { app, server, db, library } = createApp({ dataDir: path.join(root, 'data'), tmdb: { env: {} } });
  await library.addFolder(media);
  await app.createUser('head', 'attach-admin-pass', 'admin');
  await app.createUser('viewer', 'attach-viewer-pass', 'viewer');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    app.downloads.close();
    app.closePlayback();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const cookies = { admin: '', viewer: '' };
  async function call(who, method, route, body, extraHeaders = {}) {
    const headers = { 'x-matro': '1', ...extraHeaders };
    if (cookies[who]) headers.cookie = cookies[who];
    if (body !== undefined && typeof body !== 'string') headers['content-type'] = 'application/json';
    const res = await fetch(base + route, {
      method,
      headers,
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });
    const set = res.headers.get('set-cookie');
    if (set) cookies[who] = set.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }

  assert.equal((await call('admin', 'POST', '/api/login', { username: 'head', password: 'attach-admin-pass' })).status, 200);
  assert.equal((await call('viewer', 'POST', '/api/login', { username: 'viewer', password: 'attach-viewer-pass' })).status, 200);

  const before = (await call('admin', 'GET', '/api/library')).data;
  assert.ok(before.features.includes('attachEditions'));
  const groupId = before.items.find(i => i.group === 'Neon Genesis Evangelion').groupId;
  const stdByEp = ep => before.items.find(i => !i.seasonGroup && i.season === 1 && i.episode === ep);
  const dcByName = n => before.items.find(i => i.seasonGroup === 'DC' && i.path.includes(`DC ${n} `));
  const special = before.items.find(i => i.season === 0);

  // Seed watch progress (9:42 = 582s), a manual intro marker, and an uploaded subtitle on DC 21.
  const dc21Old = dcByName(21);
  assert.equal((await call('admin', 'PUT', '/api/state', {
    progress: { [dc21Old.id]: { position: 582, duration: 1740, completed: false, updated: Date.now() } },
    markers: { [dc21Old.id]: [{ type: 'intro', start: 5, end: 95, source: 'manual' }] }
  })).status, 200);
  const uploadRes = await fetch(`${base}/api/items/${dc21Old.id}/subtitles?name=Fan+EN&lang=en&kind=full&filename=fan.srt`, {
    method: 'POST',
    headers: { 'x-matro': '1', cookie: cookies.admin },
    body: '1\n00:00:00,000 --> 00:00:02,000\nHello\n'
  });
  assert.equal(uploadRes.status, 200);

  const attachments = [21, 22, 23, 24].map(n => ({ sourceId: dcByName(n).id, targetId: stdByEp(n).id }));

  // Viewer is rejected.
  assert.equal((await call('viewer', 'POST', `/api/admin/shows/${groupId}/attach-editions`, { label: "Director's Cut", attachments })).status, 403);
  // Validation checks.
  assert.equal((await call('admin', 'POST', `/api/admin/shows/${groupId}/attach-editions`, { label: '   ', attachments })).status, 400);
  assert.equal((await call('admin', 'POST', `/api/admin/shows/${groupId}/attach-editions`, {
    label: "Director's Cut",
    attachments: [{ sourceId: dc21Old.id, targetId: special.id }]
  })).status, 400);
  assert.equal((await call('admin', 'POST', `/api/admin/shows/${groupId}/attach-editions`, {
    label: "Director's Cut",
    attachments: [{ sourceId: dc21Old.id, targetId: stdByEp(21).id }, { sourceId: dcByName(22).id, targetId: stdByEp(21).id }]
  })).status, 409);

  // Perform the real attachment (4 of 9 files in the library move paths: >25%, must not trigger missing-file guard).
  const ok = await call('admin', 'POST', `/api/admin/shows/${groupId}/attach-editions`, {
    label: "Director's Cut",
    attachments
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data, { attached: 4, label: "Director's Cut" });

  // Files moved and renamed, sidecar renamed alongside, empty DC directory cleaned up.
  const expectedDc21 = path.join(s01, "S01E21 Neon Genesis Evangelion (1995) {edition-Director's Cut} [720p].mkv");
  const expectedSub = path.join(s01, "S01E21 Neon Genesis Evangelion (1995) {edition-Director's Cut} [720p].en.srt");
  assert.equal(await fs.readFile(expectedDc21, 'utf8'), 'dc-21');
  assert.match(await fs.readFile(expectedSub, 'utf8'), /Hi/);
  await assert.rejects(() => fs.stat(dc), { code: 'ENOENT' });

  const after = (await call('admin', 'GET', '/api/library')).data;
  assert.equal(after.scanStatus.errors.length, 0);
  assert.equal(after.items.filter(i => i.seasonGroup === 'DC').length, 0);

  for (const n of [21, 22, 23, 24]) {
    const pair = after.items.filter(i => i.groupId === groupId && i.season === 1 && i.episode === n);
    assert.equal(pair.length, 2, `episode ${n} has 2 editions`);
    assert.ok(pair[0].episodeEditionGroup && pair[0].episodeEditionGroup === pair[1].episodeEditionGroup);
    assert.deepEqual(pair.map(i => i.editionLabel).sort(), ['720p', "Director's Cut · 720p"]);
  }

  // Watch progress, manual markers, and uploaded subtitles migrated to the new item ID.
  const newDc21Id = idFor(expectedDc21);
  assert.equal(after.progress[dc21Old.id], undefined);
  assert.equal(after.progress[newDc21Id]?.position, 582);
  assert.equal(after.markers[newDc21Id]?.[0]?.type, 'intro');
  const migratedSubs = db.prepare('SELECT item_id, name FROM subtitles').all();
  assert.deepEqual(migratedSubs.map(r => ({ ...r })), [{ item_id: newDc21Id, name: 'Fan EN' }]);
});
