import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTitles, sortKey, titleLetter } from '../../../../packages/core/client/library-browse.js';
import { jumpIndex, letterAt, letterPos, letterStarts } from './letters.ts';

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

test('each present letter points at its first title, and "#" stays one run', () => {
  const names = ['Batman', '10 Things', 'Dune', 'Alien', 'Aliens', 'Война и мир', 'The Birds', 'Casablanca', ''].sort(compareTitles);
  assert.deepEqual(letterStarts(names), [{ letter: '#', index: 0 }, { letter: 'A', index: 3 }, { letter: 'B', index: 5 }, { letter: 'C', index: 7 }, { letter: 'D', index: 8 }]);
  assert.deepEqual(letterStarts([]), []);
});

test('a jump only goes to a letter still in the grid and a title inside it', () => {
  const starts = [{ letter: 'A', index: 0 }, { letter: 'M', index: 9 }];
  assert.equal(jumpIndex(starts, 'M', 10), 9);
  assert.equal(jumpIndex(starts, 'M', 9), null);
  assert.equal(jumpIndex(starts, 'Z', 10), null);
  assert.equal(jumpIndex([], 'A', 0), null);
});

test('a finger position maps to a letter and clamps past either end', () => {
  assert.equal(letterAt(4, 0, 400), 0);
  assert.equal(letterAt(4, 99, 400), 0);
  assert.equal(letterAt(4, 100, 400), 1);
  assert.equal(letterAt(4, 399, 400), 3);
  assert.equal(letterAt(4, -20, 400), 0);
  assert.equal(letterAt(4, 900, 400), 3);
});

test('the bulge follows the finger between letter centres and stays on the strip', () => {
  assert.equal(letterPos(4, 0, 100), 0);
  assert.equal(letterPos(4, 12.5, 100), 0);
  assert.equal(letterPos(4, 25, 100), .5);
  assert.equal(letterPos(4, 100, 100), 3);
  assert.equal(letterPos(4, -30, 100), 0);
});
