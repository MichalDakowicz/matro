import test from 'node:test';
import assert from 'node:assert/strict';
import { edgesOf } from './edge-fade.ts';

test('a row that fits shows no fade; a long one fades the side that still has content', () => {
  assert.deepEqual(edgesOf(0, 300, 300), { start: false, end: false });
  assert.deepEqual(edgesOf(0, 600, 300), { start: false, end: true });
  assert.deepEqual(edgesOf(120, 600, 300), { start: true, end: true });
  assert.deepEqual(edgesOf(300, 600, 300), { start: true, end: false });
});

test('overscroll bounce does not light a fade', () => {
  assert.deepEqual(edgesOf(-20, 600, 300), { start: false, end: true });
  assert.deepEqual(edgesOf(340, 600, 300), { start: true, end: false });
  assert.deepEqual(edgesOf(30, 200, 300), { start: false, end: false });
});

test('nothing fades before the row has been measured', () => {
  assert.deepEqual(edgesOf(0, 0, 0), { start: false, end: false });
});
