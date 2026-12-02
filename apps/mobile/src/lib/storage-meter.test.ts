import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, meterFill, totalSavedBytes } from './storage-meter.ts';

type Rec = { uri?: string; bytes: number; replacement?: Rec };
const bytesOf = (record: Rec) => record.bytes;

test('saved bytes add up, and a replacement beside a save counts once', () => {
  const GB = 1024 ** 3;
  assert.equal(totalSavedBytes([], bytesOf), 0);
  assert.equal(totalSavedBytes([{ uri: 'a', bytes: GB }, { uri: 'b', bytes: 2 * GB }], bytesOf), 3 * GB);
  assert.equal(totalSavedBytes([{ uri: 'a', bytes: GB, replacement: { uri: 'c', bytes: GB } }], bytesOf), 2 * GB);
  assert.equal(totalSavedBytes([{ uri: 'a', bytes: GB, replacement: { uri: 'a', bytes: GB } }], bytesOf), GB); // same file: no double count
});

test('the meter fills with the share of Matro space taken by saves, within 0 to 1', () => {
  assert.equal(meterFill(1, 3), .25);
  assert.equal(meterFill(0, 0), 0);
  assert.equal(meterFill(5, 0), 1);
  assert.equal(meterFill(-1, 4), 0);
});

test('sizes read as MB under a gigabyte and GB above', () => {
  assert.equal(formatBytes(512 * 1024 ** 2), '512.0 MB');
  assert.equal(formatBytes(1.5 * 1024 ** 3), '1.5 GB');
});
