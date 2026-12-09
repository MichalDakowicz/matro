import test from 'node:test';
import assert from 'node:assert/strict';
import { pageLabel } from './page-labels.ts';

test('a Back pill names the page it returns to', () => {
  assert.equal(pageLabel({ tab: 'settings', folder: null }), 'Settings');
  assert.equal(pageLabel({ tab: 'offline', folder: null }), 'Downloads');
  assert.equal(pageLabel({ tab: 'home', folder: String.raw`D:\Films\Kids` }), 'Kids');
  assert.equal(pageLabel({ tab: 'unknown', folder: null }), 'Library');
});
