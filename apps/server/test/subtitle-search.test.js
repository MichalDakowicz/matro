const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSubtitleSearch } = require('../../../packages/core/server/subtitle-search');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-opensubtitles-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const DAY = 24 * 60 * 60 * 1000, RESET = '2027-01-02T00:00:00.000Z';
const FILM = { id: 'film', kind: 'movie', title: 'Heat', year: 1995, path: path.join(root, 'missing.mkv') };
const EPISODE = { id: 'episode', kind: 'show', group_title: 'Castle Rock', title: 'Severance', season: 1, episode: 3, path: path.join(root, 'missing.mkv') };
const reply = (status, body, headers) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const subtitle = (id, more = {}) => ({ attributes: { release: `Release ${id}`, language: 'pl', files: [{ file_id: id }], ...more } });

// A stand-in for OpenSubtitles.com. `on` answers one endpoint differently; everything asked is recorded.
function service({ on = {}, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'data-')), calls = [];
  const answers = {
    subtitles: () => reply(200, { data: [subtitle(1)] }),
    login: () => reply(200, { base_url: 'vip-api.opensubtitles.com', token: 'jwt-1' }),
    'infos/user': () => reply(200, { data: { remaining_downloads: 18, allowed_downloads: 20 } }),
    download: () => reply(200, { link: 'https://www.opensubtitles.com/download/x.srt', remaining: 4, reset_time_utc: RESET }),
    file: () => reply(200, 'subtitle text'), ...on
  };
  const fetch = async (url, init = {}) => {
    const { host, pathname, searchParams } = new URL(url), endpoint = pathname.startsWith('/api/v1/') ? pathname.slice(8) : 'file';
    const call = { host, endpoint, query: Object.fromEntries(searchParams), order: [...searchParams.keys()], key: init.headers?.['Api-Key'], auth: init.headers?.Authorization, body: init.body && JSON.parse(init.body) };
    calls.push(call);
    return answers[endpoint](call, calls.filter(entry => entry.endpoint === endpoint).length);
  };
  const create = more => createSubtitleSearch({ dir, fetch, appKey: 'app-key', ...options, ...more });
  return { dir, calls, create, search: create(), count: endpoint => calls.filter(call => call.endpoint === endpoint).length };
}
const add = async (search, item = FILM, scope = 1) => search.download(item, (await search.search(item, 'pl', scope)).results[0].token, scope);

test('the key saved by the owner wins over the environment, which wins over the one shipped with Matro', async () => {
  const { search, create, calls } = service({ envKey: 'env-key' });
  const used = async from => { await from.search(FILM, 'pl', 1); return calls.at(-1).key; };
  assert.equal(await used(search), 'env-key');
  await search.configure('own-key');
  assert.equal(await used(search), 'own-key');
  assert.equal((await search.settings()).key, 'own');
  assert.deepEqual(await search.configure(''), { enabled: true });
  assert.equal(await used(create({ envKey: '' })), 'app-key');
  const off = create({ envKey: '', appKey: '' });
  assert.deepEqual(await off.status(), { enabled: false });
  await assert.rejects(off.search(FILM, 'pl', 1), { status: 403, code: 'search-off' });
});

test('a search sends the file hash OpenSubtitles defines, and marks and lists exact matches first', async () => {
  // Size (0x20008) + first word (0x0123456789abcdef) + last word (2^64 - 1), modulo 2^64. The middle bytes do not count.
  const film = path.join(root, 'private folder name.mkv'), bytes = Buffer.alloc(0x20008);
  bytes.writeBigUInt64LE(0x0123456789abcdefn, 0);
  bytes.fill(0x55, 65536, 65544);
  bytes.fill(0xff, bytes.length - 8);
  fs.writeFileSync(film, bytes);
  const { search, calls } = service({ metadata: () => ({ type: 'movie', imdbId: 'tt0113277', tmdbId: 949 }), on: { subtitles: () => reply(200, { data: [subtitle(1), subtitle(2, { moviehash_match: true })] }) } });
  const { results } = await search.search({ ...FILM, path: film }, 'pl', 1);
  assert.deepEqual(calls[0].query, { imdb_id: '113277', languages: 'pl', moviehash: '0123456789adcdf6' });
  assert.deepEqual(results.map(result => [result.name, result.exact]), [['Release 2', true], ['Release 1', false]]);
  assert.equal(JSON.stringify(calls).includes('private'), false);
});

test('an unreadable or tiny file and an id nobody knows still give results, as one search', async () => {
  const tiny = path.join(root, 'tiny.mkv');
  fs.writeFileSync(tiny, 'x');
  const found = call => reply(200, { data: call.query.query ? [subtitle(1)] : [] });
  const { search, calls } = service({ metadata: () => ({ type: 'tv', tmdbId: 65708 }), on: { subtitles: found }, limits: { searches: 1 } });
  const { results, searched } = await search.search({ ...EPISODE, path: tiny }, 'pt', 1);
  assert.equal(results.length, 1);
  assert.deepEqual(calls.map(call => call.query), [
    { episode_number: '3', languages: 'pt-br,pt-pt', parent_tmdb_id: '65708', season_number: '1' },
    { episode_number: '3', languages: 'pt-br,pt-pt', query: 'castle rock', season_number: '1', type: 'episode' }]);
  assert.deepEqual(calls[1].order, [...calls[1].order].sort(), 'an unsorted request is redirected');
  assert.deepEqual(searched, { title: 'Castle Rock', year: null, season: 1, episode: 3, language: 'pt' });
  await assert.rejects(search.search(EPISODE, 'pt', 1), { status: 429, code: 'account-limit' });
});

test('a title typed by the user replaces the ids, the title and the year', async () => {
  const { search, calls } = service({ metadata: () => ({ type: 'movie', imdbId: 'tt0113277' }) });
  const { searched } = await search.search(FILM, 'pl', 1, '  Gorączka ');
  assert.deepEqual(calls[0].query, { languages: 'pl', query: 'gorączka', type: 'movie' });
  assert.equal(searched.title, 'Gorączka');
  await assert.rejects(search.search(FILM, 'pl', 1, 'x'.repeat(201)), { status: 400 });
});

test('a search follows a redirect inside OpenSubtitles and never takes the key anywhere else', async () => {
  let target = 'https://vip-api.opensubtitles.com/api/v1/subtitles?cached=1';
  const { search, calls } = service({ on: { subtitles: call => call.query.cached ? reply(200, { data: [subtitle(1)] }) : reply(301, '', { location: target }) } });
  assert.equal((await search.search(FILM, 'pl', 1)).results.length, 1);
  target = 'https://evil.example/api/v1/subtitles?cached=1';
  await assert.rejects(search.search(FILM, 'pl', 1), { code: 'unreachable' });
  assert.equal(calls.some(call => call.host === 'evil.example'), false);
});

test('the same file is downloaded once, also by two people at the same moment, and spends one use', async () => {
  const { search, count } = service({ limits: { downloads: 1 }, on: { subtitles: () => reply(200, { data: [subtitle(1), subtitle(2)] }) } });
  const [mine, theirs] = [await search.search(FILM, 'pl', 1), await search.search(FILM, 'pl', 2)];
  const [first] = await Promise.all([search.download(FILM, mine.results[0].token, 1), search.download(FILM, theirs.results[0].token, 2), search.download(FILM, mine.results[0].token, 1)]);
  assert.equal(first.body.toString(), 'subtitle text');
  assert.equal(count('download'), 1);
  // Whoever asked first paid; the other one still has a use left.
  const more = await Promise.allSettled([search.download(FILM, mine.results[1].token, 1), search.download(FILM, theirs.results[1].token, 2)]);
  assert.equal(count('download'), 2);
  assert.deepEqual(more.filter(result => result.status === 'rejected').map(result => result.reason.code).filter(code => code !== 'account-limit'), []);
});

test('reaching the daily limit says so with the reset time, and failed attempts do not use up the account', async () => {
  let spent = true;
  let now = Date.parse(RESET) - DAY / 2;
  const { search } = service({ now: () => now, limits: { downloads: 1 }, on: { download: () => spent
    ? reply(406, { requests: 6, remaining: -1, message: 'You have downloaded your allowed 5 subtitles for 24h.', reset_time_utc: RESET })
    : reply(200, { link: 'https://www.opensubtitles.com/download/x.srt', remaining: 4, reset_time_utc: RESET }) } });
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(add(search), { status: 429, code: 'limit-reached', resetAt: Date.parse(RESET) });
  assert.deepEqual((await search.settings()).quota, { remaining: 0, allowed: null, resetAt: Date.parse(RESET) });
  spent = false;
  assert.deepEqual((await add(search)).quota, { remaining: 4, allowed: null, resetAt: Date.parse(RESET) });
  now += DAY;
  assert.equal((await search.settings()).quota, null, 'yesterday\'s count says nothing about today');
});

test('a refused key, a missing account, a gone file and an outage each have their own reason', async () => {
  for (const [answer, code] of [
    [() => reply(403, { message: 'You cannot consume this service' }), 'key-refused'],
    [() => reply(401, { message: 'Unauthorized' }), 'account-needed'],
    [() => reply(406, { message: 'Invalid file_id', status: 406 }), 'search-again'],
    [() => reply(429, { message: 'API rate limit exceeded' }), 'unreachable'],
    [() => reply(503, '<html>'), 'unreachable'],
    [() => { throw new TypeError('fetch failed'); }, 'unreachable'],
    [() => reply(200, { link: 'https://evil.example/x.srt', remaining: 3 }), 'unreachable']
  ]) await assert.rejects(add(service({ on: { download: answer } }).search), { code });
});

test('the owner login is used for downloads, survives a restart and goes away on sign out', async () => {
  const { dir, search, create, calls, count } = service();
  assert.deepEqual(await search.signIn({ username: ' owner ', password: 'pass-word' }), { enabled: true, key: 'app', account: { name: 'owner', refused: false }, quota: { remaining: 18, allowed: 20, resetAt: null } });
  await add(search);
  const used = calls.find(call => call.endpoint === 'download');
  assert.deepEqual([used.host, used.auth, used.key], ['vip-api.opensubtitles.com', 'Bearer jwt-1', 'app-key']);
  assert.equal(count('login'), 1);
  assert.equal(calls.find(call => call.endpoint === 'file').auth, undefined);
  const restarted = create();
  await Promise.all([add(restarted), restarted.settings()]);
  assert.equal(count('login'), 2, 'two users at once share one sign-in');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'opensubtitles.login')).mode & 0o777, 0o600);
  assert.equal((await restarted.signOut()).account, null);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await create().settings()).account, null);
});

test('on desktop the login is encrypted by the operating system', async () => {
  const secure = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).map(byte => byte ^ 1), decryptString: raw => Buffer.from(raw.map(byte => byte ^ 1)).toString() };
  const { dir, search, create } = service({ secure });
  await search.signIn({ username: 'owner', password: 'pass-word' });
  assert.equal(fs.readFileSync(path.join(dir, 'opensubtitles.login')).includes('pass-word'), false);
  assert.equal((await create().settings()).account.name, 'owner');
});

test('a login reply that names another host is refused and nothing is saved or sent there', async () => {
  for (const base_url of ['evil.example', 'api.opensubtitles.com.evil.example', 'api.opensubtitles.com:8443', 'x@evil.example']) {
    const { dir, search, calls } = service({ on: { login: () => reply(200, { base_url, token: 'jwt-1' }) } });
    await assert.rejects(search.signIn({ username: 'owner', password: 'pass-word' }), { code: 'unreachable' });
    assert.deepEqual([calls.length, fs.readdirSync(dir)], [1, []]);
  }
});

test('a login that stops being accepted is tried once, dropped, and downloads go on without it', async () => {
  let accepted = true;
  const { dir, search, create, calls, count } = service({ on: { login: () => accepted ? reply(200, { base_url: 'api.opensubtitles.com', token: 'jwt-1' }) : reply(401, { message: 'Error, invalid username/password' }) } });
  await assert.rejects(service({ on: { login: () => reply(401, {}) } }).search.signIn({ username: 'owner', password: 'wrong' }), { status: 400, code: 'sign-in-refused' });
  await search.signIn({ username: 'owner', password: 'pass-word' });
  accepted = false;
  const restarted = create();
  await add(restarted);
  assert.equal(calls.findLast(call => call.endpoint === 'download').auth, undefined);
  assert.deepEqual((await restarted.settings()).account, { name: 'owner', refused: true });
  await create().settings();
  assert.equal(count('login'), 2);
  assert.equal(fs.readFileSync(path.join(dir, 'opensubtitles.login'), 'utf8').includes('pass-word'), false);
});

test('an expired token is replaced once, and a token that never works does not loop', async () => {
  const token = (_call, nth) => reply(200, { base_url: 'api.opensubtitles.com', token: `jwt-${nth}` });
  const invalid = () => reply(406, { message: 'invalid token' });
  const link = reply.bind(null, 200, { link: 'https://www.opensubtitles.com/download/x.srt', remaining: 19 });
  const expired = service({ on: { login: token, download: call => call.auth === 'Bearer jwt-1' ? invalid() : link() } });
  await expired.search.signIn({ username: 'owner', password: 'pass-word' });
  await add(expired.search);
  assert.equal(expired.count('login'), 2);
  const broken = service({ on: { login: token, download: invalid } });
  await broken.search.signIn({ username: 'owner', password: 'pass-word' });
  await assert.rejects(add(broken.search), { code: 'unreachable' });
  assert.deepEqual([broken.count('login'), broken.count('download')], [2, 2]);
});
