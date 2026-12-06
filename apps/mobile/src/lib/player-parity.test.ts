import test from 'node:test';
import assert from 'node:assert/strict';
import { checkpointDue } from '../player/progressCadence.ts';
import { nextStreamPath } from '../player/streamSource.ts';
import { stepVolume, VOLUME_STEP } from '../player/volume.ts';
import type { Info, Item, Library } from '../../../../packages/core/client/server.ts';

test('volume uses one percentage point and stays within the device range', () => {
  assert.equal(VOLUME_STEP, .01);
  assert.equal(stepVolume(.72, 1, 1), .73);
  assert.equal(stepVolume(.005, -1, 1.5), 0);
  assert.equal(stepVolume(.995, 1, 1), 1);
  assert.equal(stepVolume(1.495, 1, 1.5), 1.5);
});

test('playback checkpoints are due once a second', () => {
  assert.equal(checkpointDue(null, 0), true);
  assert.equal(checkpointDue(0, 999), false);
  assert.equal(checkpointDue(0, 1000), true);
  assert.equal(checkpointDue(1000, 1100), false);
  assert.equal(checkpointDue(1000, 3000), true);
});

test('preload uses the successor’s resume point, tracks, quality and timing', () => {
  const item: Item = { id: 'next', groupId: 'show', kind: 'show', title: '', group: '', season: 1, episode: 2, format: 'MKV' };
  const info: Info = { duration: 200, directPlay: false, mkvDirect: true, video: { codec: 'hevc', height: 1080, width: 1920 },
    audio: [{ index: 1, language: 'en', title: '' }], embedded: [{ index: 2, language: 'pl', title: '', bitmap: true }], uploaded: [] };
  const data = { progress: { next: { position: 50 } },
    preferences: { tracks: { show: { subtitle: { language: 'pl', title: '' }, delay: .5, audioDelay: -.2 } } } } as unknown as Library;
  const path = nextStreamPath('https://matro.test', item, info, data, 'current', 'android', { mkv: true, quality: '720p' });
  assert.ok(path?.startsWith('/api/items/next/transcode?'));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(path?.split('?')[1])), {
    session: 'current', preload: '1', t: '50', audio: '1', burn: '2', delay: '0.5', adelay: '-0.2', quality: '720p',
  });
  assert.equal(nextStreamPath('https://matro.test', item, info, { ...data, preferences: {} }, 'current', 'android', { mkv: true, quality: 'original' }), null);
});
