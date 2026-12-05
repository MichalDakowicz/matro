import test from 'node:test';
import assert from 'node:assert/strict';
import { browseIdentity, frameFailed } from './browse-identity.ts';
import { continueFramePath, framePath } from '../player/playerTools.ts';

test('browse identity distinguishes destinations and filters', () => {
  assert.notEqual(browseIdentity('movie', 'all'), browseIdentity('list:tmdb-1', 'all'));
  assert.notEqual(browseIdentity('movie', 'all'), browseIdentity('movie', 'done'));
});
test('frame failure resets for a refreshed session or changed frame', () => {
  const headers = {}; const failure = { uri: 'frame', headers };
  assert.equal(frameFailed(failure, 'frame', headers), true);
  assert.equal(frameFailed(failure, 'frame', {}), false);
  assert.equal(frameFailed(failure, 'other', headers), false);
});
test('continue frames use whole seconds while seek frames use 2 s buckets', () => {
  assert.match(continueFramePath('id', 13.9, 480), /t=13&/);
  assert.match(framePath('id', 13.9, 480), /t=12&/);
});
