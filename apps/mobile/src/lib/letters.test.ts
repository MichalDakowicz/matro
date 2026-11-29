import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTitles, sortKey, titleLetter } from '../../../../packages/core/client/library-browse.js';
import { jumpRow, letterAt, letterRows } from './letters.ts';

test('title order ignores a leading article, case and accents, with "#" titles first as one block', () => {
  const names = ['The Matrix', 'alien', '12 Angry Men', 'An Education', 'Élite', 'A Quiet Place', 'Batman', 'Theodore', '千と千尋', '', '9 Songs'];
  assert.deepEqual([...names].sort(compareTitles), ['', '9 Songs', '12 Angry Men', '千と千尋', 'alien', 'Batman', 'An Education', 'Élite', 'The Matrix', 'A Quiet Place', 'Theodore']);
});

test('one folded key drives both the sort and the letter', () => {
  assert.equal(sortKey('Łowca androidów'), 'lowca androidow');
  assert.equal(sortKey('ßeta'), 'sseta');
  assert.equal(sortKey('The Ørsted'), 'orsted');
  assert.deepEqual(['Łowca', 'Kino', 'Mama', 'Lalka'].sort(compareTitles), ['Kino', 'Lalka', 'Łowca', 'Mama']);
  assert.equal(titleLetter('Łowca'), 'L');
  assert.equal(titleLetter('ßeta'), 'S');
  assert.equal(titleLetter('Æon Flux'), 'A');
  assert.equal(titleLetter('The Matrix'), 'M');
  assert.equal(titleLetter('A Quiet Place'), 'Q');
  assert.equal(titleLetter('Theodore'), 'T');
  assert.equal(titleLetter('Élite'), 'E');
  assert.equal(titleLetter('12 Angry Men'), '#');
  assert.equal(titleLetter('千と千尋'), '#');
  assert.equal(titleLetter('Война и мир'), '#');
  assert.equal(titleLetter(''), '#');
  assert.equal(titleLetter('A'), 'A');
});

test('each present letter points at the row of its first title, and "#" stays one run', () => {
  const names = ['Batman', '10 Things', 'Dune', 'Alien', 'Aliens', 'Война и мир', 'The Birds', 'Casablanca', ''].sort(compareTitles);
  assert.deepEqual(letterRows(names, 3), [{ letter: '#', row: 0 }, { letter: 'A', row: 1 }, { letter: 'B', row: 1 }, { letter: 'C', row: 2 }, { letter: 'D', row: 2 }]);
  assert.deepEqual(letterRows([], 3), []);
});

test('a jump only goes to a letter still in the grid and a row inside it', () => {
  const rows = [{ letter: 'A', row: 0 }, { letter: 'M', row: 9 }];
  assert.equal(jumpRow(rows, 'M', 10), 9);
  assert.equal(jumpRow(rows, 'M', 9), null);
  assert.equal(jumpRow(rows, 'Z', 10), null);
  assert.equal(jumpRow([], 'A', 0), null);
});

test('a finger position maps to a letter and clamps past either end', () => {
  assert.equal(letterAt(4, 0, 400), 0);
  assert.equal(letterAt(4, 99, 400), 0);
  assert.equal(letterAt(4, 100, 400), 1);
  assert.equal(letterAt(4, 399, 400), 3);
  assert.equal(letterAt(4, -20, 400), 0);
  assert.equal(letterAt(4, 900, 400), 3);
});
