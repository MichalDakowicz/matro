import test from 'node:test';
import assert from 'node:assert/strict';
import { saveStatus } from './save-status.ts';

const job = { have: 5e6, size: 20e6, prepared: null, initial: 0, started: 0 };

test('a running save shows the transfer with rate and time left once a speed is known', () => {
  assert.equal(saveStatus({ job, offline: false }), '5 MB of 20 MB');
  assert.equal(saveStatus({ job: { ...job, started: 1000 }, offline: false, now: 6000 }), '5 MB of 20 MB · 977 KiB/s · 1m left');
});

test('preparing shows the percent only once the server reports one, and never says pending', () => {
  assert.equal(saveStatus({ job: { ...job, size: 0 }, offline: false }), 'Preparing on the server…');
  assert.equal(saveStatus({ job: { ...job, size: 0, prepared: .4 }, offline: false }), 'Preparing on the server · 40%');
  assert.equal(saveStatus({ record: { state: 'preparing' }, offline: false }), 'Preparing on the server…');
});

test('waiting states', () => {
  assert.equal(saveStatus({ record: { state: 'queued' }, offline: true }), 'Waiting for a connection');
  assert.equal(saveStatus({ record: { state: 'queued' }, offline: false }), 'Waiting for a free slot');
  assert.equal(saveStatus({ record: { state: 'queued', paused: true, capped: true }, offline: false }), 'Waiting for space under the storage cap');
  assert.equal(saveStatus({ record: { state: 'queued', error: 'x' }, offline: false }), 'Waiting to retry');
  assert.equal(saveStatus({ record: { state: 'queued', error: 'x', paused: true }, offline: false }), 'Download stopped');
  assert.equal(saveStatus({ record: { state: 'queued', paused: true }, offline: false }), 'Paused');
  assert.equal(saveStatus({ record: { state: 'downloading' }, offline: false }), 'Waiting to resume');
  assert.equal(saveStatus({ job, record: { state: 'downloading' }, offline: false, wifiWait: 'Waiting for unmetered Wi-Fi' }), 'Waiting for unmetered Wi-Fi');
});
