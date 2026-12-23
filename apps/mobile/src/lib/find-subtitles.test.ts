import test from 'node:test';
import assert from 'node:assert/strict';
import { nothingFound, OFFLINE_SEARCH, resultMeta, searchProblem } from './find-subtitles.ts';

const failed = (code?: string, status = 502) => ({ message: 'Server words.', status, code });

test('only the head account is offered the sign-in and the settings', () => {
  for (const code of ['limit-reached', 'account-needed']) {
    assert.equal(searchProblem(failed(code), true).signIn, true);
    assert.equal(searchProblem(failed(code), false).signIn, false);
  }
  assert.equal(searchProblem(failed('key-refused'), true).settings, true);
  assert.equal(searchProblem(failed('key-refused'), false).settings, false);
  assert.match(searchProblem(failed('search-off', 403), false).text, /Only the head account/);
});
test('a spent allowance offers no retry, an unreachable service does', () => {
  assert.equal(searchProblem(failed('limit-reached', 429), false).retry, undefined);
  assert.equal(searchProblem(failed('account-limit', 429), false).retry, undefined);
  assert.equal(searchProblem(failed('unreachable'), false).retry, true);
});
test('a request that never reached the server reads as offline, not as a raw network error', () => {
  assert.equal(searchProblem(new TypeError('Network request failed'), false).text, OFFLINE_SEARCH);
});
test('an empty search says what was searched; an older server says nothing about it', () => {
  assert.equal(nothingFound({ title: 'Dark', year: null, season: 1, episode: 3, language: 'pl' }, 'Polish'), 'No subtitles found for “Dark” S1 E3, Polish.');
  assert.equal(nothingFound(undefined, 'Polish'), 'No subtitles found.');
});
test('a hash match and the kind are tagged on the row', () => {
  assert.equal(resultMeta({ token: 't', name: 'n', language: 'en', kind: 'sdh', exact: true }, 'English'), 'English · Made for this file · SDH');
});
