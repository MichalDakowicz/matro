import test from 'node:test';
import assert from 'node:assert/strict';
import { captionLift, delayLabel, holdDelay, movieFacts, playerMessage, remainingTime, playbackError, preparingLabel, previewFontSize, sizeLabel, speeds, timePair, trackName } from '../player/playerView.ts';
import { chapterLabel, DOUBLE_TAP_SECONDS, sleepModes } from '../player/playerTools.ts';
import { chapterIndex, chapterName } from '../../../../packages/core/client/playback-status.js';

const name = (language: string) => ({ eng: 'English' })[language as 'eng'] || language;
test('tracks without a language read "Track N" and named ones keep their language', () => {
  assert.equal(trackName('', 2, name), 'Track 2');
  assert.equal(trackName(undefined, 1, name), 'Track 1');
  assert.equal(trackName('und', 3, name), 'Track 3');
  assert.equal(trackName('eng', 1, name), 'English');
});

test('a movie subtitle is year and runtime, never the container format', () => {
  assert.equal(movieFacts({ year: 2019, runtime: 112, kind: 'movie' }), '2019 · 1h 52m');
  assert.equal(movieFacts({ year: '2019', duration: 5400, kind: 'movie' }), '2019 · 1h 30m');
  assert.equal(movieFacts({ runtime: 45, kind: 'movie' }), '45m');
  assert.equal(movieFacts({ kind: 'movie' }), 'Movie');
  assert.equal(movieFacts({ kind: 'audio' }), 'Audio');
  assert.equal(movieFacts({ runtime: 120, kind: 'movie' }), '2h');
});

test('a held stepper waits, then repeats faster and never faster than the floor', () => {
  assert.equal(holdDelay(0), 420);
  assert.ok(holdDelay(1) < holdDelay(0) && holdDelay(5) < holdDelay(1));
  assert.equal(holdDelay(500), 45);
});

test('captions rise only as far as the obstacle that covers them', () => {
  assert.equal(captionLift(700, [null, null]), 0);
  assert.equal(captionLift(700, [800, null]), 0);
  assert.equal(captionLift(700, [650, null]), 50);
  assert.equal(captionLift(700, [650, 600]), 100);
  assert.equal(captionLift(700, []), 0);
});

test('readouts and the speed choices', () => {
  assert.equal(delayLabel(0), '0.0 s');
  assert.equal(delayLabel(.5), '+0.5 s');
  assert.equal(delayLabel(-1.25), '-1.3 s');
  assert.equal(sizeLabel(1.05), '105%');
  assert.equal(previewFontSize(1.5), 30);
  assert.equal(preparingLabel('1:12'), 'Preparing playback · 1:12');
  assert.deepEqual(speeds, [.5, .75, 1, 1.25, 1.5, 2]);
  assert.equal(DOUBLE_TAP_SECONDS, 5);
});

test('platform errors become one plain line with the raw text kept as details', () => {
  const raw = 'fetch failed: java.io.IOException: unexpected end of stream on http://10.0.0.2:8080/...';
  assert.deepEqual(playbackError(raw), { text: 'Matro couldn’t reach the server. Check the connection, then try again.', details: raw });
  assert.equal(playbackError('androidx.media3.exoplayer.ExoPlaybackException: Source error').text, 'Something went wrong while opening this file.');
  assert.deepEqual(playbackError('The media service stopped responding. Check the connection, then try again.').details, '');
  assert.deepEqual(playbackError('This file could not be read. It may be damaged or unsupported.'), { text: 'This file could not be read. It may be damaged or unsupported.', details: '' });
});

test('player time shows elapsed / total and whole-second remaining time', () => {
  assert.equal(timePair(1, 7200), '0:01 / 2:00:00');
  assert.equal(timePair(230, 305), '3:50 / 5:05');
  assert.equal(timePair(230, 305, true), '3:50');
  assert.equal(timePair(.6, 100.4), '0:00 / 1:40');
  assert.equal(remainingTime(100.4, .6), '-1:40');
  assert.equal(remainingTime(7200, 1), '-1:59:59');
  assert.equal(remainingTime(305, 230), '-1:15');
  assert.equal(remainingTime(305, 306), '-0:00');
});

test('the playback message prefers a friendly error over buffering', () => {
  assert.deepEqual(playerMessage(false, '', 0), { kind: 'idle' });
  assert.deepEqual(playerMessage(true, '', 72), { kind: 'loading', text: 'Preparing playback · 1:12' });
  assert.deepEqual(playerMessage(true, 'Failed to fetch', 72), {
    kind: 'error', text: 'Matro couldn’t reach the server. Check the connection, then try again.', details: 'Failed to fetch',
  });
});

test('browser and Electron wording reads as plainly as a phone error', () => {
  const unreachable = 'Matro couldn’t reach the server. Check the connection, then try again.';
  assert.deepEqual(playbackError('Failed to fetch'), { text: unreachable, details: 'Failed to fetch' });
  assert.equal(playbackError('Failed to load because no supported source was found.').text, 'Something went wrong while opening this file.');
  assert.deepEqual(playbackError("Error invoking remote method 'media:inspect': Error: This file is missing."), { text: 'This file is missing.', details: '' });
  assert.equal(playbackError("Error invoking remote method 'media:stream': TypeError: fetch failed").details, 'TypeError: fetch failed');
});

test('untitled chapters are numbered and the current one follows the position', () => {
  assert.equal(chapterName('', 0), 'Chapter 1');
  assert.equal(chapterName(undefined, 1), 'Chapter 2');
  assert.equal(chapterName('Chapter', 2), 'Chapter 3');
  assert.equal(chapterName('The Long Thaw', 2), 'The Long Thaw');
  const chapters = [{ start: 0 }, { start: 60 }];
  assert.equal(chapterIndex(chapters, 30), 0);
  assert.equal(chapterIndex(chapters, 60), 1);
  assert.equal(chapterIndex([{ start: 5 }], 1), -1);
});

test('chapters and sleep modes match desktop wording without renumbering', () => {
  assert.equal(chapterLabel({ start: 0, title: 'Chapter' }), 'Chapter · 0:00');
  assert.equal(chapterLabel({ start: 80, title: 'The chase' }), 'The chase · 1:20');
  assert.equal(chapterLabel({ start: 125, title: '' }), '2:05');
  assert.deepEqual(sleepModes.map(entry => entry.label), ['Off', 'End of episode', '15 minutes', '30 minutes', '60 minutes']);
});
