const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../../../packages/core/server');
const { suggestionSchema } = require('../../../packages/core/server/watch-suggestions-model');

const rpcError = message => Response.json({ code: 'P0001', message }, { status: 400 });
const rows = [
  { id: 'matrix', title: 'The Matrix', tmdbId: 603, editionGroup: 'matrix-editions' },
  { id: 'matrix-alt', title: 'The Matrix', tmdbId: 603, editionGroup: 'matrix-editions' },
  { id: 'thrones-2', title: 'Game of Thrones', tmdbId: 1399, season: 1, episode: 2 },
  { id: 'thrones-1', title: 'Game of Thrones', tmdbId: 1399, season: 1, episode: 1 },
  { id: 'thrones-special', title: 'Game of Thrones', tmdbId: 1399, season: 0, episode: 1 },
  { id: 'arrival', title: 'Arrival', tmdbId: 329865 },
  { id: 'primer', title: 'Primer' },
  { id: 'alien', title: 'Alien', tmdbId: 348 }
];

async function eventually(check) {
  for (let i = 0; i < 80; i++) {
    if (check()) return;
    await delay(25);
  }
  assert.ok(check(), 'Expected background sync to finish');
}

async function fixture(t, { rpc = {}, ollama, recommendations = [], enabled = true, catalog = rows } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-mnemo-'));
  const calls = [], tmdbCalls = [];
  let codes = 0;
  const defaults = {
    link_start: () => ({ code: `ABCD-${++codes}XYZ`, secret: 'claim-secret', expires_at: new Date(Date.now() + 600_000).toISOString() }),
    link_claim: () => ({ status: 'linked', token: 'linked-token', user_id: 'mnemo-user', display_name: 'Mnemo Viewer' }),
    link_pull: () => ({ now: new Date().toISOString(), items: [] }),
    link_revoke: () => ({ ok: true }),
    link_set_library: body => ({ count: body.p_items.length }),
    link_push_watch: body => ({ applied: body.p_events.map(event => event.event_id), duplicate: [], unknown: [] }),
    link_push_rating: () => ({ status: 'applied' })
  };
  const { app, server, db } = createApp({
    dataDir: root,
    mnemo: {
      url: enabled ? 'https://mnemo.example/' : '', anonKey: 'anon-key',
      fetchImpl: async (url, init) => {
        const name = new URL(url).pathname.replace('/rest/v1/rpc/', ''), body = JSON.parse(init.body);
        assert.equal(init.headers.apikey, 'anon-key');
        assert.equal(init.headers.Authorization, 'Bearer anon-key');
        assert.equal(init.method, 'POST');
        calls.push({ name, body });
        const result = await (rpc[name] || defaults[name])(body);
        return result instanceof Response ? result : Response.json(result);
      }
    },
    ollama: ollama ?? { url: '' },
    tmdb: { env: { TMDB_API_KEY: 'test-key' }, fetchImpl: async url => {
      const request = new URL(url);
      tmdbCalls.push(request.pathname);
      return Response.json({ results: request.pathname.endsWith('/recommendations') ? recommendations : [] });
    } }
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await app.tmdb.loaded;
  const ownerId = await app.createUser('head', 'correct horse', 'admin');
  const viewerId = await app.createUser('viewer', 'correct horse', 'viewer');
  const metadata = {};
  const media = path.join(root, 'media');
  await fs.mkdir(media);
  db.prepare('INSERT INTO folders (id, path, added) VALUES (1, ?, 1)').run(media);
  const insert = db.prepare(`INSERT INTO items (id, folder_id, path, title, group_id, group_title, kind, season, episode, size, mtime, added, edition_group)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?)`);
  for (const { id, title, tmdbId, season, episode, editionGroup } of catalog) {
    const kind = season === undefined ? 'movie' : 'show', group = kind === 'show' ? 'thrones' : id;
    insert.run(id, path.join(media, id + '.mp4'), title, group, title, kind, season ?? null, episode ?? null, editionGroup ?? null);
    if (tmdbId) metadata[kind === 'show' ? group : editionGroup || id] = { tmdbId, type: kind === 'show' ? 'tv' : 'movie', title, year: '1999' };
  }
  app.tmdb.snapshot = () => metadata;
  app.tmdb.sync = () => {};
  app.scanner.refresh = () => {};
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokens = { owner: app.auth.create(ownerId), viewer: app.auth.create(viewerId) };
  async function call(who, method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method, headers: { 'x-matro': '1', ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  }
  async function link(who) {
    assert.equal((await call(who, 'POST', '/api/mnemo/link')).status, 200);
    assert.equal((await call(who, 'POST', '/api/mnemo/link/poll')).data.status, 'linked');
    await call(who, 'GET', '/api/mnemo/title/movie:603');
  }
  return { app, db, base, calls, tmdbCalls, call, link, ownerId, viewerId };
}

test('links start, poll, claim and revoke within the signed-in account', async t => {
  let approved = false;
  const { app, db, base, calls, call, ownerId } = await fixture(t, { rpc: {
    link_claim: () => approved
      ? { status: 'linked', token: 'owner-token', user_id: 'mnemo-owner', display_name: 'Mnemo Owner' }
      : { status: 'pending' }
  } });
  assert.equal((await call(null, 'GET', '/api/mnemo')).status, 401);
  assert.equal((await call('owner', 'POST', '/api/mnemo/link', undefined, { Origin: 'https://elsewhere.test' })).status, 403);
  const { data: started } = await call('owner', 'POST', '/api/mnemo/link');
  assert.equal(started.code, 'ABCD-1XYZ');
  assert.equal(started.approveUrl, 'https://log-mnemo.web.app/link?code=ABCD-1XYZ');
  assert.ok(Date.parse(started.expiresAt) > Date.now());
  assert.deepEqual(calls[0], { name: 'link_start', body: { p_app: 'matro', p_label: 'head', p_server_url: base } });
  assert.deepEqual((await call('owner', 'POST', '/api/mnemo/link/poll')).data, { status: 'pending' });
  assert.deepEqual(calls[1].body, { p_code: started.code, p_secret: 'claim-secret' });
  assert.deepEqual((await call('viewer', 'POST', '/api/mnemo/link/poll')).data, { status: 'expired' });
  approved = true;
  const claimed = await call('owner', 'POST', '/api/mnemo/link/poll');
  assert.equal(claimed.data.status, 'linked');
  assert.equal(claimed.data.name, 'Mnemo Owner');
  assert.equal('token' in claimed.data, false);
  assert.equal(db.prepare('SELECT pending_secret FROM mnemo_links WHERE user_id = ?').get(ownerId).pending_secret, null);
  await eventually(() => calls.some(call => call.name === 'link_set_library'));
  const published = () => calls.filter(call => call.name === 'link_set_library');
  assert.deepEqual(published()[0].body.p_items, [
    { type: 'movie', tmdb_id: 329865 }, { type: 'movie', tmdb_id: 348 }, { type: 'movie', tmdb_id: 603 }, { type: 'tv', tmdb_id: 1399 }
  ]);
  const emptyFolder = path.join(app.dataDir, 'empty');
  await fs.mkdir(emptyFolder);
  const previous = published().length;
  assert.equal((await app.library.addFolder(emptyFolder)).ok, true);
  await eventually(() => published().length > previous);
  assert.deepEqual((await call('owner', 'GET', '/api/resolve/movie%3A603')).data, { key: 'movie:603', itemIds: ['matrix-alt', 'matrix'] });
  assert.deepEqual((await call('owner', 'GET', '/api/resolve/tv:1399:s1')).data.itemIds, ['thrones-1', 'thrones-2']);
  assert.deepEqual((await call('owner', 'GET', '/api/resolve/movie:123')).data.itemIds, []);
  assert.equal((await call('viewer', 'GET', '/api/library')).data.mnemo.linked, false);
  assert.equal((await call('viewer', 'DELETE', '/api/mnemo/link')).data.linked, false);
  assert.equal((await call('owner', 'GET', '/api/mnemo')).data.linked, true);
  assert.equal((await call('owner', 'DELETE', '/api/mnemo/link')).data.linked, false);
  assert.deepEqual(calls.filter(call => call.name === 'link_revoke').map(call => call.body), [{ p_token: 'owner-token' }]);
});

test('a consumed claim without a token can be restarted and a remotely revoked link is cleared', async t => {
  let claimLost = true, revoked = false;
  const { call, link } = await fixture(t, { rpc: {
    link_claim: () => claimLost ? { status: 'linked' } : { status: 'linked', token: 'new-token', user_id: 'mnemo-user' },
    link_pull: () => revoked ? rpcError('invalid_link') : { now: new Date().toISOString(), items: [] }
  } });
  await call('owner', 'POST', '/api/mnemo/link');
  const lost = await call('owner', 'POST', '/api/mnemo/link/poll');
  assert.equal(lost.status, 409);
  assert.equal(lost.data.code, 'mnemo-claim-lost');
  assert.equal((await call('owner', 'POST', '/api/mnemo/link')).data.code, 'ABCD-2XYZ');
  claimLost = false;
  await link('owner');
  revoked = true;
  assert.equal((await call('owner', 'GET', '/api/mnemo/title/movie:603')).data.linked, false);
});

test('unknown watches and ratings retry after a pull using the same events and overlapping cursor', async t => {
  let known = false;
  const cursor = '2026-12-02T18:00:00.123456Z';
  const { db, calls, call, link, ownerId } = await fixture(t, { rpc: {
    link_pull: () => ({ now: cursor, items: [] }),
    link_push_watch: body => ({
      applied: known ? body.p_events.map(event => event.event_id) : [],
      duplicate: [], unknown: known ? [] : body.p_events.map(event => event.event_id)
    }),
    link_push_rating: () => ({ status: known ? 'applied' : 'unknown' })
  } });
  await link('owner');
  const progress = { matrix: { position: 99, duration: 100, completed: true, updated: Date.now() } };
  await call('owner', 'PUT', '/api/state', { progress }, { 'x-matro-account': String(ownerId) });
  await call('owner', 'PUT', '/api/state', { progress }, { 'x-matro-account': String(ownerId) });
  await call('owner', 'PUT', '/api/ratings/movie:603', { value: 4.7 });
  const pending = () => db.prepare('SELECT kind, state, attempts FROM mnemo_outbox ORDER BY kind').all().map(row => ({ ...row }));
  await eventually(() => pending().length === 2 && pending().every(row => row.state === 'unknown'));
  assert.deepEqual(pending(), [{ kind: 'rating', state: 'unknown', attempts: 1 }, { kind: 'watch', state: 'unknown', attempts: 1 }]);
  await call('viewer', 'PATCH', '/api/progress', { ids: ['arrival'], completed: true });
  await call('owner', 'PATCH', '/api/progress', { ids: ['thrones-special', 'primer'], completed: true });
  assert.equal(pending().length, 2);
  known = true;
  const login = await call(null, 'POST', '/api/login', { username: 'head', password: 'correct horse' });
  assert.equal(login.status, 200);
  await eventually(() => pending().length === 0);
  const attempts = calls.filter(call => call.name === 'link_push_watch').map(call => call.body.p_events);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0][0].tmdb_id, 603);
  assert.deepEqual(calls.filter(call => call.name === 'link_push_rating').map(call => call.body.p_value), [4.7, 4.7]);
  assert.equal(calls.findLast(call => call.name === 'link_pull').body.p_since, '2026-12-02T17:59:55.123Z');
});

test('one rejected event does not block a watch batch, and invalid ratings leave the outbox', async t => {
  const batches = [], applied = [];
  const { db, call, link } = await fixture(t, { rpc: {
    link_push_watch: ({ p_events }) => {
      batches.push(p_events.map(event => event.tmdb_id));
      if (p_events.some(event => event.tmdb_id === 603)) return rpcError('invalid_input');
      applied.push(...p_events);
      return { applied: p_events.map(event => event.event_id), duplicate: [], unknown: [] };
    },
    link_push_rating: () => rpcError('invalid_input')
  } });
  await link('owner');
  assert.equal((await call('owner', 'PATCH', '/api/progress', { ids: ['matrix', 'thrones-1'], completed: true })).status, 200);
  assert.equal((await call('owner', 'PUT', '/api/ratings/movie:603', { value: 1.4 })).status, 200);
  await eventually(() => db.prepare('SELECT COUNT(*) AS n FROM mnemo_outbox').get().n === 0);
  assert.deepEqual(batches, [[603, 1399], [603], [1399]]);
  assert.equal(applied[0].season, 1);
  assert.equal(applied[0].episode, 1);
  assert.equal((await call('owner', 'GET', '/api/mnemo')).data.linked, true);
});

test('ratings work unlinked, validate the title and score, and merge newer pulled values including clears', async t => {
  let items = [];
  const { call, link } = await fixture(t, { rpc: { link_pull: () => ({ now: new Date().toISOString(), items }) } });
  const rate = (key, body, who = 'owner') => call(who, 'PUT', '/api/ratings/' + encodeURIComponent(key), body);
  for (const value of [-1, 5.1, 2.37, '2', undefined]) assert.equal((await rate('movie:603', { value })).status, 400);
  for (const key of ['603', 'movie:001', 'tv:1399:s01', 'movie:603:s1', 'foo:3', 'movie:603\n']) assert.equal((await rate(key, { value: 1 })).status, 400);
  assert.equal((await rate('movie:603', { value: 1, updated: 'yesterday' })).status, 400);
  const updated = Date.now() - 10_000;
  assert.deepEqual((await rate('movie:603', { value: 0, updated })).data.rating, { value: 0, updated });
  assert.deepEqual((await rate('movie:603', { value: 2, updated: updated - 1 })).data.rating, { value: 0, updated });
  const localClear = (await rate('movie:603', { value: null, updated: updated + 1 })).data.rating;
  assert.deepEqual(localClear, { value: null, updated: updated + 1 });
  assert.equal((await rate('movie:603', { value: 2 }, 'viewer')).data.rating.value, 2);
  items = [
    { tmdb_id: 603, type: 'movie', rating: 4, updated_at: new Date(updated).toISOString() },
    { tmdb_id: 1399, type: 'tv', rating: 5, season_ratings: { 1: 3.7 }, updated_at: new Date(updated + 2).toISOString() }
  ];
  await link('owner');
  assert.deepEqual((await call('owner', 'GET', '/api/library')).data.ratings, {
    'movie:603': localClear, 'tv:1399': { value: 5, updated: updated + 2 }, 'tv:1399:s1': { value: 3.7, updated: updated + 2 }
  });
  items = [
    { tmdb_id: 603, type: 'movie', rating: 4.1, updated_at: new Date(updated + 3).toISOString() },
    { tmdb_id: 1399, type: 'tv', rating: null, season_ratings: {}, updated_at: new Date(updated + 3).toISOString() }
  ];
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/movie:603')).data.rating, { value: 4.1, updated: updated + 3 });
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/tv:1399:s1')).data.rating, { value: null, updated: updated + 3 });
  assert.equal((await call('viewer', 'GET', '/api/library')).data.ratings['movie:603'].value, 2);
});

test('Ollama schema enums contain only candidate keys and handle empty candidate pools', () => {
  const properties = suggestionSchema([{ key: 'movie:603' }, { key: 'local:primer' }], [{ key: 'tv:1399' }]).properties;
  assert.deepEqual(properties.picks.items.properties.key.enum, ['movie:603', 'local:primer']);
  assert.deepEqual(properties.discover.items.properties.key.enum, ['tv:1399']);
  assert.equal(properties.picks.maxItems, 2);
  assert.equal(properties.discover.maxItems, 1);
  assert.equal(suggestionSchema([], []).properties.picks.maxItems, 0);
});

test('what to watch falls back on timeout, prefers continuation, and keeps recommendations per account', async t => {
  const prompts = [];
  const { call, calls, tmdbCalls } = await fixture(t, {
    enabled: false,
    recommendations: [
      { id: 603, title: 'The Matrix', release_date: '1999-01-01' },
      { id: 348, title: 'Alien', release_date: '1979-01-01' },
      { id: 14337, title: 'Primer', release_date: '2004-01-01' },
      { id: 335984, title: 'Blade Runner 2049', release_date: '2017-01-01' }
    ],
    ollama: { url: 'http://ollama.example', timeoutMs: 20, fetchImpl: async (url, init) => {
      assert.equal(url, 'http://ollama.example/api/chat');
      const payload = JSON.parse(init.body);
      prompts.push(payload);
      assert.equal(payload.model, 'gemma4:e4b');
      assert.equal(payload.think, 'low');
      assert.equal(payload.stream, false);
      assert.equal(payload.keep_alive, '15m');
      assert.equal(payload.options.num_ctx, 8192);
      await delay(1000, undefined, { signal: init.signal });
    } }
  });
  assert.equal((await call('owner', 'GET', '/api/mnemo')).data.enabled, false);
  assert.equal((await call('owner', 'POST', '/api/mnemo/link')).status, 503);
  await call('owner', 'PUT', '/api/state', { progress: {
    matrix: { position: 100, duration: 100, completed: true, updated: Date.now() },
    arrival: { position: 20, duration: 100, completed: false, updated: Date.now() }
  } });
  const { data: owner } = await call('owner', 'POST', '/api/what-to-watch');
  assert.equal(owner.source, 'fallback');
  assert.equal(owner.picks[0].key, 'movie:329865');
  assert.equal(owner.picks.some(pick => pick.key === 'movie:603'), false);
  assert.deepEqual(owner.discover.map(pick => pick.key), ['movie:335984']);
  assert.equal(owner.canSearchDownloads, true);
  assert.equal(owner.canRequest, false);
  assert.ok(tmdbCalls.includes('/3/movie/603/recommendations'));
  assert.deepEqual(prompts[0].format.properties.discover.items.properties.key.enum, ['movie:335984']);
  assert.deepEqual((await call('owner', 'POST', '/api/what-to-watch')).data, owner);
  assert.equal(prompts.length, 1);
  const { data: viewer } = await call('viewer', 'POST', '/api/what-to-watch');
  assert.equal(viewer.canSearchDownloads, false);
  assert.equal(viewer.canRequest, true);
  assert.deepEqual(viewer.discover, []);
  assert.equal(prompts.length, 2);
  assert.equal(JSON.parse(prompts[1].messages[1].content).history.length, 0);
  assert.deepEqual(calls, []);
  const { data: excluded } = await call('owner', 'POST', '/api/what-to-watch', { exclude: ['movie:329865', 'movie:335984'] });
  assert.ok(excluded.picks.every(pick => pick.key !== 'movie:329865'));
  assert.deepEqual(excluded.discover, []);
});

test('Ollama retries with boolean thinking and accepts only known candidates', async t => {
  const thinking = [];
  let hallucinate = false;
  const { call } = await fixture(t, { ollama: { url: 'http://ollama.example', fetchImpl: async (_url, init) => {
    const { think, format } = JSON.parse(init.body);
    thinking.push(think);
    if (think === 'low') return Response.json({ error: 'This model does not support thinking levels' }, { status: 400 });
    const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'A short reason.' }));
    if (hallucinate) picks[0].key = 'movie:999';
    return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
  } } });
  const { data } = await call('owner', 'POST', '/api/what-to-watch');
  assert.deepEqual(thinking, ['low', true]);
  assert.equal(data.source, 'ollama');
  assert.equal(data.picks.length, 3);
  assert.ok(data.picks.every(pick => pick.reason === 'A short reason.'));
  hallucinate = true;
  const { data: fallback } = await call('owner', 'POST', '/api/what-to-watch', { exclude: ['movie:603'] });
  assert.equal(fallback.source, 'fallback');
  assert.ok(fallback.picks.every(pick => pick.key !== 'movie:999'));
});
