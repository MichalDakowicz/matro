import test from 'node:test';
import assert from 'node:assert/strict';
import { freeAnchor, settleAnchor, viewedAnchor } from './grid-anchor.ts';

const portrait = { columns: 3, start: 200, height: 250, reset: 'all:az' };

test('a rotation restores the first visible title and holds it until the new header and viewport are measured', () => {
  const seen = viewedAnchor(freeAnchor, 'm');
  const turned = settleAnchor(seen, portrait, { ...portrait, columns: 6, height: 180 });
  assert.deepEqual(turned, { anchor: { key: 'm', held: true }, restore: 'm' });
  // The remount's first viewability update (the top of the grid) does not replace the held title.
  const remounted = viewedAnchor(turned.anchor, 'a');
  assert.equal(remounted.key, 'm');
  // The new header height lands a render later: the same title is restored again against it.
  assert.equal(settleAnchor(remounted, { ...portrait, columns: 6, height: 180 }, { ...portrait, columns: 6, start: 160, height: 180 }).restore, 'm');
});

test('a sort or filter change drops the anchor and never scrolls, even when the gutter changes the row height', () => {
  const seen = viewedAnchor(freeAnchor, 'm');
  assert.deepEqual(settleAnchor(seen, portrait, { ...portrait, height: 262, reset: 'all:year' }), { anchor: freeAnchor, restore: null });
  assert.deepEqual(settleAnchor({ key: 'm', held: true }, portrait, { ...portrait, reset: 'new:az' }), { anchor: freeAnchor, restore: null });
});

test('a layout change leaves a scroll the user made alone', () => {
  assert.equal(settleAnchor(viewedAnchor(freeAnchor, 'm'), portrait, { ...portrait, start: 230 }).restore, null);
});

test('a jump anchor survives programmatic viewability updates until the user drags', () => {
  const jumped = { key: 'Moon', held: true, viewOffset: 120 };
  // A sliver of the previous letter's row shows in the view offset; it must not become the anchor.
  const after = viewedAnchor(jumped, 'Lucy');
  assert.equal(after, jumped);
  assert.deepEqual(settleAnchor(after, portrait, { ...portrait, columns: 6 }), { anchor: jumped, restore: 'Moon' });
  // The user drags (onScrollBeginDrag releases the hold), then viewability leads again.
  assert.deepEqual(viewedAnchor({ ...jumped, held: false }, 'Nope'), { key: 'Nope', held: false });
});
