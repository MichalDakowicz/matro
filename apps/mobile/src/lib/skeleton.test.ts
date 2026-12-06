import assert from 'node:assert/strict';
import test from 'node:test';
import { SKELETON_PULSE, skeletonCount, skeletonMetaWidth, skeletonTitleWidth } from './skeleton.ts';

test('skeleton count fills the viewport with full rows between 3 and 6 rows', () => {
  assert.equal(skeletonCount(3, 240, 600), 9);
  assert.equal(skeletonCount(3, 240, 900), 12);
  assert.equal(skeletonCount(2, 260, 1000), 8);
  assert.equal(skeletonCount(4, 200, 3000), 24);
  assert.equal(skeletonCount(3, 0, 800), 9);
  assert.equal(skeletonCount(0, 200, 800), 4);
  for (const columns of [2, 3, 4, 5]) assert.equal(skeletonCount(columns, 220, 900) % columns, 0);
});

test('skeleton bar widths stay in bounds with title wider than meta', () => {
  for (let i = 0; i < 12; i++) {
    const title = skeletonTitleWidth(i), meta = skeletonMetaWidth(i);
    assert.ok(title > meta && meta > .2 && title < 1);
  }
});

test('skeleton pulse stays gentle and ordered', () => {
  assert.ok(SKELETON_PULSE.low > 0 && SKELETON_PULSE.low < SKELETON_PULSE.rest);
  assert.ok(SKELETON_PULSE.rest < SKELETON_PULSE.high && SKELETON_PULSE.high <= 1);
  assert.ok(SKELETON_PULSE.halfMs >= 400);
});
