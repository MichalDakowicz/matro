import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, fileMatches, genresOf, searchSummary, sortOptions, welcomeBody } from './browse.ts';
import { browseTitles } from '../../../../packages/core/client/library-browse.js';

test('every sort label has a key the shared browse order understands', () => {
  assert.deepEqual(sortOptions.map(([, label]) => label), ['A–Z', 'Recently added', 'Year', 'Rating']);
  const groups = [[{ id: 'a', title: 'Alpha' }], [{ id: 'b', title: 'Bravo' }]];
  const metadata: Record<string, { year: number; rating: number }> = { a: { year: 2000, rating: 5 }, b: { year: 2020, rating: 9 } };
  const order = (sort: string) => browseTitles(groups, { sort, genre: '', short: false }, (item: { id: string }) => metadata[item.id], (item: { title: string }) => item.title, {}).map((items: { id: string }[]) => items[0].id).join('');
  assert.deepEqual(sortOptions.map(([sort]) => order(sort)), ['ab', 'ab', 'ba', 'ba']);
});
test('genres are unique and sorted', () => {
  assert.deepEqual(genresOf([{ genres: ['War', 'Drama'] }, undefined, { genres: ['Drama'] }]), ['Drama', 'War']);
  assert.deepEqual(genresOf([{}]), []);
});
test('filtered and truly empty grids say different things', () => {
  assert.deepEqual(emptyState(3, true), { heading: '', body: 'No titles match this filter.' });
  assert.deepEqual(emptyState(0, true), { heading: 'Nothing here yet.', body: 'Add a folder on your server to fill this shelf.' });
  assert.equal(emptyState(0, false).body, 'Titles appear here once the head account adds them.');
  assert.deepEqual(emptyState(0, true, true), { heading: 'Nothing saved yet.', body: 'Choose Save offline on a movie or episode to watch it without a connection.' });
  assert.equal(emptyState(3, true, true).body, 'No titles match this filter.');
  assert.match(welcomeBody(true), /Add a folder on your server/);
  assert.match(welcomeBody(false), /once the head account adds a folder/);
});
test('file matches need text, follow the chips and stop at twelve', () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ id: String(i), kind: i % 2 ? 'show' : 'movie', path: `/media/Harbour ${i}.mkv` }));
  assert.deepEqual(fileMatches(items, '  ', 'all', false, {}), []);
  assert.equal(fileMatches(items, 'harbour', 'all', false, {}).length, 12);
  assert.ok(fileMatches(items, 'harbour', 'show', false, {}).every(item => item.kind === 'show'));
  assert.deepEqual(fileMatches(items, 'harbour 1.', 'all', true, { 1: { position: 3 } }), []);
  assert.deepEqual(fileMatches([{ id: 'x', kind: 'movie' }], 'x', 'all', false, {}), []);
});
test('the search summary counts one and many', () => {
  assert.equal(searchSummary(1, 1), '1 result across 1 file');
  assert.equal(searchSummary(0, 40), '0 results across 40 files');
});
