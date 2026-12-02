const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../../../packages/core/server');
const { suggestionSchema, buildPrompt, modelSuggestions } = require('../../../packages/core/server/watch-suggestions-model');

const rpcError = message => Response.json({ code: 'P0001', message }, { status: 400 });
const scores = (overall = null, rest) => ({ overall, story: null, acting: null, ending: null, enjoyment: null, ...rest });
const rating = (overall = null, updated, rest) => ({ ...scores(overall, rest), updated });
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

async function fixture(t, { rpc = {}, ollama, recommendations = [], enabled = true, catalog = rows, publicUrl } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-mnemo-'));
  const calls = [], tmdbCalls = [];
  let codes = 0, cursors = 0, offset = 0;
  const clock = () => Date.now() + offset;
  const advance = ms => { offset += ms; };
  const defaults = {
    link_start: () => ({ code: `ABCD-${++codes}XYZ`, secret: 'claim-secret', expires_at: new Date(clock() + 600_000).toISOString() }),
    link_claim: () => ({ status: 'linked', token: 'linked-token', user_id: 'mnemo-user', display_name: 'Mnemo Viewer' }),
    link_pull: () => ({ cursor: String(++cursors), items: [] }),
    link_revoke: () => ({ ok: true }),
    link_set_library: body => ({ count: body.p_items.length }),
    link_push_watch: body => ({ applied: body.p_events.map(event => event.event_id), duplicate: [], unknown: [] }),
    link_push_rating: () => ({ status: 'applied' })
  };
  const options = {
    dataDir: root,
    mnemo: {
      url: enabled ? 'https://mnemo.example/' : '', anonKey: 'anon-key', clock, publicUrl,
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
    ollama: { url: '', clock, ...ollama },
    tmdb: { env: { TMDB_API_KEY: 'test-key' }, fetchImpl: async url => {
      const request = new URL(url);
      tmdbCalls.push(request.pathname);
      return Response.json({ results: request.pathname.endsWith('/recommendations') ? recommendations : [] });
    } }
  };
  let { app, server, db } = createApp(options);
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
  let base;
  async function listen() {
    app.tmdb.snapshot = () => metadata;
    app.tmdb.sync = () => {};
    app.scanner.refresh = () => {};
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  await listen();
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
    await app.mnemo.pull(who === 'owner' ? ownerId : viewerId);
  }
  async function restart() {
    await new Promise(resolve => server.close(resolve));
    db.close();
    ({ app, server, db } = createApp(options));
    await listen();
    return { app, db };
  }
  return { app, db, base, calls, tmdbCalls, call, link, ownerId, viewerId, clock, advance, restart, tokens, metadata };
}

test('links start, poll, claim and revoke within the signed-in account', async t => {
  let approved = false;
  const { app, db, base, calls, call, ownerId, advance } = await fixture(t, { rpc: {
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
  advance(2000);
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
  await app.mnemo.pull(ownerId);
  assert.equal(published().length, previous);
  assert.deepEqual((await call('owner', 'GET', '/api/resolve/movie%3A603')).data, { key: 'movie:603', itemIds: ['matrix-alt', 'matrix'] });
  assert.deepEqual((await call('owner', 'GET', '/api/resolve/tv:1399:s1')).data.itemIds, ['thrones-1', 'thrones-2']);
  assert.deepEqual((await call('owner', 'GET', '/api/resolve/movie:123')).data.itemIds, []);
  assert.equal((await call('viewer', 'GET', '/api/library')).data.mnemo.linked, false);
  assert.equal((await call('viewer', 'DELETE', '/api/mnemo/link')).data.linked, false);
  assert.equal((await call('owner', 'GET', '/api/mnemo')).data.linked, true);
  const unlinked = (await call('owner', 'DELETE', '/api/mnemo/link')).data;
  assert.equal(unlinked.linked, false);
  assert.equal(unlinked.remoteRevoked, true);
  assert.deepEqual(calls.filter(call => call.name === 'link_revoke').map(call => call.body), [{ p_token: 'owner-token' }]);
});

test('a consumed claim without a token can be restarted and a remotely revoked link is cleared', async t => {
  let claimLost = true, revoked = false;
  const { app, call, link, ownerId, advance } = await fixture(t, { rpc: {
    link_claim: () => claimLost ? { status: 'linked' } : { status: 'linked', token: 'new-token', user_id: 'mnemo-user' },
    link_pull: () => revoked ? rpcError('invalid_link') : { cursor: '1', items: [] }
  } });
  await call('owner', 'POST', '/api/mnemo/link');
  const lost = await call('owner', 'POST', '/api/mnemo/link/poll');
  assert.equal(lost.status, 409);
  assert.equal(lost.data.code, 'mnemo-claim-lost');
  assert.equal((await call('owner', 'POST', '/api/mnemo/link')).data.code, 'ABCD-2XYZ');
  claimLost = false;
  await link('owner');
  revoked = true;
  advance(60_000);
  await call('owner', 'GET', '/api/mnemo/title/movie:603');
  await app.mnemo.pull(ownerId);
  assert.equal((await call('owner', 'GET', '/api/mnemo')).data.linked, false);
});

test('unknown watches and ratings retry only on a periodic pull using the same events and opaque cursor', async t => {
  let known = false;
  const cursor = '9007199254740993999';
  const { app, db, calls, call, link, ownerId } = await fixture(t, { rpc: {
    link_pull: () => ({ cursor, items: [] }),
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
  await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7, story: 4 });
  const pending = () => db.prepare('SELECT kind, state, attempts FROM mnemo_outbox ORDER BY kind').all().map(row => ({ ...row }));
  await eventually(() => pending().length === 2 && pending().every(row => row.state === 'unknown'));
  assert.deepEqual(pending(), [{ kind: 'rating', state: 'unknown', attempts: 1 }, { kind: 'watch', state: 'unknown', attempts: 1 }]);
  await call('viewer', 'PATCH', '/api/progress', { ids: ['arrival'], completed: true });
  await call('owner', 'PATCH', '/api/progress', { ids: ['thrones-special', 'primer'], completed: true });
  assert.equal(pending().length, 2);
  known = true;
  const login = await call(null, 'POST', '/api/login', { username: 'head', password: 'correct horse' });
  assert.equal(login.status, 200);
  await app.mnemo.pull(ownerId);
  assert.equal(pending().length, 2);
  await app.mnemo.pull(ownerId, { periodic: true });
  await eventually(() => pending().length === 0);
  const attempts = calls.filter(call => call.name === 'link_push_watch').map(call => call.body.p_events);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(attempts[0][0].tmdb_id, 603);
  assert.deepEqual(calls.filter(call => call.name === 'link_push_rating').map(call => call.body.p_ratings), [scores(4.7, { story: 4 }), scores(4.7, { story: 4 })]);
  const pulls = calls.filter(call => call.name === 'link_pull').map(call => call.body);
  assert.deepEqual(pulls[0], { p_token: 'linked-token', p_cursor: null });
  assert.ok(pulls.slice(1).length && pulls.slice(1).every(body => body.p_cursor === cursor));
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
  assert.equal((await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 1.4 })).status, 200);
  await eventually(() => db.prepare('SELECT COUNT(*) AS n FROM mnemo_outbox').get().n === 0);
  assert.deepEqual(batches, [[603, 1399], [603], [1399]]);
  assert.equal(applied[0].season, 1);
  assert.equal(applied[0].episode, 1);
  assert.equal((await call('owner', 'GET', '/api/mnemo')).data.linked, true);
});

test('ratings work unlinked, validate scoring steps, and merge newer pulled scorecards and clears', async t => {
  let items = [];
  const { app, call, link, ownerId } = await fixture(t, { rpc: { link_pull: () => ({ cursor: '1', items }) } });
  const rate = (key, body, who = 'owner') => call(who, 'PUT', '/api/ratings/' + encodeURIComponent(key), body);
  for (const overall of [-1, 5.1, 2.37, '2', undefined]) assert.equal((await rate('movie:603', { overall })).status, 400);
  for (const key of ['603', 'movie:001', 'tv:1399:s01', 'tv:1399:s1000', 'movie:603:s1', 'foo:3', 'movie:603\n']) assert.equal((await rate(key, { overall: 1 })).status, 400);
  assert.equal((await rate('movie:603', { overall: 1, updated: 'yesterday' })).status, 400);
  assert.equal((await rate('movie:603', { story: 2.1 })).status, 400);
  assert.equal((await rate('tv:1399', { story: 2 })).status, 400);
  const updated = Date.now() - 10_000;
  assert.deepEqual((await rate('movie:603', { overall: 0, story: 2.5, updated })).data.rating, rating(null, updated, { story: 2.5 }));
  assert.deepEqual((await rate('movie:603', { overall: 2, updated: updated - 1 })).data.rating, rating(null, updated, { story: 2.5 }));
  const localClear = (await rate('movie:603', { story: null, updated: updated + 1 })).data.rating;
  assert.deepEqual(localClear, rating(null, updated + 1));
  assert.equal((await rate('movie:603', { overall: 2 }, 'viewer')).data.rating.overall, 2);
  items = [
    { tmdb_id: 603, type: 'movie', ratings: scores(4), updated_at: new Date(updated).toISOString() },
    { tmdb_id: 1399, type: 'tv', ratings: scores(5), season_ratings: { 1: { overall: 3.7, ending: 4.5 }, 2: 3.5 }, updated_at: new Date(updated + 2).toISOString() }
  ];
  await link('owner');
  assert.deepEqual((await call('owner', 'GET', '/api/library')).data.ratings, {
    'movie:603': localClear, 'tv:1399': rating(5, updated + 2),
    'tv:1399:s1': rating(3.7, updated + 2, { ending: 4.5 }), 'tv:1399:s2': rating(3.5, updated + 2)
  });
  items = [
    { tmdb_id: 603, type: 'movie', ratings: scores(4.1, { acting: 5 }), updated_at: new Date(updated + 3).toISOString() },
    { tmdb_id: 1399, type: 'tv', ratings: scores(), season_ratings: {}, updated_at: new Date(updated + 3).toISOString() }
  ];
  await app.mnemo.pull(ownerId);
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/movie:603')).data.rating, rating(4.1, updated + 3, { acting: 5 }));
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/tv:1399:s1')).data.rating, rating(null, updated + 3));
  assert.equal((await call('viewer', 'GET', '/api/library')).data.ratings['movie:603'].overall, 2);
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
  assert.equal(owner.cached, false);
  assert.deepEqual((await call('owner', 'POST', '/api/what-to-watch')).data, { ...owner, cached: true });
  assert.equal(prompts.length, 1);
  const { data: viewer } = await call('viewer', 'POST', '/api/what-to-watch');
  assert.equal(viewer.canSearchDownloads, false);
  assert.equal(viewer.canRequest, true);
  assert.deepEqual(viewer.discover, []);
  assert.equal(prompts.length, 2);
  assert.equal(JSON.parse(prompts[1].messages[1].content).history.length, 0);
  assert.deepEqual(calls, []);
  const { data: excluded } = await call('owner', 'POST', '/api/what-to-watch', { another: true, exclude: ['movie:329865', 'movie:335984'] });
  assert.ok(excluded.picks.every(pick => pick.key !== 'movie:329865'));
  assert.deepEqual(excluded.discover, []);
  assert.equal(tmdbCalls.filter(route => route === '/3/movie/603/recommendations').length, 1);
});

test('Ollama retries with boolean thinking and accepts only known candidates', async t => {
  const thinking = [];
  let hallucinate = false;
  const { call } = await fixture(t, { ollama: { url: 'http://ollama.example', fetchImpl: async (_url, init) => {
    const { think, format } = JSON.parse(init.body);
    thinking.push(think);
    if (think !== undefined) return Response.json({ error: 'Thinking is not supported with this value' }, { status: 400 });
    const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'A short reason.' }));
    if (hallucinate) picks[0].key = 'movie:999';
    return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
  } } });
  const { data } = await call('owner', 'POST', '/api/what-to-watch');
  assert.deepEqual(thinking, ['low', true, undefined]);
  assert.equal(data.source, 'ollama');
  assert.equal(data.picks.length, 3);
  assert.ok(data.picks.every(pick => pick.reason === 'A short reason.'));
  hallucinate = true;
  const { data: fallback } = await call('owner', 'POST', '/api/what-to-watch', { another: true, exclude: ['movie:603'] });
  assert.equal(fallback.source, 'fallback');
  assert.ok(fallback.picks.every(pick => pick.key !== 'movie:999'));
});

test('public URL overrides the request host and rate-limited link polls wait two seconds', async t => {
  let limited = true;
  const { call, calls, advance, clock } = await fixture(t, { publicUrl: 'https://matro.example:8443/', rpc: {
    link_start: () => limited ? rpcError('rate_limited') : { code: 'ABCD-WXYZ', secret: 'claim-secret', expires_at: new Date(clock() + 600_000).toISOString() },
    link_claim: () => rpcError('rate_limited')
  } });
  const first = await call('owner', 'POST', '/api/mnemo/link');
  assert.equal(first.status, 429);
  assert.equal(first.data.code, 'rate_limited');
  assert.equal(calls[0].body.p_server_url, 'https://matro.example:8443');
  limited = false;
  assert.equal((await call('owner', 'POST', '/api/mnemo/link')).status, 200);
  const poll = () => call('owner', 'POST', '/api/mnemo/link/poll');
  assert.equal((await poll()).data.code, 'rate_limited');
  assert.equal((await poll()).status, 429);
  assert.equal(calls.filter(entry => entry.name === 'link_claim').length, 1);
  advance(2000);
  assert.equal((await poll()).status, 429);
  assert.equal(calls.filter(entry => entry.name === 'link_claim').length, 2);
});

test('title open returns cached scores without waiting, protects pending scores, and throttles refresh', async t => {
  let remote = [], hold;
  const { app, db, call, calls, link, ownerId, advance } = await fixture(t, { rpc: {
    link_pull: async () => {
      if (hold) await hold;
      return { cursor: '463', items: remote };
    },
    link_push_rating: () => ({ status: 'unknown' })
  } });
  await link('owner');
  const { data: local } = await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7, story: 4.5 });
  await eventually(() => db.prepare('SELECT state FROM mnemo_outbox').get()?.state === 'unknown');
  const initialPulls = calls.filter(entry => entry.name === 'link_pull').length;
  remote = [
    { type: 'movie', tmdb_id: 603, ratings: scores(1, { story: 2 }), updated_at: new Date(local.rating.updated + 1000).toISOString() },
    { type: 'movie', tmdb_id: 348, ratings: scores(4.2), updated_at: new Date(local.rating.updated + 1000).toISOString() }
  ];
  const gate = Promise.withResolvers();
  hold = gate.promise;
  t.after(() => gate.resolve());
  advance(60_000);
  const detail = await call('owner', 'GET', '/api/mnemo/title/movie:603');
  assert.deepEqual(detail.data.rating, local.rating);
  for (let i = 0; i < 3; i++) await call('owner', 'GET', '/api/mnemo/title/movie:348');
  assert.equal(calls.filter(entry => entry.name === 'link_pull').length, initialPulls + 1);
  hold = null;
  gate.resolve();
  await app.mnemo.pull(ownerId);
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/movie:603')).data.rating, local.rating);
  assert.equal((await call('owner', 'GET', '/api/mnemo/title/movie:348')).data.rating.overall, 4.2);
  assert.equal(calls.filter(entry => entry.name === 'link_push_rating').length, 1);
  const revision = db.prepare('SELECT version FROM watch_suggestions WHERE user_id = ?');
  const version = revision.get(ownerId).version;
  await app.mnemo.pull(ownerId);
  assert.equal(revision.get(ownerId).version, version, 'a repeated cursor item cannot invalidate again');
});

test('state, opaque cursor, suggestions, and watch backoff survive a restart', async t => {
  let failWatch = true;
  const { db, calls, call, clock, advance, link, restart, ownerId } = await fixture(t, { rpc: {
    link_pull: () => ({ cursor: '9007199254740993999', items: [] }),
    link_push_watch: ({ p_events }) => failWatch ? new Response('{}', { status: 503 }) : { applied: p_events.map(event => event.event_id) }
  } });
  await link('owner');
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: true });
  const outbox = 'SELECT id, attempts, next_at FROM mnemo_outbox';
  await eventually(() => db.prepare(outbox).get()?.attempts === 1);
  const pending = { ...db.prepare(outbox).get() };
  assert.ok(pending.next_at >= clock() + 29_000 && pending.next_at <= clock() + 30_000);
  const { data: original } = await call('owner', 'POST', '/api/what-to-watch');
  const reopened = await restart();
  assert.deepEqual({ ...reopened.db.prepare(outbox).get() }, pending);
  const { data: cached } = await call('owner', 'POST', '/api/what-to-watch');
  assert.deepEqual(cached, { ...original, cached: true });
  await reopened.app.mnemo.pull(ownerId);
  assert.equal(calls.findLast(entry => entry.name === 'link_pull').body.p_cursor, '9007199254740993999');
  await reopened.app.mnemo.flush(ownerId);
  assert.equal(calls.filter(entry => entry.name === 'link_push_watch').length, 1);
  advance(31_000);
  await reopened.app.mnemo.flush(ownerId);
  const repeated = reopened.db.prepare(outbox).get();
  assert.equal(repeated.attempts, 2);
  assert.ok(repeated.next_at >= clock() + 59_000 && repeated.next_at <= clock() + 60_000);
  failWatch = false;
  advance(60_001);
  await reopened.app.mnemo.flush(ownerId);
  assert.equal(reopened.db.prepare(outbox).get(), undefined);
  assert.ok(calls.filter(entry => entry.name === 'link_push_watch').every(entry => entry.body.p_events[0].event_id === pending.id));
});

test('an old in-flight invalid_link cannot unlink a replacement and another account can fail independently', async t => {
  let claims = 0;
  const old = Promise.withResolvers();
  const { app, calls, call, link, ownerId, viewerId, advance } = await fixture(t, { rpc: {
    link_claim: () => ({ status: 'linked', token: `token-${++claims}`, user_id: `mnemo-${claims}` }),
    link_push_watch: ({ p_token, p_events }) => {
      if (p_token === 'token-1') return old.promise;
      if (p_token === 'token-2') return rpcError('invalid_link');
      return { applied: p_events.map(event => event.event_id) };
    }
  } });
  t.after(() => old.resolve(rpcError('invalid_link')));
  await link('owner');
  await link('viewer');
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: true });
  await eventually(() => calls.some(entry => entry.name === 'link_push_watch' && entry.body.p_token === 'token-1'));
  const oldFlush = app.mnemo.flush(ownerId);
  await call('viewer', 'PATCH', '/api/items/alien/progress', { completed: true });
  await eventually(() => !app.mnemo.status(viewerId).linked);
  assert.equal(app.mnemo.status(ownerId).linked, true);
  assert.equal((await call('owner', 'DELETE', '/api/mnemo/link')).data.remoteRevoked, true);
  await link('owner');
  advance(60_001);
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: false });
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: true });
  await eventually(() => calls.some(entry => entry.name === 'link_push_watch' && entry.body.p_token === 'token-3'));
  old.resolve(rpcError('invalid_link'));
  await oldFlush;
  assert.equal(app.mnemo.status(ownerId).linked, true);
});

test('local unlink works during an outage and deletion revokes without leaking a reused user ID', async t => {
  let claims = 0, outage = false;
  const { app, db, calls, call, link, tokens, viewerId } = await fixture(t, { rpc: {
    link_claim: () => ({ status: 'linked', token: `token-${++claims}`, user_id: `mnemo-${claims}` }),
    link_revoke: () => {
      if (outage) throw new Error('offline');
      return { ok: true };
    }
  } });
  await link('owner');
  outage = true;
  const { data: local } = await call('owner', 'DELETE', '/api/mnemo/link');
  assert.equal(local.remoteRevoked, false);
  assert.equal(local.linked, false);
  outage = false;
  await link('viewer');
  const oldViewer = db.prepare('SELECT account_key, hash FROM users WHERE id = ?').get(viewerId);
  await call('viewer', 'PUT', '/api/state', { progress: { arrival: { position: 9, duration: 100, updated: Date.now() } } });
  const initial = (await call('viewer', 'POST', '/api/what-to-watch')).data;
  assert.equal(initial.picks[0].key, 'movie:329865');
  assert.equal((await call('owner', 'DELETE', `/api/admin/users/${viewerId}`)).data.remoteRevoked, true);
  assert.equal((await call('viewer', 'GET', '/api/mnemo')).status, 401);
  db.prepare("INSERT INTO users (id, username, hash, role, created, account_key) VALUES (?, 'replacement', ?, 'viewer', 1, lower(hex(randomblob(16))))")
    .run(viewerId, oldViewer.hash);
  tokens.viewer = app.auth.create(viewerId);
  const replacement = (await call('viewer', 'POST', '/api/what-to-watch')).data;
  assert.equal(replacement.cached, false);
  assert.ok(replacement.picks.every(item => item.reason !== 'Continue watching.'));
  await link('viewer');
  await eventually(() => calls.some(entry => entry.name === 'link_set_library' && entry.body.p_token === 'token-3'));
  assert.ok(calls.some(entry => entry.name === 'link_revoke' && entry.body.p_token === 'token-2'));
});

test('rapid mark, unmark and mark sends one watch and unknown retries are limited within a cycle', async t => {
  const { app, db, calls, call, link, metadata, ownerId } = await fixture(t, { rpc: {
    link_push_watch: ({ p_events }) => ({ unknown: p_events.map(event => event.event_id) })
  } });
  await link('owner');
  for (const completed of [true, false, true]) {
    await call('owner', 'PATCH', '/api/items/matrix/progress', { completed });
  }
  await app.mnemo.flush(ownerId);
  assert.equal(calls.filter(entry => entry.name === 'link_push_watch').length, 1);
  metadata.primer = { tmdbId: 14337, type: 'movie', title: 'Primer' };
  app.catalog.invalidate();
  app.mnemo.publishAll();
  await eventually(() => db.prepare('SELECT attempts FROM mnemo_outbox').get().attempts === 2);
  await app.mnemo.pull(ownerId, { periodic: true });
  await app.mnemo.flush(ownerId);
  assert.equal(calls.filter(entry => entry.name === 'link_push_watch').length, 2);
  assert.equal(db.prepare('SELECT attempts FROM mnemo_outbox').get().attempts, 2);
});

test('account ratings cap new keys while keeping legacy scores editable', async t => {
  const { app, call, ownerId } = await fixture(t, { enabled: false });
  const state = app.userState.read(ownerId);
  for (let i = 1; i <= 5000; i++) state.ratings[`movie:${i}`] = { value: 3, updated: 1 };
  app.userState.write(ownerId, state);
  assert.equal((await call('owner', 'PUT', '/api/ratings/movie:5001', { overall: 3 })).status, 413);
  const { data } = await call('owner', 'PUT', '/api/ratings/movie:1', { enjoyment: 5 });
  assert.equal(data.rating.overall, 3);
  assert.equal(data.rating.enjoyment, 5);
});

test('unknown outbox retention expires old rows and caps each account separately', async t => {
  const { app, db, call, link, clock, ownerId, viewerId } = await fixture(t, { rpc: {
    link_push_watch: ({ p_events }) => ({ unknown: p_events.map(event => event.event_id) })
  } });
  await link('owner');
  const insert = db.prepare(`INSERT INTO mnemo_outbox (id, user_id, kind, payload, state, attempts, next_at, unknown_since)
    VALUES (?, ?, 'watch', '{}', 'unknown', 1, ?, ?)`);
  const now = clock();
  for (let i = 1; i <= 500; i++) insert.run(`recent-${i}`, ownerId, now + 60_000, now - i);
  insert.run('too-old', ownerId, now + 60_000, now - 31 * 24 * 60 * 60_000);
  insert.run('viewer-entry', viewerId, now + 60_000, now - 1);
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: true });
  await app.mnemo.flush(ownerId);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mnemo_outbox WHERE user_id = ? AND state = 'unknown'").get(ownerId).n, 500);
  assert.deepEqual(db.prepare("SELECT id FROM mnemo_outbox WHERE id IN ('too-old', 'recent-500', 'viewer-entry')").all().map(row => row.id), ['viewer-entry']);
});

test('watch suggestions are precomputed after debounced changes and aging, and another replaces the cache', async t => {
  const prompts = [];
  const { db, call, advance, ownerId } = await fixture(t, { enabled: false, ollama: {
    url: 'http://ollama.example', sweepMs: 5,
    fetchImpl: async (_url, init) => {
      const { messages, format } = JSON.parse(init.body);
      prompts.push(JSON.parse(messages[1].content));
      const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Reason.' }));
      return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
    }
  } });
  const request = body => call('owner', 'POST', '/api/what-to-watch', body);
  const { data: first } = await request();
  assert.equal(first.cached, false);
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: true });
  assert.equal((await request()).data.cached, true);
  advance(20_000);
  await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7, story: 5 });
  advance(15_000);
  await delay(15);
  assert.equal(prompts.length, 1);
  advance(16_000);
  const stored = () => db.prepare('SELECT generated_at, due_at FROM watch_suggestions WHERE user_id = ?').get(ownerId);
  await eventually(() => prompts.length === 2 && stored().due_at === null);
  assert.deepEqual(prompts[1].ratings, [{ key: 'movie:603', rating: 4.7 }]);
  const { data: warmed } = await request();
  assert.equal(warmed.cached, true);
  assert.notEqual(warmed.generatedAt, first.generatedAt);
  assert.ok(warmed.picks.every(item => item.key !== 'movie:603'));
  const { data: another } = await request({ another: true, exclude: warmed.picks.map(pick => pick.key) });
  assert.equal(another.cached, false);
  assert.ok(another.picks.every(pick => !warmed.picks.some(old => old.key === pick.key)));
  assert.deepEqual((await request()).data, { ...another, cached: true });
  advance(6 * 60 * 60_000 + 1);
  await eventually(() => prompts.length === 4 && stored().generated_at > Date.parse(another.generatedAt));
});

test('Ollama runs one job at a time and prioritizes live jobs over queued background jobs', async () => {
  const started = Promise.withResolvers(), release = Promise.withResolvers(), order = [];
  let running = 0;
  const launch = (key, priority) => modelSuggestions({
    url: 'http://ollama.example', model: 'test', timeoutMs: 1000, fetchImpl: async () => {
      assert.equal(++running, 1);
      order.push(key);
      if (key === 'movie:1') { started.resolve(); await release.promise; }
      running--;
      return Response.json({ message: { content: JSON.stringify({ picks: [{ key, reason: 'Reason.' }], discover: [] }) } });
    }
  }, [{ key }], [], {}, priority);
  const active = launch('movie:1', 'background');
  await started.promise;
  const background = launch('movie:2', 'background');
  const live = launch('movie:3', 'live');
  release.resolve();
  await Promise.all([active, background, live]);
  assert.deepEqual(order, ['movie:1', 'movie:3', 'movie:2']);
});

test('the prompt discards overviews before trimming candidates to the context budget', () => {
  const titles = Array.from({ length: 60 }, (_, i) => ({ key: `movie:${i + 1}`, title: '映'.repeat(180), overview: 'x'.repeat(150) }));
  const prompt = buildPrompt(titles, [], { history: [] });
  const { owned } = JSON.parse(prompt.messages[1].content);
  assert.ok(owned.length < 60 && owned.length >= 3);
  assert.ok(owned.every(item => !Object.hasOwn(item, 'overview')));
  assert.ok(Buffer.byteLength(JSON.stringify({ messages: prompt.messages, format: prompt.format })) <= 20_000);
  assert.deepEqual(prompt.format.properties.picks.items.properties.key.enum, owned.map(item => item.key));
});
