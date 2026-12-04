import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackoff, createCoalescer, queryFor, seedFields, filterReleases, filterValues, forgetSent, isSent, isTemporary, markSent, splitActivity, type Job, type Release, type Transfer } from './download-state.ts';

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

test('a saved seeding choice sends nothing, and only an unset one asks', async () => {
  let asked = 0;
  const ask = async () => { asked++; return { seed: true, rememberSeed: false }; };
  for (const seeding of [true, false]) assert.deepEqual(await seedFields(async () => ({ seeding }), ask), {});
  assert.equal(asked, 0);
  assert.deepEqual(await seedFields(async () => ({ seeding: null }), ask), { seed: true, rememberSeed: false });
  assert.equal(await seedFields(async () => ({}), async () => null), null);
});

test('refreshes during a slow poll share one follow-up and outdate the slow answer', async () => {
  const gates: (() => void)[] = [], applied: number[] = [];
  let runs = 0;
  const polls = createCoalescer(async superseded => {
    const run = ++runs;
    await new Promise<void>(resolve => gates.push(resolve));
    if (!superseded()) applied.push(run);
  });
  const first = polls.run(), second = polls.run(), third = polls.run();
  assert.equal(runs, 1);
  gates[0](); await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs, 2);
  gates[1](); await Promise.all([first, second, third]);
  assert.deepEqual([runs, applied, polls.busy()], [2, [2], false]);
});

test('server trouble backs off', () => {
  for (const status of [408, 429, 500, 503]) assert.equal(isTemporary(Object.assign(new Error('x'), { status })), true);
  for (const status of [400, 401, 403, 409]) assert.equal(isTemporary(Object.assign(new Error('x'), { status })), false);
});

test('pages repeat the submitted query, and only a new one clears results', () => {
  assert.deepEqual(queryFor(2, 'typed since', 'dune'), { value: 'dune', changed: false });
  assert.deepEqual(queryFor(1, ' heat ', 'dune'), { value: 'heat', changed: true });
  assert.deepEqual(queryFor(1, 'dune', 'dune'), { value: 'dune', changed: false });
});
