import test from 'node:test';
import assert from 'node:assert/strict';
import { initialTracks } from '../../../../packages/core/client/track-preferences.js';
import { addedChoice, nothingFound, OFFLINE_SEARCH, resultMeta, searchProblem, startLanguage } from './find-subtitles.ts';

const failed = (code?: string, status = 502) => ({ message: 'Server words.', status, code });

test('only the head account is offered the sign-in and the settings', () => {
  for (const code of ['limit-reached', 'account-needed']) {
    assert.equal(searchProblem(failed(code), true).signIn, true);
    assert.equal(searchProblem(failed(code), false).signIn, false);
  }
  assert.equal(searchProblem(failed('key-refused'), true).settings, true);
  assert.equal(searchProblem(failed('key-refused'), false).settings, false);
  assert.match(searchProblem(failed('search-off', 403), false).text, /owner can turn it on/);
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
  assert.equal(nothingFound({ title: 'Dark', year: null, season: 1, episode: 3, language: 'pl' }), 'No subtitles found for “Dark” S1 E3 in Polish.');
  assert.equal(nothingFound(undefined), 'No subtitles found.');
});
test('a hash match and the kind are tagged on the row', () => {
  assert.equal(resultMeta({ token: 't', name: 'n', language: 'en', kind: 'sdh', exact: true }), 'English · Made for this file · SDH');
});
test('the two Portugueses can be told apart', () => {
  const row = { token: 't', name: 'n', language: 'pt', kind: 'full' as const };
  assert.equal(resultMeta({ ...row, region: 'pt-br' }), 'Brazilian Portuguese');
  assert.equal(resultMeta({ ...row, region: 'pt-pt' }), 'European Portuguese');
});
test('without a saved preference the search starts in the device language, then English', () => {
  assert.equal(startLanguage('de', 'pl-PL'), 'de');
  assert.equal(startLanguage('', 'pl-PL'), 'pl');
  assert.equal(startLanguage('', 'qq'), 'en');
});
test('an added subtitle is on at the next play although subtitles are off by default', () => {
  const subtitles = [{ index: 1, language: 'pl', title: 'In the file', text: true }, { index: 2, language: 'pl', title: 'Found.One', text: true }];
  const choice = addedChoice({ name: 'Found.One', language: 'pl' });
  assert.equal(initialTracks({ audio: [], subtitles }, undefined, {}).subtitle, null);
  assert.equal(initialTracks({ audio: [], subtitles }, choice, {}).subtitle, 2);
});
