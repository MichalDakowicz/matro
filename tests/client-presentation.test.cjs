const test = require('node:test');
const assert = require('node:assert/strict');
const { searchText } = require('../packages/core/client/library-browse.js');
const { formatBytes, runtimeText, timeLeftText } = require('../packages/core/client/media-text.js');
const { coverSeed } = require('../packages/core/client/cover-seed.js');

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

test('runtime text uses compact hours and minutes and omits zero minutes after an hour', () => {
  assert.equal(runtimeText(125), '2h 5m');
  assert.equal(runtimeText(45), '45m');
  assert.equal(runtimeText(120), '2h');
  assert.equal(runtimeText(59.6), '1h');
  for (const missing of [undefined, null, 0, 0.4, -1, NaN, Infinity]) assert.equal(runtimeText(missing), '');
});

test('file sizes use decimal units and omit missing sizes', () => {
  assert.equal(formatBytes(512_000_001), '513 MB');
  assert.equal(formatBytes(1_000_000_000), '1.0 GB');
  assert.equal(formatBytes(1_500_000_000), '1.5 GB');
  assert.equal(formatBytes(0), '0 B');
  for (const missing of [undefined, null, -1, NaN, Infinity]) assert.equal(formatBytes(missing), '');
});

test('cover seeds preserve the library hash, including Unicode and overflow', () => {
  assert.deepEqual(coverSeed(''), { hue: 7, variant: 3 });
  assert.deepEqual(coverSeed('movie:603'), { hue: 120, variant: 0 });
  assert.deepEqual(coverSeed('🌙'), { hue: 186, variant: 2 });
  assert.deepEqual(coverSeed('archive/av1/directors-cut'), { hue: 205, variant: 1 });
});

test('remaining time appears only for partial playback', () => {
  const format = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  assert.equal(timeLeftText(125, 60, format), '1:05 left');
  assert.equal(timeLeftText(60, 59, format), '0:01 left');
  assert.equal(timeLeftText(60, 0, format), '');
  assert.equal(timeLeftText(60, 60, format), '');
  assert.equal(timeLeftText(undefined, 20, format), '');
});

test('all players share their preparation, error and chapter wording', () => {
  const { playbackError, preparingLabel, chapterName, chapterIndex } = require('../packages/core/client/playback-status.js');
  assert.equal(preparingLabel('0:02'), 'Preparing playback · 0:02');
  assert.deepEqual(playbackError("Error invoking remote method 'play': Error: No supported source"), {
    text: 'Something went wrong while opening this file.', details: 'No supported source',
  });
  assert.equal(chapterName(' Chapter ', 2), 'Chapter 3');
  assert.equal(chapterName('', 0), 'Chapter 1');
  assert.equal(chapterName(' The chase ', 1), 'The chase');
  assert.equal(chapterIndex([{ start: 60 }], 59.9), 0);
});

test('the shared client flags only sidecar tracks and only preloads transcoded paths', () => {
  const { subtitleTracks } = require('../packages/core/client/library.ts');
  const { playbackPath } = require('../packages/core/client/server.ts');
  const info = { directPlay: true, audio: [{ index: 0 }], embedded: [{ index: 1 }], uploaded: [], files: [{ id: 'sub', language: 'en' }] };
  assert.deepEqual(subtitleTracks(info).map(track => !!track.sidecar), [false, true]);
  const options = { position: 15, session: 'player', preload: true };
  assert.equal(playbackPath('id', info, options).path, '/api/items/id/direct?session=player');
  assert.equal(playbackPath('id', { ...info, directPlay: false }, options).path, '/api/items/id/transcode?session=player&preload=1&t=15');
});

test('recent searches and letter starts are shared by every client', () => {
  const { rememberQuery, letterStarts } = require('../packages/core/client/library-browse.js');
  assert.deepEqual(rememberQuery(['North', 'Ice'], '  ice ', 2), ['ice', 'North']);
  assert.deepEqual(rememberQuery(['North'], 'a'), ['North']);
  assert.deepEqual(letterStarts(['9 Lives', 'Amber', 'The Anchor', 'Łódź']), [{ letter: '#', index: 0 }, { letter: 'A', index: 1 }, { letter: 'L', index: 3 }]);
});

test('raw transport errors become one plain line and server messages pass through', async () => {
  const { failure, plainNotice } = require('../packages/core/client/playback-status.js');
  const plain = 'Matro couldn’t reach the server. Check the connection, then try again.';
  for (const raw of ['fetch failed', 'fetch failed: java.io.IOException: unexpected end of stream', 'java.net.ConnectException: Failed to connect',
    'TypeError: Failed to fetch', 'Failed to fetch (nas.local)', 'Network request failed', 'TypeError: NetworkError when attempting to fetch resource.', 'TypeError: Load failed', "Error invoking remote method 'x': TypeError: fetch failed"]) assert.equal(plainNotice(raw), plain, raw);
  for (const kept of ['TMDB failed to fetch this title.', 'Failed to fetch subtitles from OpenSubtitles.', 'Load failed to start: file busy.', 'The queue is full.', 'Server answered 502.']) assert.equal(plainNotice(kept), kept);
  assert.equal(failure(new TypeError('Failed to fetch')), plain);
  assert.equal(failure(new Error(''), 'Could not save.'), 'Could not save.');
});
