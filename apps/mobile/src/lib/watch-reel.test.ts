import test from 'node:test';
import assert from 'node:assert/strict';
import { POSTERS, SPEED, STOPS, facing, landing, stopAt, upSpeed } from './watch-reel.ts';

test('a landing ends on the pick, placed on the poster out of sight', () => {
  for (const from of [0, 2.4, 5.9, 17.3, -3.2]) {
    for (const speed of [0, SPEED / 2, SPEED]) {
      const { target, to } = landing(from, speed, 1300);
      assert.equal(facing(to), target);
      assert.equal((target - facing(from) + POSTERS) % POSTERS, POSTERS / 2, 'the pick goes on the poster opposite the one in view');
      assert.ok(to - from >= 1.5, 'it always rolls on, never back');
    }
  }
});

test('a landing travels about as far as a spin easing out over its time', () => {
  for (const duration of STOPS) {
    const { to } = landing(0, SPEED, duration), ideal = SPEED * duration / 3.75;
    assert.ok(Math.abs(to - ideal) <= POSTERS / 2, `${to} is near ${ideal}`);
  }
});

test('a turning reel leaves at its own speed; one at rest eases off', () => {
  const [x1, y1] = landing(0, SPEED, 1300).easing;
  assert.ok(x1 > .05 && x1 < .9); assert.equal(y1, .75);
  assert.deepEqual(landing(0, 0, 1300).easing, [.45, 0, .15, 1]);
});

test('reels stop one after another, and spin up gradually', () => {
  assert.deepEqual([0, 1, 2, 3].map(stopAt), [1300, 1900, 2500, 3100]);
  assert.equal(upSpeed(0), 0); assert.equal(upSpeed(700), SPEED); assert.equal(upSpeed(5000), SPEED);
  assert.ok(upSpeed(350) < SPEED / 2);
});
