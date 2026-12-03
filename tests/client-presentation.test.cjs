const test = require('node:test');
const assert = require('node:assert/strict');
const { searchText } = require('../packages/core/client/library-browse.js');

test('library search indexes group, metadata, people, episode titles and file paths', () => {
  const items = [
    { group: 'Folder Group', title: 'The Pilot', path: 'D:\\Library\\pilot.1080p.mkv' },
    { group: 'Folder Group', title: 'Second Episode', path: '/media/Series/episode-two.mkv' },
  ];
  const text = searchText(items, { title: 'Official Title', people: ['Actor Name', 'Another Actor'] });
  for (const match of ['folder group', 'official title', 'actor name', 'another actor', 'the pilot',
    'second episode', 'pilot.1080p.mkv', '/media/series/episode-two.mkv']) assert.ok(text.includes(match), match);
});

test('library search skips missing metadata and paths', () => {
  assert.equal(searchText([{ group: 'Show', title: 'Pilot' }], null), 'show pilot');
  assert.equal(searchText([]), '');
});
