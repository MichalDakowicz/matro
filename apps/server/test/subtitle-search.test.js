const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSubtitleSearch } = require('../../../packages/core/server/subtitle-search');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matro-opensubtitles-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const DAY = 24 * 60 * 60 * 1000, RESET = '2027-01-02T00:00:00.000Z';
const OWNER = { id: 1, owner: true }, VIEWER = { id: 2, owner: false };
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
    logout: () => reply(200, { message: 'token successfully destroyed', status: 200 }),
    file: () => reply(200, 'subtitle text'), ...on
  };
  const fetch = async (url, init = {}) => {
    const { host, pathname, searchParams } = new URL(url), endpoint = pathname.startsWith('/api/v1/') ? pathname.slice(8) : 'file';
    const call = { host, endpoint, method: init.method ?? 'GET', at: performance.now(), query: Object.fromEntries(searchParams), order: [...searchParams.keys()], key: init.headers?.['Api-Key'], auth: init.headers?.Authorization, body: init.body && JSON.parse(init.body) };
    calls.push(call);
    return answers[endpoint](call, calls.filter(entry => entry.endpoint === endpoint).length);
  };
  const create = more => createSubtitleSearch({ dir, fetch, appKey: 'app-key', requestGap: 0, ...options, ...more });
  return { dir, calls, create, search: create(), count: endpoint => calls.filter(call => call.endpoint === endpoint).length };
}
const add = async (search, item = FILM, who = OWNER) => search.download(item, (await search.search(item, 'pl', who)).results[0].token, who);

test('a key from the operator replaces the one shipped with Matro, and a key saved in an older version is ignored', async () => {
  const { dir, search, create, calls } = service({ envKey: 'env-key' });
  fs.writeFileSync(path.join(dir, 'opensubtitles.key'), 'own-key');
  for (const [from, key] of [[search, 'env-key'], [create({ envKey: '' }), 'app-key']]) { await from.search(FILM, 'pl', OWNER); assert.equal(calls.at(-1).key, key); }
  const off = create({ envKey: '', appKey: '' });
  assert.deepEqual(off.status(), { enabled: false });
  await assert.rejects(off.search(FILM, 'pl', OWNER), { status: 403, code: 'search-off' });
});

test('a search sends the file hash OpenSubtitles defines, and marks and lists exact matches first', async () => {
  // Size (0x20008) + first word (0x0123456789abcdef) + last word (2^64 - 1), modulo 2^64. The middle bytes do not count.
  const film = path.join(root, 'private folder name.mkv'), bytes = Buffer.alloc(0x20008);
  bytes.writeBigUInt64LE(0x0123456789abcdefn, 0);
  bytes.fill(0x55, 65536, 65544);
  bytes.fill(0xff, bytes.length - 8);
  fs.writeFileSync(film, bytes);
  const { search, calls } = service({ metadata: () => ({ type: 'movie', imdbId: 'tt0113277', tmdbId: 949 }), on: { subtitles: () => reply(200, { data: [subtitle(1), subtitle(2, { moviehash_match: true, language: 'pt-BR' })] }) } });
  const { results } = await search.search({ ...FILM, path: film }, 'pl', OWNER);
  assert.deepEqual(calls[0].query, { imdb_id: '113277', languages: 'pl', moviehash: '0123456789adcdf6' });
  assert.deepEqual(results.map(({ name, exact, language, region }) => [name, exact, language, region]), [['Release 2', true, 'pt', 'pt-br'], ['Release 1', false, 'pl', null]]);
  assert.equal(JSON.stringify(calls).includes('private'), false);
});

// Cut down from real replies of 2026-12-23: a hash search for a 1984 film also returned these.
const entry = (id, release, feature_details, { hash, files = 1 } = {}) => ({ id: String(id), type: 'subtitle', attributes: { language: 'en', nb_cd: files, hearing_impaired: false, foreign_parts_only: false, release, feature_details,
  files: Array.from({ length: files }, (_, n) => ({ file_id: id + n, cd_number: n + 1, file_name: release })), moviehash_match: hash } });
const BREAKIN = { feature_type: 'Movie', year: 1984, title: "Breakin'", imdb_id: 86998, tmdb_id: 10117 };
const VIKINGS = { feature_type: 'Episode', year: 2014, title: "Brother's War", imdb_id: 3318116, season_number: 2, episode_number: 1, parent_imdb_id: 2306299, parent_tmdb_id: 44217 };
const SEA = { feature_type: 'Movie', year: 2004, title: 'The Sea Inside', imdb_id: 369702, tmdb_id: 1913 };
const HASHED = [entry(10, 'Vikings.S02E01.HDTV', VIKINGS, { hash: true }), entry(20, 'The.Sea.Inside.2004', SEA, { hash: true })];

test('a hash linked to other titles is not called an exact match, by id or by title', async () => {
  const data = [...HASHED, entry(30, 'Breakin.1984.1080p', BREAKIN, { hash: false }), entry(40, 'breakdance', BREAKIN, { hash: true })];
  const film = { ...FILM, title: 'Breakin', year: 1984 };
  for (const metadata of [() => ({ type: 'movie', imdbId: 'tt0086998' }), () => null]) {
    const { results } = await service({ metadata, on: { subtitles: () => reply(200, { data }) } }).search.search(film, 'en', OWNER);
    assert.deepEqual(results.map(({ name, exact }) => [name, exact]), [['breakdance', true], ['Breakin.1984.1080p', false], ['Vikings.S02E01.HDTV', false], ['The.Sea.Inside.2004', false]]);
  }
  // Only strangers for this id: that is no answer, so the title is searched as well.
  const { search } = service({ metadata: () => ({ type: 'movie', imdbId: 'tt9999999' }), on: { subtitles: call => reply(200, { data: call.query.query ? data : HASHED }) } });
  assert.deepEqual((await search.search(film, 'en', OWNER)).results.map(result => result.exact), [true, false, false, false]);
});

test('subtitles split over several CDs are left out, because only the first part would be added', async () => {
  const { search } = service({ on: { subtitles: () => reply(200, { data: [entry(10, 'Breakin 2CD', BREAKIN, { files: 2 }), entry(20, 'Breakin', BREAKIN)] }) } });
  assert.deepEqual((await search.search({ ...FILM, year: 1984 }, 'en', OWNER)).results.map(result => result.name), ['Breakin']);
});

test('many people searching at once stay under five requests a second', async () => {
  const { search, calls } = service({ requestGap: undefined });
  await Promise.all([1, 2, 3, 4, 5, 6].map(id => search.search(FILM, 'pl', { id, owner: false })));
  assert.ok(calls[5].at - calls[0].at >= 1000, `six requests in ${Math.round(calls[5].at - calls[0].at)} ms`);
});

test('an unreadable or tiny file and an id nobody knows still give results, as one search', async () => {
  const tiny = path.join(root, 'tiny.mkv');
  fs.writeFileSync(tiny, 'x');
  const found = call => reply(200, { data: call.query.query ? [subtitle(1)] : [] });
  const { search, calls } = service({ metadata: () => ({ type: 'tv', tmdbId: 65708, title: 'Localised name' }), on: { subtitles: found }, limits: { searches: 1 } });
  const { results, searched } = await search.search({ ...EPISODE, path: tiny }, 'pt', OWNER);
  assert.equal(results.length, 1);
  assert.deepEqual(calls.map(call => call.query), [
    { episode_number: '3', languages: 'pt-br,pt-pt', parent_tmdb_id: '65708', season_number: '1' },
    { episode_number: '3', languages: 'pt-br,pt-pt', query: 'castle rock', season_number: '1', type: 'episode' }]);
  assert.deepEqual(calls[1].order, [...calls[1].order].sort(), 'an unsorted request is redirected');
  assert.deepEqual(searched, { title: 'Castle Rock', year: null, season: 1, episode: 3, language: 'pt' });
  await assert.rejects(search.search(EPISODE, 'pt', OWNER), { status: 429, code: 'account-limit' });
});

test('a title typed by the user replaces the ids, the title and the year', async () => {
  const { search, calls } = service({ metadata: () => ({ type: 'movie', imdbId: 'tt0113277' }) });
  const { searched } = await search.search(FILM, 'pl', OWNER, '  Gorączka ');
  assert.deepEqual(calls[0].query, { languages: 'pl', query: 'gorączka', type: 'movie' });
  assert.equal(searched.title, 'Gorączka');
  await assert.rejects(search.search(FILM, 'pl', OWNER, 'x'.repeat(201)), { status: 400 });
});

test('a search follows a redirect inside OpenSubtitles and never takes the key anywhere else', async () => {
  let target = 'https://vip-api.opensubtitles.com/api/v1/subtitles?cached=1';
  const { search, calls } = service({ on: { subtitles: call => call.query.cached ? reply(200, { data: [subtitle(1)] }) : reply(301, '', { location: target }) } });
  assert.equal((await search.search(FILM, 'pl', OWNER)).results.length, 1);
  target = 'https://evil.example/api/v1/subtitles?cached=1';
  await assert.rejects(search.search(FILM, 'pl', OWNER), { code: 'unreachable' });
  assert.equal(calls.some(call => call.host === 'evil.example'), false);
});

test('a file is downloaded once per account, also when asked twice at once, and a copy is never handed to another account', async () => {
  const { search, count } = service();
  const [mine, theirs] = [await search.search(FILM, 'pl', OWNER), await search.search(FILM, 'pl', VIEWER)];
  const get = (found, who) => search.download(FILM, found.results[0].token, who);
  await Promise.all([get(mine, OWNER), get(mine, OWNER)]);
  assert.equal(count('download'), 1);
  await get(theirs, VIEWER);
  assert.equal(count('download'), 2);
});

test('one viewer cannot use up the five downloads the server shares', async () => {
  const { search, count } = service({ on: { subtitles: () => reply(200, { data: [1, 2, 3, 4].map(id => subtitle(id)) }) } });
  const { results } = await search.search(FILM, 'pl', VIEWER);
  for (const { token } of results.slice(0, 3)) await search.download(FILM, token, VIEWER);
  await assert.rejects(search.download(FILM, results[3].token, VIEWER), { status: 429, code: 'account-limit' });
  assert.equal(count('download'), 3);
  await add(search, FILM, { id: 3, owner: false });
});

test('reaching the daily limit says so with the reset time, and failed attempts do not use up the account', async () => {
  let spent = true;
  let now = Date.parse(RESET) - DAY / 2;
  const { search } = service({ now: () => now, limits: { ownerDownloads: 1 }, on: { download: () => spent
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
  assert.deepEqual(await search.signIn({ username: ' owner ', password: 'pass-word' }), { enabled: true, account: { name: 'owner', refused: false }, quota: { remaining: 18, allowed: 20, resetAt: null } });
  await add(search);
  const used = calls.find(call => call.endpoint === 'download');
  assert.deepEqual([used.host, used.auth, used.key], ['vip-api.opensubtitles.com', 'Bearer jwt-1', 'app-key']);
  assert.equal(count('login'), 1);
  assert.equal(calls.find(call => call.endpoint === 'file').auth, undefined);
  const restarted = create();
  await Promise.all([add(restarted), restarted.settings()]);
  assert.equal(count('login'), 2, 'two requests at once share one sign-in');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'opensubtitles.login')).mode & 0o777, 0o600);
  assert.equal((await restarted.signOut()).account, null);
  for (const until = Date.now() + 5000; !count('logout') && Date.now() < until;) await new Promise(setImmediate);
  assert.deepEqual(calls.filter(call => call.endpoint === 'logout').map(call => [call.method, call.host, call.auth]), [['DELETE', 'vip-api.opensubtitles.com', 'Bearer jwt-1']]);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await create().settings()).account, null);
});

test('the login is used for the searches and downloads of its owner only', async () => {
  const { search, calls } = service();
  await search.signIn({ username: 'owner', password: 'pass-word' });
  const used = async who => { const from = calls.length; const { quota } = await add(search, FILM, who); return [calls.slice(from).filter(call => call.endpoint !== 'file').map(call => call.auth), quota.remaining]; };
  assert.deepEqual(await used(OWNER), [['Bearer jwt-1', 'Bearer jwt-1'], 4]);
  assert.deepEqual(await used(VIEWER), [[undefined, undefined], 4]);
});

test('signing out while a download runs does not bring the old count back', async () => {
  let answer;
  const { search } = service({ on: { download: () => new Promise(resolve => { answer = () => resolve(reply(200, { link: 'https://www.opensubtitles.com/download/x.srt', remaining: 17, reset_time_utc: RESET })); }) } });
  await search.signIn({ username: 'owner', password: 'pass-word' });
  const running = add(search);
  while (!answer) await new Promise(setImmediate);
  assert.deepEqual(await search.signOut(), { enabled: true, account: null, quota: null });
  answer();
  assert.equal((await running).quota, null);
  assert.equal((await search.settings()).quota, null);
});

test('failed sign-ins wait longer each time, and a pair that was just refused is not sent again', async () => {
  let time = 0;
  const { search, count } = service({ now: () => time, on: { login: () => reply(401, {}) } });
  const attempt = password => search.signIn({ username: 'owner', password }).then(() => 'in', error => error.code);
  assert.deepEqual([await attempt('a'), await attempt('a'), await attempt('b')], ['sign-in-refused', 'sign-in-refused', 'sign-in-paused']);
  assert.equal(count('login'), 1);
  // Someone, or something, tries a new password every second for an hour.
  for (time = 1000; time < 60 * 60 * 1000; time += 1000) await attempt(`p${time}`);
  assert.ok(count('login') < 30, `${count('login')} sign-ins in an hour`);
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
  for (const answer of [invalid, () => reply(500, 'JWT is invalid')]) {
    const broken = service({ on: { login: token, download: answer } });
    await broken.search.signIn({ username: 'owner', password: 'pass-word' });
    await assert.rejects(add(broken.search), { code: 'unreachable' });
    assert.deepEqual([broken.count('login'), broken.count('download')], [2, 2]);
  }
});
