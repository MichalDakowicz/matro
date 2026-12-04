import test from 'node:test';
import assert from 'node:assert/strict';
import { attachSubtitle, captionIndex, detachSubtitle, localSubtitleId, reconcileSubtitle } from './offline-subtitles.ts';

const info = { duration: 1, directPlay: true, audio: [], embedded: [], uploaded: [{ id: 7, language: 'en', name: 'Server' }] };
const local = { id: -3, language: 'pl', name: 'Mine', kind: 'full' };

test('a local subtitle is attached once and keeps the server ones', () => {
  const next = attachSubtitle(attachSubtitle(info, local), local);
  assert.deepEqual(next.uploaded.map(track => track.id), [7, -3]);
});
test('local ids are negative, unused, and their caption index stays below real uploads', () => {
  const draws = [0, 0.000001];
  const id = localSubtitleId({ uploaded: [{ id: -1, language: 'en', name: '' }] }, () => draws.shift() ?? 0.5);
  assert.equal(id, -2);
  assert.ok(captionIndex(id) < captionIndex(1));
});
test('the server track replaces the local one', () => {
  const next = reconcileSubtitle(attachSubtitle(info, local), -3, { id: 9, language: 'pl', name: 'Mine', kind: 'full' });
  assert.deepEqual(next.uploaded.map(track => track.id), [7, 9]);
  assert.deepEqual(reconcileSubtitle(attachSubtitle(info, local), -3, info.uploaded[0]).uploaded.map(track => track.id), [7]);
});
test('discarding removes the local track only', () => {
  assert.deepEqual(detachSubtitle(attachSubtitle(info, local), -3).uploaded.map(track => track.id), [7]);
});
