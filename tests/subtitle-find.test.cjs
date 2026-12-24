const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../packages/core/client/subtitle-find.js');
const later = () => { let done; return { promise: new Promise(resolve => { done = resolve; }), done }; };
const answer = name => ({ results: [{ token: name, name }], searched: { title: name } });

test('a slow answer to an earlier search never replaces the newer one, and a closed dialog ignores both', async () => {
  const { createSubtitleFinder } = await load();
  const asked = [], finder = createSubtitleFinder({ search: () => { asked.push(later()); return asked.at(-1).promise; }, changed: () => {} });
  const first = finder.find({ language: 'en' }), second = finder.find({ language: 'pl' });
  asked[1].done(answer('polish')); await second;
  asked[0].done(answer('english')); await first;
  assert.equal(finder.state.results[0].name, 'polish');
  const third = finder.find({ language: 'de' });
  finder.close(); asked[2].done(answer('german')); await third;
  assert.equal(finder.state.results, null);
});

test('a double press adds once, a failed add can be tried again, and a thrown error becomes a message', async () => {
  const { createSubtitleFinder } = await load();
  const calls = [];
  let fail = true;
  const finder = createSubtitleFinder({ changed: () => {}, add: async token => { calls.push(token); if (fail) throw new Error('offline'); return { text: 'WEBVTT' }; } });
  assert.equal(await finder.take('a'), null);
  assert.equal(finder.state.failure.message, 'offline');
  fail = false;
  const [one, two] = await Promise.all([finder.take('a'), finder.take('a')]);
  assert.deepEqual([one?.text, two, calls.length], ['WEBVTT', null, 2]);
  assert.equal(await finder.take('a'), null, 'an added result is not added again');
  assert.equal(calls.length, 2);
});

test('only the head account without a working login is offered one, and settings only when the service is broken', async () => {
  const { failureOffers, noResultsText } = await load();
  assert.equal(failureOffers('limit-reached', { head: true }).signIn, true);
  assert.equal(failureOffers('limit-reached', { head: true, signedIn: true }).signIn, false);
  assert.equal(failureOffers('limit-reached', {}).signIn, false);
  assert.deepEqual(failureOffers('key-refused', {}), { retry: true, settings: false, signIn: false });
  assert.equal(failureOffers('unreachable', { head: true }).settings, true);
  assert.equal(failureOffers('account-limit', { head: true }).retry, false);
  assert.equal(noResultsText({ title: 'Harbor', year: null, language: 'pl', season: 1, episode: 3 }, () => 'Polish'), 'No subtitles found for “Harbor” S1 E3 in Polish.');
});
