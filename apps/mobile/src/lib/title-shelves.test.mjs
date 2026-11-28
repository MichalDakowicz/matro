import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionShelves, packCollections, titleShelves } from '../../../../packages/core/client/title-shelves.js';

const movie = (id, collection) => [{ id, kind: 'movie', collection }];
test('lists become shelves and TMDB collections need two titles', () => {
  const groups = [movie('a', { id: 1, name: 'Saga' }), movie('b', { id: 1, name: 'Saga' }), movie('c', { id: 2, name: 'Solo' })];
  const metadata = item => ({ collection: item.collection });
  const shelves = titleShelves(groups, [{ id: 'watch-later', name: 'Watch Later', titles: ['c', 'gone'] }, { id: 'x', name: 'Empty', titles: [] }], item => item.id);
  assert.deepEqual(shelves.map(shelf => [shelf.id, shelf.groups.length]), [['watch-later', 1]]);
  assert.deepEqual(collectionShelves(groups, metadata).map(shelf => [shelf.id, shelf.groups.length]), [['tmdb-1', 2]]);
});

test('the Movies grid packs each collection where its first member stood', () => {
  const groups = [movie('x'), movie('b', { id: 1, name: 'Saga' }), movie('c', { id: 2, name: 'Solo' }), movie('a', { id: 1, name: 'Saga' })];
  const packed = packCollections(groups, item => ({ collection: item.collection }));
  assert.deepEqual(packed.map(entry => Array.isArray(entry) ? entry[0].id : entry.id), ['x', 'tmdb-1', 'c']);
  assert.deepEqual(packed[1].groups.map(items => items[0].id), ['b', 'a']);
});
