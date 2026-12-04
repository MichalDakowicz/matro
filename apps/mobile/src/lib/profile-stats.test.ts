import test from 'node:test';
import assert from 'node:assert/strict';
import { profileStats } from './profile-stats.ts';
import { checkOptedIn } from './update-opt-in.ts';

test('profile counts completed, visible progress beyond ten seconds, and remembered title choices', () => {
  const entry = { position: 11, duration: 100, completed: false, updated: 1 };
  assert.deepEqual(profileStats({
    items: [],
    progress: {
      playing: entry, watched: { ...entry, completed: true },
      hidden: { ...entry, hidden: true }, short: { ...entry, position: 10 },
    },
    preferences: { tracks: { film: {}, show: {} } },
  }), { watched: 1, inProgress: 1, library: 0, remembered: 2 });
  assert.deepEqual(profileStats(null), { watched: 0, inProgress: 0, library: 0, remembered: 0 });
});

test('release checks require explicit opt-in and fail silently', async () => {
  let checks = 0;
  const check = async () => ++checks;
  for (const setting of [null, 'off', 'true']) assert.equal(await checkOptedIn(async () => setting, check), null);
  assert.equal(checks, 0);
  assert.equal(await checkOptedIn(async () => 'on', check), 1);
  assert.equal(await checkOptedIn(async () => 'on', async () => { throw Error('offline'); }), null);
});
