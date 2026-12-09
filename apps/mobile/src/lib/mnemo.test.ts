import test from 'node:test';
import assert from 'node:assert/strict';
import { average, ratedSeasons, seasonList, dirtyBody, imdbUrl, isExpired, mnemoTitleUrls, parseTitleLink, reelScores, roundCategory, roundOverall, safeWebUrl, scoresOf, stepLink, suggestionsSuperseded, titleKeyFor, tmdbUrl, toggleTick, type LinkState } from './mnemo.ts';

const link = { code: 'ABCD-EFGH', approveUrl: 'https://log-mnemo.web.app/link?code=ABCDEFGH', expiresAt: '2099-12-02T12:10:00Z' };
const waiting: LinkState = { phase: 'waiting', link };

test('title links read type, id and season', () => {
  assert.deepEqual(parseTitleLink('matro://title/movie/603'), { type: 'movie', tmdbId: 603, season: undefined, key: 'movie:603' });
  assert.deepEqual(parseTitleLink('matro://title/tv/1399/s2'), { type: 'tv', tmdbId: 1399, season: 2, key: 'tv:1399' });
  assert.deepEqual(parseTitleLink('MATRO://Title/TV/1399/S0/?ref=mnemo#x'), { type: 'tv', tmdbId: 1399, season: 0, key: 'tv:1399' });
  assert.equal(parseTitleLink(' matro:///title/movie/9 ')?.key, 'movie:9');
});
test('anything that is not a title link is ignored', () => {
  for (const url of [null, undefined, '', 'https://matro.example.com/title/movie/603', 'matro://title/movie', 'matro://title/movie/0', 'matro://title/movie/abc', 'matro://title/movie/603/s1',
    'matro://title/anime/603', 'matro://title/tv/1399/s', 'matro://title/tv/1399/2', 'matro://library/movie/603', 'matro://title/movie/603/extra', 'matro://title/movie/-5', 'matro://title/movie/1234567890'])
    assert.equal(parseTitleLink(url), null, String(url));
});
test('Mnemo urls: app link and web fallback', () => {
  assert.deepEqual(mnemoTitleUrls('https://log-mnemo.web.app/', 'tv:1399'), { app: 'mnemo://title/tv/1399', web: 'https://log-mnemo.web.app/title/tv/1399' });
  assert.equal(mnemoTitleUrls('https://x.test', 'movie:603').web, 'https://x.test/title/movie/603');
});
test('server addresses open only as plain http(s) with a host', () => {
  for (const ok of ['https://log-mnemo.web.app/link?code=ABCD', 'http://192.168.1.5:8080/x', ' HTTPS://x.test ']) assert.equal(safeWebUrl(ok), ok.trim(), ok);
  for (const bad of [undefined, null, 42, '', 'javascript:alert(1)', 'intent://x#Intent;scheme=http;end', 'file:///etc/passwd', 'mnemo://title/movie/1', 'ftp://x.test', 'https://', 'https:///x', 'http://user:pw@x.test/', 'https://x.test\\@evil.test', 'https://x .test', '//x.test', 'x.test'])
    assert.equal(safeWebUrl(bad), null, String(bad));
});
test('TMDB and IMDb links are built from the key and id, never from free text', () => {
  assert.equal(tmdbUrl('movie:603'), 'https://www.themoviedb.org/movie/603');
  assert.equal(tmdbUrl('tv:1399:s2'), 'https://www.themoviedb.org/tv/1399');
  for (const bad of ['javascript:1', 'anime:1', 'movie:../x', 'movie:']) assert.equal(tmdbUrl(bad), null, bad);
  assert.equal(imdbUrl('tt0133093'), 'https://www.imdb.com/title/tt0133093/');
  for (const bad of ['tt', 'nm1', 'tt1/../x', 'tt1 ', undefined, 5]) assert.equal(imdbUrl(bad), null, String(bad));
});
test('a missing or bad web address leaves the app link and does not throw', () => {
  for (const webUrl of [undefined, null, '', 'javascript:alert(1)', 'intent://x'])
    assert.deepEqual(mnemoTitleUrls(webUrl, 'movie:603'), { app: 'mnemo://title/movie/603', web: null }, String(webUrl));
  assert.equal(mnemoTitleUrls('https://x.test/base/?q=1#h', 'tv:1399:s1').web, 'https://x.test/base/title/tv/1399');
});
test('a title type outside movie and tv does not leak into the key', () => {
  assert.equal(titleKeyFor({ tmdbId: 5, type: 'javascript:1' as never }, false), 'movie:5');
  assert.equal(titleKeyFor({ tmdbId: 5, type: '' as never }, true), 'tv:5');
});
test('title keys need a TMDB id; seasons only on shows', () => {
  assert.equal(titleKeyFor({ tmdbId: 603 }, false), 'movie:603');
  assert.equal(titleKeyFor({ tmdbId: 1399 }, true), 'tv:1399');
  assert.equal(titleKeyFor({ tmdbId: 1399, type: 'tv' }, true, 1), 'tv:1399:s1');
  assert.equal(titleKeyFor({ tmdbId: 603, type: 'movie' }, false, 1), null);
  assert.equal(titleKeyFor({ tmdbId: 1399, type: 'tv' }, true, 1000), null);
  for (const meta of [undefined, {}, { tmdbId: 0 }, { tmdbId: 1.5 }, { tmdbId: -1 }]) assert.equal(titleKeyFor(meta, false), null);
});
test('overall rounds to 0.1, categories to half points, both inside 0 to 5', () => {
  assert.equal(roundOverall(3.4000000000000004), 3.4);
  assert.equal(roundOverall(2.96), 3);
  assert.equal(roundOverall(7), 5);
  assert.equal(roundOverall(-1), 0);
  assert.equal(roundOverall(NaN), 0);
  assert.equal(roundCategory(3.3), 3.5);
  assert.equal(roundCategory(3.2), 3);
  assert.equal(roundCategory(9), 5);
  assert.equal(roundCategory(-0.4), 0);
});
test('stored scorecards read as scores, 0 meaning unrated', () => {
  assert.deepEqual(scoresOf(null), { overall: 0, story: 0, acting: 0, ending: 0, enjoyment: 0 });
  assert.deepEqual(scoresOf({ overall: 4.2, story: null, acting: 3.5, ending: 0 }), { overall: 4.2, story: 0, acting: 3.5, ending: 0, enjoyment: 0 });
  assert.equal(scoresOf({ value: 3 }).overall, 3);
  assert.equal(scoresOf({ overall: -2, story: NaN }).overall, 0);
});
test('only the edited fields are sent, zero as null; a show title sends only its overall', () => {
  assert.deepEqual(dirtyBody('movie:603', { story: 4, acting: 0 }), { story: 4, acting: null });
  assert.deepEqual(dirtyBody('tv:1399:s1', { overall: 4.1, ending: 3.5 }), { overall: 4.1, ending: 3.5 });
  assert.deepEqual(dirtyBody('tv:1399', { overall: 4.1, story: 4 }), { overall: 4.1 });
  assert.deepEqual(dirtyBody('movie:603', {}), {});
});
test('average only counts rated values and never invents a score', () => {
  assert.equal(average([4, 0, 3.5, 0]), 3.8);
  assert.equal(average([0, 0, 0, 0]), null);
  assert.equal(average([]), null);
  assert.equal(average([5, 4, 4]), 4.3);
  assert.equal(average([3, 3.1]), 3);
});
test('the season list is the most of TMDB, owned and rated seasons with gaps filled', () => {
  assert.deepEqual(seasonList(null, [1, 3], []), [1, 2, 3]);
  assert.deepEqual(seasonList(5, [2], [4]), [1, 2, 3, 4, 5]);
  assert.deepEqual(seasonList(2, [1], [0, 4]), [1, 2, 3, 4]);
  assert.deepEqual(seasonList(undefined, [], []), []);
  assert.deepEqual(ratedSeasons('tv:1', { 'tv:1:s2': {}, 'tv:1:s0': {}, 'tv:10:s3': {}, 'tv:1': {} }).sort(), [0, 2]);
});
test('tapping the current score clears it', () => {
  assert.equal(toggleTick(3, 3), 0);
  assert.equal(toggleTick(3, 4.5), 4.5);
  assert.equal(toggleTick(0, 0.5), 0.5);
});

test('link poll: a started code waits and polls', () => {
  assert.deepEqual(stepLink({ phase: 'idle' }, { type: 'started', link }), { state: { phase: 'waiting', link, note: undefined }, next: 'poll' });
  assert.equal(stepLink(waiting, { type: 'poll', result: { status: 'pending' } }).next, 'poll');
});
test('link poll: linked and expired stop', () => {
  const done = stepLink(waiting, { type: 'poll', result: { status: 'linked', enabled: true, linked: true, name: 'Ada', lastSync: null, webUrl: 'https://log-mnemo.web.app' } });
  assert.deepEqual(done, { state: { phase: 'linked' }, next: 'stop' });
  assert.deepEqual(stepLink(waiting, { type: 'poll', result: { status: 'expired' } }), { state: { phase: 'expired', link }, next: 'stop' });
});
test('link poll: a claim lost to someone else restarts with a note', () => {
  for (const event of [{ status: 409, message: 'x' }, { code: 'mnemo-claim-lost', status: 400, message: 'x' }] as const) {
    const step = stepLink(waiting, { type: 'pollError', ...event });
    assert.equal(step.next, 'restart');
    assert.match((step.state as { note: string }).note, /already used/);
  }
});
test('link poll: rate limits and outages keep waiting, other refusals stop', () => {
  for (const status of [undefined, 429, 500, 503]) assert.deepEqual(stepLink(waiting, { type: 'pollError', status, message: 'x' }), { state: waiting, next: 'poll' }, String(status));
  for (const status of [400, 401, 403, 404]) assert.deepEqual(stepLink(waiting, { type: 'pollError', status, message: 'No link.' }), { state: { phase: 'error', message: 'No link.' }, next: 'stop' }, String(status));
});
test('link poll: past the deadline a dropped connection or outage stops instead of waiting', () => {
  const dead = { ...link, expiresAt: '2026-12-02T12:10:00Z' }, old: LinkState = { phase: 'waiting', link: dead };
  const after = Date.parse('2026-12-02T12:10:01Z'), before = Date.parse('2026-12-02T12:09:00Z');
  const expired = { state: { phase: 'expired', link: dead }, next: 'stop' };
  for (const status of [undefined, 429, 503]) assert.deepEqual(stepLink(old, { type: 'pollError', status, message: 'x' }, after), expired, String(status));
  assert.equal(stepLink(old, { type: 'pollError', status: undefined, message: 'x' }, before).next, 'poll');
  assert.deepEqual(stepLink(old, { type: 'check' }, after), expired);
  assert.equal(stepLink(old, { type: 'check' }, before).next, 'poll');
  assert.equal(stepLink(old, { type: 'poll', result: { status: 'linked', enabled: true, linked: true, name: null, lastSync: null, webUrl: '' } }, after).state.phase, 'linked');
  assert.equal(stepLink({ phase: 'idle' }, { type: 'check' }, after).next, 'stop');
  assert.equal(isExpired({ expiresAt: 'nonsense' }, after), false);
});
test('only a 409 with suggestions-superseded is the quiet kind of failure', () => {
  assert.equal(suggestionsSuperseded({ status: 409, code: 'suggestions-superseded' }), true);
  for (const bad of [{ status: 409, code: 'account-changed' }, { status: 500, code: 'suggestions-superseded' }, { status: 409 }, new Error('x'), null, undefined, 'suggestions-superseded'])
    assert.equal(suggestionsSuperseded(bad), false);
});
test('link poll: a late answer after the wait ended changes nothing', () => {
  const idle: LinkState = { phase: 'idle' };
  assert.deepEqual(stepLink(idle, { type: 'poll', result: { status: 'expired' } }), { state: idle, next: 'stop' });
  assert.equal(stepLink({ phase: 'linked' }, { type: 'pollError', status: 409, message: 'x' }).next, 'stop');
});

test('the reel shows TMDB and your own Mnemo overall, leaving out whichever is missing', () => {
  const movie = { tmdbId: 603, type: 'movie' as const };
  assert.deepEqual(reelScores(7.84, { 'movie:603': { overall: 4.2 } }, movie, false), { text: 'TMDB 7.8 · Mnemo 4.2', label: 'TMDB rating 7.8, Your Mnemo rating 4.2 out of 5' });
  assert.equal(reelScores(7.8, {}, movie, false)?.text, 'TMDB 7.8');
  assert.equal(reelScores(undefined, { 'movie:603': { value: 3 } }, movie, false)?.text, 'Mnemo 3.0');
  assert.equal(reelScores(7.8, { 'tv:603': { overall: 5 } }, movie, false)?.text, 'TMDB 7.8');
  assert.equal(reelScores(0, { 'movie:603': { overall: 0 } }, movie, false), null);
  assert.equal(reelScores(7.8, { 'tv:1399': { overall: 4 } }, { tmdbId: 1399, type: 'tv' }, true)?.text, 'TMDB 7.8 · Mnemo 4.0');
});
