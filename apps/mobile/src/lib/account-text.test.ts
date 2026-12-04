import test from 'node:test';
import assert from 'node:assert/strict';
import { activitySummary, streamMeta, streamName, subtitleMeta } from './account-text.ts';

test('subtitle rows say language, type, title and episode, and who added them for admins', () => {
  const show = { id: 1, name: 'Fan', language: 'en', kind: 'forced' as const, groupTitle: 'Show', itemKind: 'show', season: 1, episode: 2, addedBy: 'ann' };
  assert.equal(subtitleMeta(show, true), 'English · Forced only · Show S01E02 · by ann');
  assert.equal(subtitleMeta(show, false), 'English · Forced only · Show S01E02');
  assert.equal(subtitleMeta({ ...show, itemKind: 'movie', groupTitle: 'Film' }, false), 'English · Forced only · Film');
});

test('activity lines match the web profile', () => {
  assert.equal(activitySummary({ active: 1, capacity: 2, bytes: 3e9 }), '1/2 preparing · 3.0 GB playback cache');
  assert.equal(streamName({ username: 'a', mode: 'copy', title: 'Pilot', groupTitle: 'Show', season: 1, episode: 3 }), 'Show · S1E3 · Pilot');
  assert.equal(streamMeta({ username: 'a', mode: 'copy', encoder: 'nvenc', buffering: true, title: 'x' }), 'a · copy · nvenc · Buffering');
  assert.equal(streamMeta({ username: 'a', mode: 'copy', title: 'x' }), 'a · copy');
});
