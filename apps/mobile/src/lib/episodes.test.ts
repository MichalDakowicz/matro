import test from 'node:test';
import assert from 'node:assert/strict';
import type { Item, Library } from '../../../../packages/core/client/server.ts';
import { episodeArt, episodeTitle, hidesSpoilers, progressText } from './episodes.ts';

const episode = (over: Partial<Item> = {}): Item => ({ id: 'e1', title: 'Show S01E02 Arrival', groupId: 'show', group: 'Show', kind: 'show', season: 1, episode: 2, format: 'MKV', ...over });
const library = (preferences = {}, progress: Library['progress'] = {}): Library => ({ user: { id: 1, username: 'v', role: 'viewer' }, items: [], progress, preferences, metadata: { show: { title: 'Show', backdrop: 'b.jpg', episodes: { 1: { 2: { name: '2 Pilots', still: 's.jpg' } } } } } });

test('a TMDB episode name keeps its number; a file name is cleaned', () => {
  assert.equal(episodeTitle(library(), episode()), '2 Pilots');
  assert.equal(episodeTitle(library(), episode({ season: 2 })), 'Arrival');
  assert.equal(episodeTitle(library(), episode({ prelude: true, title: 'Prelude' })), 'Prelude');
  assert.equal(episodeTitle(library(), episode({ kind: 'movie' })), 'Show');
});

test('spoiler-safe hides art for unwatched episodes only', () => {
  const safe = library({ spoilerSafe: true }), seen = library({ spoilerSafe: true }, { e1: { position: 0, duration: 0, completed: true, updated: 1 } });
  assert.equal(hidesSpoilers(safe, episode()), true);
  assert.equal(hidesSpoilers(seen, episode()), false);
  assert.equal(hidesSpoilers(safe, episode({ kind: 'movie' })), false);
  assert.equal(hidesSpoilers(library(), episode()), false);
  assert.equal(episodeArt(safe, episode()), undefined);
  assert.equal(episodeArt(library(), episode()), 's.jpg');
  assert.equal(episodeArt(seen, episode()), 's.jpg');
});

test('spoiler-safe shows elapsed time only', () => {
  const safe = library({ spoilerSafe: true }), plain = library();
  assert.equal(progressText(safe, episode(), '5:00', '1:00'), '1:00 watched');
  assert.equal(progressText(plain, episode(), '5:00', '1:00'), '5:00 left');
});

test('an edition tag in the file name is not the episode title', () => {
  const plain = episode({ title: 'Northbound S01E01', group: 'Northbound', season: 3, episode: 1 });
  const fourK = episode({ ...plain, id: 'e2', title: 'Northbound S01E01 - 4K', editionLabel: '4K', episodeEditionGroup: 'g' });
  assert.equal(episodeTitle(library(), plain), 'Episode 1');
  assert.equal(episodeTitle(library(), fourK), 'Episode 1');
});
