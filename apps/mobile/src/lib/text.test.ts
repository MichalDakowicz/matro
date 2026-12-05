import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEpisodeName, plural, reelLine, rememberQuery, resultMeta, titleMeta, titleFacts } from './text.ts';

test('counts are pluralised', () => {
  assert.equal(plural(1, 'season'), '1 season');
  assert.equal(plural(2, 'season'), '2 seasons');
  assert.equal(plural(0, 'show'), '0 shows');
  assert.equal(plural(1, 'copy', 'copies'), '1 copy');
});
test('episode names lose the show name and the code', () => {
  assert.equal(cleanEpisodeName('Lighthouse Keepers S01E01 Arrival', 'Lighthouse Keepers', 1), 'Arrival');
  assert.equal(cleanEpisodeName('Lighthouse.Keepers.S01E02.Low.Tide', 'Lighthouse Keepers', 2), 'Low.Tide');
  assert.equal(cleanEpisodeName('S01E03', 'Lighthouse Keepers', 3), 'Episode 3');
  assert.equal(cleanEpisodeName('The Long Thaw', 'Northbound', 3), 'The Long Thaw');
  assert.equal(cleanEpisodeName('', 'Northbound', 3), 'Episode 3');
});
test('card meta is year or format for movies, seasons and year for shows', () => {
  assert.equal(titleMeta('movie', 2021, 0, 'MKV'), '2021');
  assert.equal(titleMeta('movie', undefined, 0, 'MKV'), 'MKV');
  assert.equal(titleMeta('show', 2021, 1), '1 season · 2021');
  assert.equal(titleMeta('show', undefined, 2), '2 seasons');
});
test('search rows show a runtime for movies and seasons for shows', () => {
  assert.equal(resultMeta('movie', 2024, 1, 112), 'Movie · 2024 · 1h 52m');
  assert.equal(resultMeta('movie', undefined, 1), 'Movie');
  assert.equal(resultMeta('show', 2024, 2, 45), 'Series · 2024 · 2 seasons');
});
test('the reel falls back to what the files say', () => {
  const episode = (season: number) => ({ format: 'MKV', root: 'D:\\Media\\Shows', season });
  assert.equal(reelLine('show', { year: 2024, genres: ['Drama', 'Crime', 'War'] }, [episode(1)]), '2024 · Drama, Crime');
  assert.equal(reelLine('show', {}, [episode(1), episode(1), episode(2)]), 'Series · 2 seasons · 3 episodes · Shows');
  assert.equal(reelLine('movie', {}, [{ format: 'MKV', season: null }]), 'Movie · MKV · Library');
});
test('recent searches keep the newest first and drop repeats', () => {
  assert.deepEqual(rememberQuery([], ' harbour '), ['harbour']);
  assert.deepEqual(rememberQuery(['harbour', 'varna'], 'Harbour'), ['Harbour', 'varna']);
  assert.deepEqual(rememberQuery(['a1', 'b1'], 'x'), ['a1', 'b1']);
  assert.equal(rememberQuery(['1', '2', '3'], 'new one', 3).length, 3);
});

test('the server only has movies and shows, so no screen offers an audio kind', async () => {
  const { readFileSync } = await import('node:fs');
  for (const file of ['LibraryScreens', 'BrowseScreen', 'SearchScreen', 'OfflineScreen', 'ServerPage', 'ViewerScreen', 'TitleScreen']) {
    assert.doesNotMatch(readFileSync(new URL(`../screens/${file}.tsx`, import.meta.url), 'utf8'), /kind[^\n]{0,12}'audio'|'audio',\s*'Music|\['audio'/, file);
  }
  assert.equal(titleMeta('audio', 2021, 0), '2021');
});

test('the title page meta line names the kind between the facts and the format', () => {
  assert.equal(titleFacts({ kind: 'movie', format: 'MKV' }, { year: 2024 }, 1, 1), '2024 · Movie · MKV');
  assert.equal(titleFacts({ kind: 'show', format: 'MKV' }, {}, 2, 4), '2 seasons · 4 episodes · Series · MKV');
  assert.equal(titleFacts({ kind: 'audio', format: 'FLAC' }, {}, 1, 1), 'Audio · FLAC');
});
