import test from 'node:test';
import assert from 'node:assert/strict';
import { attachSubtitle, detachSubtitle, dropSubtitles, keepServerSubtitle, reconcileSubtitle, unlisted } from './offline-subtitles.ts';
import { subtitleRouteKey, uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';

const info = { duration: 1, directPlay: true, audio: [], embedded: [], uploaded: [{ id: 7, language: 'en', name: 'Server' }] };
const label = { language: 'pl', name: 'Mine', kind: 'full' };
const read = async () => 'WEBVTT';

test('a local subtitle gets an unused negative id whose caption index stays below real uploads', () => {
  const draws = [0, 0.000001];
  const taken = { ...info, uploaded: [{ id: -1, language: 'en', name: '' }] };
  const { info: next, write } = attachSubtitle(taken, 'k', label, 'WEBVTT', () => draws.shift() ?? 0.5);
  assert.deepEqual(next.uploaded.map(track => track.id), [-1, -2]);
  assert.deepEqual(write, { [uploadSubtitleIndex(-2)]: 'WEBVTT' });
  assert.ok(uploadSubtitleIndex(-2) < uploadSubtitleIndex(1));
});
test('the server track replaces the local one, listed once', async () => {
  const attached = attachSubtitle(info, 'k', label, 'WEBVTT', () => 0).info;
  assert.deepEqual((await reconcileSubtitle(attached, 'k', { id: 9, language: 'pl', name: 'Mine' }, read))!.info.uploaded.map(t => t.id), [7, 9]);
  assert.deepEqual((await reconcileSubtitle(attached, 'k', info.uploaded[0], read))!.info.uploaded.map(t => t.id), [7]);
  assert.equal(await reconcileSubtitle(info, 'k', info.uploaded[0], read), null);
});
test('discarding removes that upload only', () => {
  const attached = attachSubtitle(attachSubtitle(info, 'a', label, '', () => 0).info, 'b', label, '', () => 0.5).info;
  const change = detachSubtitle(attached, 'a')!;
  assert.deepEqual(change.info.uploaded.map(track => track.id), [7, -500001]);
  assert.deepEqual(change.remove, [uploadSubtitleIndex(-1)]);
  assert.equal(detachSubtitle(info, 'a'), null);
});
test('a found subtitle joins the saved copy once and its 13-digit id survives the caption index', () => {
  const found = { id: 1766500000001, language: 'pl', name: 'Found' };
  const twice = keepServerSubtitle(keepServerSubtitle(info, found, 'a').info, found, 'b');
  assert.deepEqual(twice.info.uploaded.map(track => track.id), [7, found.id]);
  assert.equal(subtitleRouteKey(Number(Object.keys(twice.write)[0])), `u${found.id}`);
});
test('matching the server keeps a file still waiting to be uploaded', () => {
  const waiting = attachSubtitle(info, 'k', label, 'WEBVTT', () => 0).info;
  assert.deepEqual(dropSubtitles(waiting, unlisted({ ...info, uploaded: [] }))!.info.uploaded.map(track => track.id), [-1]);
});
