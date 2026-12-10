import test from 'node:test';
import assert from 'node:assert/strict';
import { InfoReader } from './save-reader.ts';

const later = () => new Promise<void>(resolve => setTimeout(resolve, 0));

test('files are read four at a time and a failure keeps the successes', async () => {
  let running = 0, peak = 0;
  const reader = new InfoReader<string>(async id => { running++; peak = Math.max(peak, running); await later(); running--; if (id === 'bad') throw new Error('no'); return `info ${id}`; }, () => {});
  const ids = ['a', 'b', 'bad', 'c', 'd', 'e', 'f', 'g'];
  await reader.read(ids);
  assert.equal(peak, 4);
  assert.equal(reader.infos.size, 7);
  assert.deepEqual([...reader.failed.keys()], ['bad']);
  assert.equal(reader.settled(ids), 8);
});

test('only the failures are read again on a retry', async () => {
  const calls: string[] = []; let broken = true;
  const reader = new InfoReader<string>(async id => { calls.push(id); if (id === 'bad' && broken) throw new Error('no'); return id; }, () => {});
  await reader.read(['ok', 'bad']);
  await reader.read(['ok', 'bad']); // not a retry: the failure stands
  assert.deepEqual(calls, ['ok', 'bad']);
  broken = false;
  await reader.read(['ok', 'bad'], { retry: true });
  assert.deepEqual(calls, ['ok', 'bad', 'bad']);
  assert.equal(reader.failed.size, 0);
  assert.equal(reader.infos.get('bad'), 'bad');
});

test('cancel stops what is under way, drops the queue and leaves the files unread rather than failed', async () => {
  const reader = new InfoReader<string>((_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Cancelled.')))), () => {}, () => true, 2);
  const ids = ['a', 'b', 'c', 'd'], done = reader.read(ids);
  await later();
  reader.stop();
  await done;
  assert.equal(reader.settled(ids), 0);
  assert.equal(reader.failed.size, 0);
});

test('a queued read for a file that was unticked never starts', async () => {
  const calls: string[] = [], wanted = new Set(['a', 'b']);
  const reader = new InfoReader<string>(async id => { calls.push(id); await later(); return id; }, () => {}, id => wanted.has(id), 1);
  const done = reader.read(['a', 'b']);
  wanted.delete('b');
  await done;
  assert.deepEqual(calls, ['a']);
});
