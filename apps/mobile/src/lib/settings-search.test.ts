import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSettings, highlight, locate } from './settings-search.ts';

const sections = [
  { id: 'playback', label: 'Playback', rows: [{ id: 'spoilers', label: 'Hide episode spoilers', hint: 'Keeps the names and stills of episodes you have not watched out of sight.' }, { id: 'subs', label: 'Subtitles you added', terms: ['Edit subtitle label'] }] },
  { id: 'appearance', label: 'Appearance', rows: [{ id: 'theme', label: 'Thème', hint: 'Follows your system.' }] },
];

test('an empty query keeps every section and row', () => {
  assert.equal(filterSettings(sections, '  '), sections);
});

test('search ignores case and accents and looks in label, hint and terms', () => {
  assert.deepEqual(filterSettings(sections, 'THEME').map(s => s.rows.map(r => r.id)), [['theme']]);
  assert.deepEqual(filterSettings(sections, 'stills').map(s => s.rows.map(r => r.id)), [['spoilers']]);
  assert.deepEqual(filterSettings(sections, 'subtitle label').map(s => s.rows.map(r => r.id)), [['subs']]);
});

test('a section name keeps its whole section, and no match returns nothing', () => {
  assert.deepEqual(filterSettings(sections, 'playback').map(s => s.rows.length), [2]);
  assert.deepEqual(filterSettings(sections, 'zzz'), []);
});

test('highlight points at the original letters', () => {
  assert.deepEqual(locate('Thème', 'theme'), [0, 5]);
  assert.deepEqual(highlight('Hide episode spoilers', 'spoil'), ['Hide episode ', 'spoil', 'ers']);
  assert.equal(highlight('Hide', 'x'), null);
  assert.equal(highlight('Hide', ''), null);
});

test('locate keeps surrogate pairs whole and takes trailing combining marks', () => {
  assert.deepEqual(locate('a??b', 'b'), [3, 4]);
  assert.deepEqual(locate('a??b', '??'), [1, 3]);
  assert.deepEqual(locate('cafe\u0301 au lait', 'cafe'), [0, 5]);
  assert.deepEqual(highlight('Cafe\u0301 au lait', 'cafe'), ['', 'Cafe\u0301', ' au lait']);
});
