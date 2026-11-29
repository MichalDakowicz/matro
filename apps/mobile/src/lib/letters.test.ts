import test from 'node:test';
import assert from 'node:assert/strict';
import { compareNames, letterAt, letterOf, letterRows } from './letters.ts';

test('title order ignores a leading article, case and accents', () => {
  const names = ['The Matrix', 'alien', '12 Angry Men', 'An Education', 'Élite', 'A Quiet Place', 'Batman', 'Theodore'];
  assert.deepEqual([...names].sort(compareNames), ['12 Angry Men', 'alien', 'Batman', 'An Education', 'Élite', 'The Matrix', 'A Quiet Place', 'Theodore']);
});

test('letters file articles, accents and digits the way the sort does', () => {
  assert.equal(letterOf('The Matrix'), 'M');
  assert.equal(letterOf('A Quiet Place'), 'Q');
  assert.equal(letterOf('Theodore'), 'T');
  assert.equal(letterOf('Élite'), 'E');
  assert.equal(letterOf('12 Angry Men'), '#');
  assert.equal(letterOf('千と千尋'), '#');
  assert.equal(letterOf('A'), 'A');
});

test('each present letter points at the row of its first title', () => {
  const names = ['10 Things', 'Alien', 'Aliens', 'Batman', 'The Birds', 'Casablanca', 'Dune'];
  assert.deepEqual(letterRows(names, 3), [{ letter: '#', row: 0 }, { letter: 'A', row: 0 }, { letter: 'B', row: 1 }, { letter: 'C', row: 1 }, { letter: 'D', row: 2 }]);
  assert.deepEqual(letterRows([], 3), []);
});

test('a finger position maps to a letter and clamps past either end', () => {
  assert.equal(letterAt(4, 0, 400), 0);
  assert.equal(letterAt(4, 99, 400), 0);
  assert.equal(letterAt(4, 100, 400), 1);
  assert.equal(letterAt(4, 399, 400), 3);
  assert.equal(letterAt(4, -20, 400), 0);
  assert.equal(letterAt(4, 900, 400), 3);
});
