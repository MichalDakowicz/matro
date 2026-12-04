const test = require('node:test');
const assert = require('node:assert/strict');
const { addMessage, previewFacts, reconnectDelay, seedValue, temporaryError } = require('../packages/core/client/download-rules.js');

test('send results name what happened', () => {
  assert.equal(addMessage({}, 'Server'), 'Sent to qBittorrent on Server. Preparing media files before starting.');
  assert.equal(addMessage({ duplicate: true }, 'Server'), 'Already in qBittorrent on Server.');
  assert.equal(addMessage({ queued: true, duplicate: true }, 'This PC'), 'Already queued on This PC.');
  assert.equal(addMessage({ queued: ['a'], duplicates: [] }, 'the server', { batch: true }), '1 episode queued on the server.');
  assert.equal(addMessage({ queued: ['a', 'b'], duplicates: ['c'] }, 'the server', { batch: true }), '2 episodes queued on the server. 1 already in Downloads.');
});

test('only connection trouble is temporary, and retries back off to a minute', () => {
  assert.equal(temporaryError(new Error('Could not reach the service. Check it.')), true);
  assert.equal(temporaryError(new Error('qBittorrent returned HTTP 503.')), true);
  assert.equal(temporaryError(new Error('qBittorrent returned HTTP 403.')), false);
  assert.deepEqual([1, 2, 3, 4, 9].map(reconnectDelay), [10000, 20000, 40000, 60000, 60000]);
});

test('preview facts join what TMDB knows and fall back to the catalog', () => {
  const facts = previewFacts({ title: 'Star', originalTitle: 'Star', aliases: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], genres: ['Drama'], rating: 8.6, runtime: 92, seasonCount: 1, cast: [{ name: 'A' }], poster: '/p' });
  assert.equal(facts.facts, 'Drama · TMDB 8.6/10 · 1h 32m · 1 season');
  assert.equal(facts.aliases, 'Also known as a · b · c · d · e · f');
  assert.equal(facts.cast, 'Cast · A');
  assert.equal(facts.credit, 'Metadata and artwork from TMDB');
  assert.equal(previewFacts(null, { summary: 'From the catalog.' }).overview, 'From the catalog.');
  assert.equal(previewFacts(null).overview, 'No description available.');
});

test('unset seeding means ask', () => {
  assert.deepEqual([true, false, null, undefined].map(seedValue), ['yes', 'no', 'ask', 'ask']);
});
