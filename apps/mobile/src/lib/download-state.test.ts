import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackoff, filterReleases, filterValues, forgetSent, isSent, isTemporary, markSent, splitActivity, type Job, type Release, type Transfer } from './download-state.ts';

test('a failed poll waits 10, 20, 40 then 60 seconds until it succeeds', () => {
  let clock = 0;
  const backoff = createBackoff(() => clock);
  for (const delay of [10000, 20000, 40000, 60000, 60000]) {
    backoff.fail(); clock += delay - 1; assert.equal(backoff.due(), false);
    clock += 1; assert.equal(backoff.due(), true);
  }
  backoff.fail(); backoff.reset(); assert.equal(backoff.due(), true);
});

test('dropped connections are temporary, refusals are not', () => {
  assert.equal(isTemporary(new TypeError('Network request failed')), true);
  assert.equal(isTemporary(Object.assign(new Error('qBittorrent returned HTTP 503.'), { status: 400 })), true);
  assert.equal(isTemporary(Object.assign(new Error('qBittorrent login failed.'), { status: 400 })), false);
});

test('a sent release stays Added under every key until its download is removed', () => {
  let sent = markSent(new Map(), { selectionId: 'pick' }, { hash: 'abc' });
  assert.equal(isSent(sent, { hash: null, selectionId: 'pick' }), true);
  assert.equal(isSent(sent, { hash: 'abc' }), true);
  sent = forgetSent(sent, 'abc');
  assert.equal(sent.size, 0);
});

test('a season batch marks the batch and its episodes', () => {
  const sent = markSent(new Map(), { seasonDownloadId: 'batch' }, { queued: ['a'], duplicates: ['b'] });
  assert.deepEqual([...sent.keys()], ['batch', 'a', 'b']);
});

test('finished transfers fold away from running ones, and preparing jobs hide their transfer', () => {
  const jobs = [{ hash: 'p', phase: 'starting' }, { hash: 'd', phase: 'complete' }] as Job[];
  const transfers = [{ hash: 'p', progress: 0 }, { hash: 'r', progress: .5 }, { hash: 'd', progress: 1 }] as Transfer[];
  const { pending, active, done } = splitActivity(jobs, transfers);
  assert.deepEqual([pending, active, done].map(list => list.map(item => item.hash)), [['p'], ['r'], ['d']]);
});

test('anime filters offer only known values and combine', () => {
  const releases = [{ quality: '1080p', audioHint: 'Dual audio' }, { quality: '720p' }, { quality: 'Unknown' }] as Release[];
  assert.deepEqual(filterValues(releases, 'quality'), ['1080p', '720p']);
  assert.equal(filterReleases(releases, { quality: '1080p', audioHint: 'Dual audio' }).length, 1);
  assert.equal(filterReleases(releases, {}).length, 3);
});
