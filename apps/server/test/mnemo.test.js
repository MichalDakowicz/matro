const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../../../packages/core/server');
const { open } = require('../../../packages/core/server/db');
const { createUserState } = require('../../../packages/core/server/user-state');
const { createSuggestionCache } = require('../../../packages/core/server/watch-suggestions-cache');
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

async function fixture(t, { rpc = {}, ollama, recommendations = [], enabled = true, catalog = rows, publicUrl = 'https://matro.example' } = {}) {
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
  const { app, db, calls, call, ownerId, advance } = await fixture(t, { rpc: {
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
  assert.deepEqual(calls[0], { name: 'link_start', body: { p_app: 'matro', p_label: 'head', p_server_url: 'https://matro.example' } });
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
  // probed lengths go out with the next publish: a film's median edition, a show's median episode
  const setDuration = db.prepare('UPDATE items SET duration = ? WHERE id = ?');
  setDuration.run(8160, 'matrix'); setDuration.run(8400, 'matrix-alt'); setDuration.run(3300, 'thrones-1'); setDuration.run(3420, 'thrones-2');
  app.mnemo.publishAll();
  await eventually(() => published().length === 2);
  assert.deepEqual(published()[1].body.p_items, [
    { type: 'movie', tmdb_id: 329865 }, { type: 'movie', tmdb_id: 348 }, { type: 'movie', tmdb_id: 603, minutes: 136 }, { type: 'tv', tmdb_id: 1399, minutes: 55 }
  ]);
  app.mnemo.publishAll();
  await app.mnemo.pull(ownerId);
  assert.equal(published().length, 2);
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
  assert.equal(attempts[0][0].title, 'The Matrix'); // lets Mnemo add a title it lacks
  assert.equal(attempts[0][0].year, 1999);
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
    { tmdb_id: 603, type: 'movie', ratings: scores(4), ratings_at: new Date(updated).toISOString(), updated_at: new Date(updated + 9).toISOString() },
    { tmdb_id: 1399, type: 'tv', ratings: scores(5), ratings_at: new Date(updated + 2).toISOString(),
      season_ratings: { 1: { overall: 3.7, ending: 4.5 }, 2: 3.5 },
      season_ratings_at: { 1: new Date(updated + 2).toISOString(), 2: new Date(updated + 2).toISOString() } }
  ];
  await link('owner');
  assert.deepEqual((await call('owner', 'GET', '/api/library')).data.ratings, {
    'movie:603': localClear, 'tv:1399': rating(5, updated + 2),
    'tv:1399:s1': rating(3.7, updated + 2, { ending: 4.5 }), 'tv:1399:s2': rating(3.5, updated + 2)
  });
  items = [
    { tmdb_id: 603, type: 'movie', ratings: scores(4.1, { acting: 5 }), ratings_at: new Date(updated + 3).toISOString(), updated_at: new Date(updated + 10).toISOString() },
    { tmdb_id: 1399, type: 'tv', ratings: scores(), ratings_at: new Date(updated + 3).toISOString(),
      season_ratings: {}, season_ratings_at: { 1: new Date(updated + 3).toISOString() } }
  ];
  await app.mnemo.pull(ownerId);
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/movie:603')).data.rating, rating(4.1, updated + 3, { acting: 5 }));
  assert.deepEqual((await call('owner', 'GET', '/api/mnemo/title/tv:1399:s1')).data.rating, rating(null, updated + 3));
  assert.equal((await call('viewer', 'GET', '/api/library')).data.ratings['movie:603'].overall, 2);
  // A show row pulled with a stray category keeps only its overall once rated here, so Mnemo accepts the push.
  items = [{ tmdb_id: 1399, type: 'tv', ratings: scores(4, { story: 4 }), ratings_at: new Date(updated + 4).toISOString() }];
  await app.mnemo.pull(ownerId);
  assert.equal((await call('owner', 'GET', '/api/mnemo/title/tv:1399')).data.rating.story, 4);
  const show = (await rate('tv:1399', { overall: 3 })).data.rating;
  assert.equal(show.overall, 3);
  assert.equal(show.story, null);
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
  const { call } = await fixture(t, { ollama: { url: 'http://ollama.example', sweepMs: 60_000, fetchImpl: async (_url, init) => {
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
  const first = await call('owner', 'POST', '/api/mnemo/link', undefined, { Host: 'untrusted.example' });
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
  await call('owner', 'POST', '/api/what-to-watch');
  const { data: local } = await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7, story: 4.5 });
  await eventually(() => db.prepare('SELECT state FROM mnemo_outbox').get()?.state === 'unknown');
  const initialPulls = calls.filter(entry => entry.name === 'link_pull').length;
  remote = [
    { type: 'movie', tmdb_id: 603, ratings: scores(1, { story: 2 }), ratings_at: new Date(local.rating.updated + 1000).toISOString() },
    { type: 'movie', tmdb_id: 348, ratings: scores(4.2), ratings_at: new Date(local.rating.updated + 1000).toISOString() }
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
  await call('owner', 'POST', '/api/what-to-watch');
  const prepared = () => db.prepare('SELECT result FROM watch_suggestions').get().result;
  assert.ok(prepared());
  outage = true;
  const { data: local } = await call('owner', 'DELETE', '/api/mnemo/link');
  assert.equal(local.remoteRevoked, false);
  assert.equal(local.linked, false);
  assert.equal(prepared(), null, 'nothing made from the unlinked account is kept');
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
  const { db, call, clock, advance, ownerId } = await fixture(t, { enabled: false, ollama: {
    url: 'http://ollama.example', sweepMs: 5,
    fetchImpl: async (_url, init) => {
      const { messages, format } = JSON.parse(init.body);
      prompts.push(JSON.parse(messages[1].content));
      const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Reason.' }));
      return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
    }
  } });
  const request = body => call('owner', 'POST', '/api/what-to-watch', body);
  const stored = () => db.prepare('SELECT generated_at, due_at FROM watch_suggestions WHERE user_id = ?').get(ownerId);
  const { data: first } = await request();
  assert.equal(first.cached, false);
  await eventually(() => stored().due_at === null);
  const made = prompts.length;
  await call('owner', 'PATCH', '/api/items/matrix/progress', { completed: true });
  assert.equal((await request()).data.cached, true);
  advance(20_000);
  await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7, story: 5 });
  advance(15_000);
  await delay(15);
  assert.equal(prompts.length, made);
  advance(16_000);
  await eventually(() => prompts.length > made && stored().due_at === null);
  assert.deepEqual(prompts[made].ratings, [{ key: 'movie:603', rating: 4.7 }]);
  advance(30 * 60_000);
  const { data: warmed } = await request();
  assert.equal(warmed.cached, true);
  assert.notEqual(warmed.generatedAt, first.generatedAt);
  assert.ok(warmed.picks.every(item => item.key !== 'movie:603'));
  const { data: another } = await request({ another: true, exclude: warmed.picks.map(pick => pick.key) });
  assert.ok(another.picks.length);
  assert.ok(another.picks.every(pick => !warmed.picks.some(old => old.key === pick.key)));
  assert.deepEqual((await request()).data, { ...another, cached: true });
  advance(6 * 60 * 60_000 + 1);
  const aged = clock();
  await eventually(() => stored().due_at === null && stored().generated_at >= aged);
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

test('a rejected cursor resets only this link and retries once with a full pull', async t => {
  let rejectFull = false, recovering = false;
  const { app, db, calls, link, ownerId } = await fixture(t, { rpc: {
    link_pull: ({ p_cursor }) => {
      if (p_cursor === 'bad-cursor' || rejectFull && p_cursor === null) return rpcError('invalid_input');
      if (recovering && p_cursor === null) {
        assert.equal(db.prepare('SELECT pull_cursor FROM mnemo_links WHERE user_id = ?').get(ownerId).pull_cursor, null);
      }
      return { cursor: '42', items: [] };
    }
  } });
  await link('owner');
  const set = db.prepare("UPDATE mnemo_links SET pull_cursor = 'bad-cursor' WHERE user_id = ?");
  const cursor = () => db.prepare('SELECT pull_cursor FROM mnemo_links WHERE user_id = ?').get(ownerId).pull_cursor;
  const sent = () => calls.filter(({ name }) => name === 'link_pull').map(({ body }) => body.p_cursor);
  set.run(ownerId);
  recovering = true;
  assert.equal(await app.mnemo.pull(ownerId), true);
  assert.deepEqual(sent().slice(-2), ['bad-cursor', null]);
  assert.equal(cursor(), '42');
  set.run(ownerId);
  rejectFull = true;
  const prior = sent().length;
  assert.equal(await app.mnemo.pull(ownerId), false);
  assert.deepEqual(sent().slice(prior), ['bad-cursor', null]);
  assert.equal(cursor(), null);
  assert.equal(app.mnemo.status(ownerId).linked, true);
});

test('daily full pulls prune absent remote titles and preserve local ratings', async t => {
  let items = [
    { type: 'movie', tmdb_id: 603, ratings: scores(4), ratings_at: '2024-01-01T00:00:00Z' },
    { type: 'movie', tmdb_id: 348, in_watchlist: true }
  ];
  const { app, call, calls, link, ownerId, advance } = await fixture(t, { rpc: {
    link_pull: () => ({ cursor: '987', items })
  } });
  await link('owner');
  items = [{ type: 'movie', tmdb_id: 348, in_watchlist: true }];
  const last = () => calls.findLast(({ name }) => name === 'link_pull').body.p_cursor;
  await app.mnemo.pull(ownerId, { periodic: true });
  assert.equal(last(), '987');
  assert.ok(app.mnemo.remoteItems(ownerId)['movie:603']);
  advance(24 * 60 * 60_000 + 1);
  await app.mnemo.pull(ownerId, { periodic: true });
  assert.equal(last(), null);
  assert.deepEqual(Object.keys(app.mnemo.remoteItems(ownerId)), ['movie:348']);
  assert.equal((await call('owner', 'GET', '/api/library')).data.ratings['movie:603'].overall, 4);
  await app.mnemo.pull(ownerId, { periodic: true });
  assert.equal(last(), '987');
});

test('a public Matro URL is required to start a link', async t => {
  const { calls, call } = await fixture(t, { publicUrl: '' });
  const response = await call('owner', 'POST', '/api/mnemo/link', undefined, { Host: 'untrusted.example' });
  assert.equal(response.status, 503);
  assert.match(response.data.error, /MATRO_PUBLIC_URL/);
  assert.deepEqual(calls, []);
});

test('concurrent live refreshes with different exclusions replace the older generation', async t => {
  const started = Promise.withResolvers(), prompts = [];
  const { call } = await fixture(t, { enabled: false, ollama: {
    url: 'http://ollama.example', sweepMs: 60_000,
    fetchImpl: async (_url, init) => {
      const { format } = JSON.parse(init.body);
      const keys = format.properties.picks.items.properties.key.enum;
      prompts.push(keys);
      if (prompts.length === 1) {
        started.resolve();
        await delay(500, undefined, { signal: init.signal });
      }
      const picks = keys.slice(0, 3).map(key => ({ key, reason: 'Reason.' }));
      return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
    }
  } });
  const another = exclude => call('owner', 'POST', '/api/what-to-watch', { another: true, exclude });
  const first = another(['movie:603']);
  await started.promise;
  const second = another(['tv:1399']);
  const [superseded, latest] = await Promise.all([first, second]);
  assert.equal(superseded.status, 409);
  assert.equal(superseded.data.code, 'suggestions-superseded');
  assert.equal(latest.status, 200);
  assert.equal(latest.data.picks.length, 3);
  assert.equal(prompts.length, 2);
  assert.ok(!prompts[0].includes('movie:603') && prompts[0].includes('tv:1399'));
  assert.ok(!prompts[1].includes('tv:1399') && prompts[1].includes('movie:603'));
  assert.deepEqual((await call('owner', 'POST', '/api/what-to-watch')).data, { ...latest.data, cached: true });
});

test('Ollama fallback and failed TMDB discovery schedule short refreshes', async t => {
  let modelOffline = true, tmdbOffline = false;
  const { app, db, call, clock, advance, ownerId } = await fixture(t, { enabled: false, ollama: {
    url: 'http://ollama.example', sweepMs: 5,
    fetchImpl: async (_url, init) => {
      if (modelOffline) return Response.json({ error: 'Offline' }, { status: 503 });
      const { format } = JSON.parse(init.body);
      const picks = format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Reason.' }));
      return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
    }
  } });
  t.mock.method(app.tmdb, 'recommendations', async () => {
    if (tmdbOffline) throw new Error('Offline');
    return [];
  });
  await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7 });
  const { data: fallback } = await call('owner', 'POST', '/api/what-to-watch');
  assert.equal(fallback.source, 'fallback');
  const row = () => db.prepare('SELECT generated_at, due_at, result FROM watch_suggestions WHERE user_id = ?').get(ownerId);
  const first = row();
  assert.equal(first.due_at, first.generated_at + 30_000);
  assert.ok(first.due_at > clock());
  modelOffline = false;
  tmdbOffline = true;
  advance(30_001);
  await eventually(() => row().generated_at > first.generated_at);
  const second = row();
  assert.equal(JSON.parse(second.result).stock[0].source, 'ollama');
  assert.equal(second.due_at, second.generated_at + 60_000, 'a refresh that keeps failing waits twice as long');
  tmdbOffline = false;
  advance(60_001);
  await eventually(() => row().due_at === null);
  assert.deepEqual(JSON.parse(row().result).stock.map(set => set.degraded), [false], 'a complete set takes the place of the degraded one');
});

test('catalog and completion changes debounce only the affected suggestions', async t => {
  const { app, db, call, ownerId, viewerId, advance } = await fixture(t, { enabled: false, ollama: { sweepMs: 5 } });
  for (const who of ['owner', 'viewer']) await call(who, 'POST', '/api/what-to-watch');
  const get = id => db.prepare('SELECT due_at FROM watch_suggestions WHERE user_id = ?').get(id).due_at;
  await eventually(() => get(ownerId) === null && get(viewerId) === null);
  await call('owner', 'PATCH', '/api/items/arrival/progress', { completed: true });
  const firstDue = get(ownerId);
  assert.ok(firstDue);
  assert.equal(get(viewerId), null);
  advance(1000);
  await call('owner', 'PATCH', '/api/items/arrival/progress', { completed: true });
  assert.equal(get(ownerId), firstDue, 'repeating an edit leaves the current debounce intact');
  app.library.changed();
  assert.ok(get(ownerId) > firstDue);
  assert.equal(get(ownerId), get(viewerId));
});

test('one background generation runs at a time for recent suggestion users only', async t => {
  const db = open(':memory:');
  const insert = db.prepare("INSERT INTO users (id, username, hash, role, created, account_key) VALUES (?, ?, 'hash', 'viewer', 0, ?)");
  const users = [1, 2, 3, 4].map(id => {
    const accountKey = `account-${id}`;
    insert.run(id, `user-${id}`, accountKey);
    return { id, accountKey, role: 'viewer' };
  });
  const day = 24 * 60 * 60_000, release = Promise.withResolvers(), started = [];
  let now = 30 * day;
  const cache = createSuggestionCache(db, createUserState(db), async (user, _excluded, priority) => {
    if (priority === 'background') {
      started.push(user.id);
      if (user.id === 1) await release.promise;
    }
    return { result: { picks: [], discover: [], source: 'fallback' }, retry: false };
  }, { clock: () => now, sweepMs: 5 });
  t.after(() => { release.resolve(); cache.close(); db.close(); });
  for (const user of users.slice(0, 3)) await cache.get(user, [], false);
  db.prepare('UPDATE watch_suggestions SET last_requested_at = ? WHERE user_id = 3').run(now - 15 * day);
  cache.invalidateAll();
  cache.invalidate(4);
  now += 30_001;
  cache.start();
  await eventually(() => started.length === 1);
  await delay(25);
  assert.deepEqual(started, [1]);
  release.resolve();
  await eventually(() => started.length === 2);
  assert.deepEqual(started, [1, 2]);
  assert.equal(db.prepare('SELECT user_id FROM watch_suggestions WHERE user_id = 4').get(), undefined);
});

test('an empty candidate set does not schedule a retry, and repeated degraded refreshes back off to half an hour', async t => {
  const offline = { url: 'http://ollama.example', fetchImpl: async () => Response.json({ error: 'Offline' }, { status: 503 }) };
  const empty = await fixture(t, { enabled: false, catalog: [], ollama: offline });
  assert.equal((await empty.call('owner', 'POST', '/api/what-to-watch')).data.source, 'fallback');
  assert.equal(empty.db.prepare('SELECT due_at FROM watch_suggestions WHERE user_id = ?').get(empty.ownerId).due_at, null);

  const db = open(':memory:');
  db.prepare("INSERT INTO users (id, username, hash, role, created, account_key) VALUES (1, 'user', 'hash', 'viewer', 0, 'account-1')").run();
  let now = 1_000_000;
  const cache = createSuggestionCache(db, createUserState(db), async () => ({ result: { picks: [], discover: [], source: 'fallback' }, retry: true }), { clock: () => now });
  t.after(() => { cache.close(); db.close(); });
  const user = { id: 1, accountKey: 'account-1', role: 'viewer' }, gaps = [];
  for (let i = 0; i < 8; i++) {
    await cache.get(user, [], true);
    gaps.push(db.prepare('SELECT due_at - generated_at AS gap FROM watch_suggestions WHERE user_id = 1').get().gap);
    now += 1000;
  }
  assert.deepEqual(gaps, [30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000]);
});

test('catalog changes touch only suggestion rows requested within the idle window', async t => {
  const db = open(':memory:');
  const insert = db.prepare("INSERT INTO users (id, username, hash, role, created, account_key) VALUES (?, ?, 'hash', 'viewer', 0, ?)");
  for (const id of [1, 2]) insert.run(id, `user-${id}`, `account-${id}`);
  const day = 24 * 60 * 60_000, now = 30 * day;
  const cache = createSuggestionCache(db, createUserState(db), async () => ({ result: { picks: [], discover: [], source: 'ollama' }, retry: false }), { clock: () => now });
  t.after(() => { cache.close(); db.close(); });
  for (const id of [1, 2]) await cache.get({ id, accountKey: `account-${id}`, role: 'viewer' }, [], false);
  db.prepare('UPDATE watch_suggestions SET last_requested_at = ? WHERE user_id = 2').run(now - 15 * day);
  cache.invalidateAll();
  const row = id => db.prepare('SELECT due_at, version FROM watch_suggestions WHERE user_id = ?').get(id);
  assert.equal(row(1).due_at, now + 30_000);
  assert.equal(row(2).due_at, null);
  assert.equal(row(2).version, 0);
});

test('a disconnected live request abandons its job and never replaces the cache', async t => {
  const started = Promise.withResolvers(), cancelled = Promise.withResolvers();
  let live = false;
  const { base, tokens, db, ownerId, call } = await fixture(t, { enabled: false, ollama: {
    url: 'http://ollama.example', sweepMs: 60_000,
    fetchImpl: async (_url, init) => {
      if (live) {
        started.resolve();
        await new Promise((_, reject) => init.signal.addEventListener('abort', () => { cancelled.resolve(); reject(init.signal.reason); }));
      }
      const picks = JSON.parse(init.body).format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Reason.' }));
      return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
    }
  } });
  const row = () => db.prepare('SELECT result, generated_at, version FROM watch_suggestions WHERE user_id = ?').get(ownerId);
  assert.equal((await call('owner', 'POST', '/api/what-to-watch')).status, 200);
  const before = row();
  live = true;
  const controller = new AbortController();
  const request = fetch(`${base}/api/what-to-watch`, {
    method: 'POST', signal: controller.signal, headers: { 'x-matro': '1', Authorization: `Bearer ${tokens.owner}` },
    body: JSON.stringify({ another: true, exclude: ['movie:603'] })
  });
  await started.promise;
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  await cancelled.promise;
  await delay(50);
  assert.deepEqual(row(), before);
  live = false;
  const next = await call('owner', 'POST', '/api/what-to-watch', { another: true, exclude: ['movie:603'] });
  assert.equal(next.status, 200);
  assert.ok(!next.data.picks.some(pick => pick.key === 'movie:603'));
});

test("a live request aborts another user's background job and holds new ones back, and their rows stay due", async t => {
  const started = Promise.withResolvers(), cancelled = Promise.withResolvers(), liveStarted = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve()); // Before the one of the fixture, which waits for the open request.
  let phase = 'warm';
  const { app, db, call, advance, ownerId } = await fixture(t, { enabled: false, ollama: {
    url: 'http://ollama.example', sweepMs: 5,
    fetchImpl: async (_url, init) => {
      if (phase === 'background') {
        started.resolve();
        await new Promise((_, reject) => init.signal.addEventListener('abort', () => { cancelled.resolve(); reject(init.signal.reason); }));
      }
      if (phase === 'live') { liveStarted.resolve(); await release.promise; }
      const picks = JSON.parse(init.body).format.properties.picks.items.properties.key.enum.slice(0, 3).map(key => ({ key, reason: 'Reason.' }));
      return Response.json({ message: { content: JSON.stringify({ picks, discover: [] }) } });
    }
  } });
  const row = () => db.prepare('SELECT result, generated_at, due_at, version FROM watch_suggestions WHERE user_id = ?').get(ownerId);
  await call('owner', 'POST', '/api/what-to-watch');
  await eventually(() => row().due_at === null);
  await call('owner', 'PUT', '/api/ratings/movie:603', { overall: 4.7 });
  const before = row();
  assert.ok(before.due_at);
  // Only the owner has a rating, so each generation for the owner asks TMDB and none for the viewer does.
  const discover = t.mock.method(app.tmdb, 'recommendations', async () => []);
  phase = 'background';
  advance(30_001);
  await started.promise;
  const asked = discover.mock.callCount();
  assert.ok(asked);
  phase = 'live';
  const request = call('viewer', 'POST', '/api/what-to-watch');
  await Promise.all([cancelled.promise, liveStarted.promise]);
  await delay(50);
  assert.equal(discover.mock.callCount(), asked, 'the sweep starts nothing while somebody waits');
  assert.deepEqual(row(), before);
  phase = 'done';
  release.resolve();
  assert.equal((await request).data.source, 'ollama');
  await eventually(() => row().generated_at > before.generated_at && row().due_at === null);
});

test('a refresh that excludes everything it found keeps the usable cache', async t => {
  let empty = false;
  const db = open(':memory:');
  db.prepare("INSERT INTO users (id, username, hash, role, created, account_key) VALUES (1, 'user', 'hash', 'viewer', 0, 'account-1')").run();
  const cache = createSuggestionCache(db, createUserState(db), async () => ({
    result: { picks: empty ? [] : [{ key: 'movie:603', itemId: 'matrix', title: 'The Matrix', reason: 'Reason.' }], discover: [], source: 'ollama' }, retry: false
  }));
  t.after(() => { cache.close(); db.close(); });
  const user = { id: 1, accountKey: 'account-1', role: 'viewer' };
  assert.equal((await cache.get(user, [], false)).picks.length, 1);
  empty = true;
  assert.equal((await cache.get(user, ['movie:603'], true)).picks.length, 0);
  const again = await cache.get(user, [], false);
  assert.equal(again.cached, true);
  assert.equal(again.picks.length, 1);
});

// A library of numbered titles and a model that always picks the first three it may.
function stockFixture(t, { titles = 30, outside = 0, saved } = {}) {
  const db = open(':memory:'), user = { id: 1, accountKey: 'account-1', role: 'viewer' };
  db.prepare("INSERT INTO users (id, username, hash, role, created, account_key) VALUES (1, 'user', 'hash', 'viewer', 0, 'account-1')").run();
  const state = { now: 1_000_000_000, live: 0, background: 0, retry: false, hold: null };
  if (saved) db.prepare('INSERT INTO watch_suggestions (user_id, result, generated_at, state_revision, last_requested_at) VALUES (1, ?, ?, 0, ?)').run(JSON.stringify(saved), state.now, state.now);
  const userState = createUserState(db);
  const cache = createSuggestionCache(db, userState, async (_user, excluded, priority) => {
    state[priority]++;
    const list = (length, type, limit) => Array.from({ length }, (_, i) => ({ key: `${type}:${i + 1}`, itemId: `item-${i + 1}`, title: `Title ${i + 1}`, reason: 'Reason.' }))
      .filter(pick => !excluded.has(pick.key)).slice(0, limit);
    const picks = list(titles, 'movie', 3), discover = list(outside, 'tv', 2);
    const retry = state.retry && picks.length > 0;
    await state.hold;
    return { result: { picks, discover, source: retry ? 'fallback' : 'ollama' }, retry };
  }, { clock: () => state.now, sweepMs: 1 });
  t.after(() => { cache.close(); db.close(); });
  const seen = new Set();
  const look = data => { const keys = [...data.picks, ...data.discover].map(pick => pick.key); keys.forEach(key => seen.add(key)); return { ...data, keys }; };
  const row = () => { const { result, due_at: due } = db.prepare('SELECT result, due_at FROM watch_suggestions').get(); return { due, ...JSON.parse(result) }; };
  return {
    db, cache, state, row, seen, userState, open: async signal => look(await cache.get(user, [], false, signal)), reroll: async () => look(await cache.get(user, [...seen], true)),
    startOver: () => cache.get(user, [], true), full: () => eventually(() => row().due === null),
    titles: () => row().stock.map(set => set.picks.map(pick => pick.key))
  };
}

test('a full stock answers re-rolls without the model or a repeated title, and fills again', async t => {
  const { cache, state, row, open, reroll, full, titles } = stockFixture(t);
  cache.start();
  const first = await open();
  await full();
  const shown = [...first.keys];
  for (let i = 0; i < 3; i++) {
    const next = await reroll();
    assert.deepEqual(Object.keys(next).sort(), ['cached', 'canRequest', 'canSearchDownloads', 'discover', 'generatedAt', 'keys', 'picks', 'source']);
    shown.push(...next.keys);
  }
  assert.equal(state.live, 1);
  assert.equal(new Set(shown).size, 12);
  await full();
  assert.equal(titles().length, 3);
  assert.equal(new Set([...shown, ...titles().flat()]).size, 21);
  const { stock } = row();
  assert.deepEqual((await open()).keys, shown.slice(-3), 'opening again within the visit shows the same set');
  assert.deepEqual(row().stock, stock);
  state.now += 30 * 60_000;
  assert.deepEqual((await open()).keys, stock[0].picks.map(pick => pick.key), 'a later visit gets the next set');
  assert.equal(state.live, 1);
});

test('a stale set used up during a background run does not come back with that run', async t => {
  const { cache, state, seen, open, reroll, full, titles } = stockFixture(t);
  cache.start();
  await open();
  await full();
  // Stale sets are not avoided, so the refresh picks the titles the first of them has.
  cache.invalidate(1);
  state.now += 30_000;
  const held = Promise.withResolvers(), before = state.background;
  state.hold = held.promise;
  await eventually(() => state.background === before + 1);
  await reroll();
  assert.equal(state.live, 1);
  state.hold = null;
  held.resolve();
  await full();
  assert.equal(titles().length, 3);
  assert.deepEqual(titles().flat().filter(key => seen.has(key)), []);
});

test('a small library stops filling the stock, still opens at once, and starts over', async t => {
  const { cache, state, open, reroll, startOver, full, titles } = stockFixture(t, { titles: 6 });
  cache.start();
  await open();
  await full();
  assert.deepEqual(titles().map(keys => keys.length), [3]);
  await reroll();
  await full();
  const runs = state.background;
  await delay(30);
  assert.equal(state.background, runs, 'nothing left to suggest runs nothing');
  state.now += 30 * 60_000;
  const later = await open();
  assert.equal(later.cached, true);
  assert.equal(later.picks.length, 3);
  await full();
  assert.equal(titles().length, 1, 'titles of the earlier visit are ready again');
  assert.equal((await startOver()).picks.length, 3);
  await full();
  assert.equal(titles().length, 1, 'what was seen before starting over can be suggested again');
  assert.equal(state.live, 1);
});

test('a small library with suggestions from outside it opens on its own titles', async t => {
  for (const titles of [3, 6, 12]) {
    const { cache, state, open, reroll, full } = stockFixture(t, { titles, outside: 20 });
    cache.start();
    for (let visit = 0; visit < 4; visit++) {
      assert.equal((await open()).picks.length, 3, `${titles} titles, visit ${visit}`);
      await full();
      state.now += 31 * 60_000;
    }
    assert.equal(state.live, 1);
    // Re-rolls may still end outside the library; the next visit starts with its own titles again.
    await open();
    await full();
    while ((await reroll()).picks.length) await full();
    state.now += 31 * 60_000;
    assert.equal((await open()).picks.length, 3, `${titles} titles, after running out`);
  }
  const { cache, state, open, full } = stockFixture(t, { titles: 0, outside: 20 });
  cache.start();
  await open();
  await full();
  state.now += 31 * 60_000;
  assert.equal((await open()).discover.length, 2);
  assert.equal(state.live, 1, 'with nothing of its own to offer the same set is shown, not waited for');
});

test('a small library keeps its degraded set during an outage and replaces it afterwards', async t => {
  const { cache, state, row, open, full } = stockFixture(t, { titles: 6, outside: 20 });
  const held = () => row().stock.map(set => set.degraded);
  state.retry = true;
  await open();
  cache.start();
  for (let i = 0; i < 3; i++) {
    state.now = row().due;
    await eventually(() => row().due > state.now);
    assert.deepEqual(held(), [true]);
  }
  state.retry = false;
  state.now = row().due;
  await full();
  assert.deepEqual(held(), [false]);
});

test('reopening during an abandoned live run gets an answer, and abandoning the first open still prepares sets', async t => {
  const { cache, state, open, full, titles } = stockFixture(t);
  const held = Promise.withResolvers(), page = new AbortController();
  state.hold = held.promise;
  const closed = assert.rejects(open(page.signal), { code: 'suggestions-cancelled' });
  await eventually(() => state.live === 1);
  page.abort();
  const reopened = open(new AbortController().signal);
  held.resolve();
  await closed;
  assert.equal((await reopened).picks.length, 3);

  const other = stockFixture(t), gone = new AbortController();
  gone.abort();
  await assert.rejects(other.open(gone.signal), { code: 'suggestions-cancelled' });
  other.cache.start();
  await other.full();
  assert.equal(other.titles().length, 3);
});

test('the fullest set is served first, a fresh one before a stale one, and sets age after six hours', async t => {
  const set = (from, count, version) => ({ source: 'ollama', discover: [], generatedAt: 1_000_000_000, version, degraded: false,
    picks: Array.from({ length: count }, (_, i) => ({ key: `movie:${from + i}`, itemId: `item-${from + i}`, title: 'Title', reason: 'Reason.' })) });
  const { cache, state, row, reroll, full } = stockFixture(t, { saved: { ...set(1, 3), shownAt: 0, shown: [], stock: [set(4, 3, -1), set(7, 2, 0), set(10, 3, 0)] } });
  const served = [];
  for (let i = 0; i < 3; i++) served.push((await reroll()).keys[0]);
  assert.deepEqual(served, ['movie:10', 'movie:4', 'movie:7']);
  assert.equal(state.live, 0);
  cache.start();
  await full();
  state.now += 6 * 60 * 60_000;
  await eventually(() => row().due === null && row().stock.every(({ generatedAt }) => generatedAt === state.now));
});

test('watching something between two looks in a visit keeps the stock, and a later visit renews it', async t => {
  const { cache, state, row, userState, open, full } = stockFixture(t);
  cache.start();
  await open();
  await full();
  userState.write(1, { progress: { 'item-1': { position: 60, duration: 6000 } } });
  await open();
  assert.equal(row().due, null);
  state.now += 30 * 60_000;
  await open();
  assert.equal(row().due, state.now + 30_000);
});

test('a damaged row is replaced instead of failing every opening', async t => {
  const { db, cache, state, open, full, titles } = stockFixture(t, { saved: {} });
  db.prepare('UPDATE watch_suggestions SET result = ?').run('{"picks": [');
  cache.start();
  assert.equal((await open()).picks.length, 3);
  await full();
  assert.equal(titles().length, 3);
});

test('degraded sets fill only the room that is left, keep their back-off, and give way to good ones', async t => {
  const { cache, state, row, open, reroll, full } = stockFixture(t);
  cache.start();
  await open();
  await full();
  await reroll();
  state.retry = true;
  const held = () => row().stock.map(set => set.degraded);
  await eventually(() => row().due > state.now);
  assert.deepEqual(held(), [false, false, true]);
  const { due } = row();
  assert.equal((await reroll()).source, 'ollama', 'a good set is shown before a degraded one');
  assert.equal(row().due, due, 'using a set up does not shorten the back-off');
  for (let i = 0; i < 2; i++) {
    state.now = row().due;
    await eventually(() => row().due > state.now);
    assert.deepEqual(held(), [false, true, true]);
  }
  assert.equal(new Set(row().stock.flatMap(set => set.picks.map(pick => pick.key))).size, 9, 'an outage does not stock one set twice');
  state.retry = false;
  state.now = row().due;
  await full();
  assert.deepEqual(held(), [false, false, false]);
  state.retry = true;
  cache.invalidate(1);
  state.now = row().due;
  await eventually(() => row().due > state.now);
  assert.deepEqual(held(), [false, false, false], 'stale sets are still better than a degraded one');
});

test('a row from before the stock is served and grows one', async t => {
  const picks = [{ key: 'movie:9', itemId: 'item-9', title: 'Title 9', reason: 'Reason.' }];
  const { cache, state, open, full, titles } = stockFixture(t, { saved: { source: 'ollama', picks, discover: [] } });
  cache.start();
  const first = await open();
  assert.deepEqual(first.picks, picks);
  assert.equal(first.generatedAt, new Date(state.now).toISOString());
  await full();
  assert.equal(titles().length, 3);
  assert.ok(!titles().flat().includes('movie:9'));
  assert.equal(state.live, 0);
});

test('a title finished after its set was prepared is not served', async t => {
  const { db, call, ownerId } = await fixture(t, { enabled: false, ollama: { sweepMs: 5 } });
  const row = () => db.prepare('SELECT result, due_at FROM watch_suggestions WHERE user_id = ?').get(ownerId);
  const first = (await call('owner', 'POST', '/api/what-to-watch')).data;
  await eventually(() => row().due_at === null);
  const [finished, left] = JSON.parse(row().result).stock[0].picks;
  await call('owner', 'PATCH', `/api/items/${finished.itemId}/progress`, { completed: true });
  const { data } = await call('owner', 'POST', '/api/what-to-watch', { another: true, exclude: first.picks.map(pick => pick.key) });
  assert.equal(data.cached, true);
  assert.deepEqual(data.picks.map(pick => pick.key), [left.key]);
});

test('the Mnemo web address must be http(s)', () => {
  const { webOrigin } = require('../../../packages/core/server/config');
  assert.equal(webOrigin(), 'https://log-mnemo.web.app');
  assert.equal(webOrigin('http://mnemo.lan:8080//'), 'http://mnemo.lan:8080');
  assert.equal(webOrigin(' https://log-mnemo.web.app/ '), 'https://log-mnemo.web.app');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'log-mnemo.web.app', 'ftp://mnemo.example', 'https://user:pass@mnemo.example', '', 'https://log-mnemo.web.app?x=1', 'https://log-mnemo.web.app#top']) {
    assert.throws(() => webOrigin(bad), /MATRO_MNEMO_WEB/, bad);
  }
});
