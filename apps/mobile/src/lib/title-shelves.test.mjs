import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionShelves, packCollections } from '../../../../packages/core/client/title-shelves.js';

const movie = (id, collection) => [{ id, kind: 'movie', collection }];
test('TMDB collections need two titles', () => {
  const groups = [movie('a', { id: 1, name: 'Saga' }), movie('b', { id: 1, name: 'Saga' }), movie('c', { id: 2, name: 'Solo' })];
  const metadata = item => ({ collection: item.collection });
  assert.deepEqual(collectionShelves(groups, metadata).map(shelf => [shelf.id, shelf.groups.length]), [['tmdb-1', 2]]);
});

test('the Movies grid packs each collection where its first member stood', () => {
  const groups = [movie('x'), movie('b', { id: 1, name: 'Saga' }), movie('c', { id: 2, name: 'Solo' }), movie('a', { id: 1, name: 'Saga' })];
  const packed = packCollections(groups, item => ({ collection: item.collection }));
  assert.deepEqual(packed.map(entry => Array.isArray(entry) ? entry[0].id : entry.id), ['x', 'tmdb-1', 'c']);
  assert.deepEqual(packed[1].groups.map(items => items[0].id), ['b', 'a']);
});

test('a Prequel collection joins its parent, which keeps the lower id and name', () => {
  const groups = [movie('p', { id: 9, name: 'Saga Prequel Collection' }), movie('a', { id: 1, name: 'Saga Collection' })];
  const [shelf] = collectionShelves(groups, item => ({ collection: item.collection }));
  assert.deepEqual([shelf.id, shelf.name, shelf.groups.length], ['tmdb-1', 'Saga Collection', 2]);
});

test('films in a collection run oldest first, the same year by title, no year last', () => {
  const film = (id, year) => [{ id, kind: 'movie', group: id, year }];
  const groups = [film('Undated', undefined), film('Zulu', 2001), film('Old', '1999'), film('Alpha', 2001)];
  const metadata = item => ({ year: item.year, collection: { id: 1, name: 'Saga' } });
  const [entry] = packCollections(groups, metadata);
  assert.deepEqual(entry.groups.map(items => items[0].id), ['Old', 'Alpha', 'Zulu', 'Undated']);
  assert.equal(entry.lead[0].id, 'Undated');
});
