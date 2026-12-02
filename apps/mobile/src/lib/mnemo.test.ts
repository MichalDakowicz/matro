import test from 'node:test';
import assert from 'node:assert/strict';
import { average, mnemoTitleUrls, parseTitleLink, ratingBody, roundCategory, roundOverall, scoresOf, stepLink, titleKeyFor, toggleTick, type LinkState } from './mnemo.ts';

const link = { code: 'ABCD-EFGH', approveUrl: 'https://log-mnemo.web.app/link?code=ABCDEFGH', expiresAt: '2026-12-02T12:10:00Z' };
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
test('the whole scorecard is sent, zero as null; a show title sends only its overall', () => {
  const scores = { overall: 4.1, story: 4, acting: 0, ending: 3.5, enjoyment: 0 };
  assert.deepEqual(ratingBody('movie:603', scores), { overall: 4.1, story: 4, acting: null, ending: 3.5, enjoyment: null });
  assert.deepEqual(ratingBody('tv:1399:s1', scores), { overall: 4.1, story: 4, acting: null, ending: 3.5, enjoyment: null });
  assert.deepEqual(ratingBody('tv:1399', scores), { overall: 4.1 });
});
test('average only counts rated values and never invents a score', () => {
  assert.equal(average([4, 0, 3.5, 0]), 3.8);
  assert.equal(average([0, 0, 0, 0]), null);
  assert.equal(average([]), null);
  assert.equal(average([5, 4, 4]), 4.3);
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
test('link poll: a late answer after the wait ended changes nothing', () => {
  const idle: LinkState = { phase: 'idle' };
  assert.deepEqual(stepLink(idle, { type: 'poll', result: { status: 'expired' } }), { state: idle, next: 'stop' });
  assert.equal(stepLink({ phase: 'linked' }, { type: 'pollError', status: 409, message: 'x' }).next, 'stop');
});
