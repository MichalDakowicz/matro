import test from 'node:test';
import assert from 'node:assert/strict';
import { asMotionChoice, motionReduced } from './motion-rule.ts';

test('Motion On and Off override the phone; System follows it', () => {
  for (const system of [true, false]) {
    assert.equal(motionReduced('system', system), system);
    assert.equal(motionReduced('on', system), false);
    assert.equal(motionReduced('off', system), true);
  }
});

test('anything unreadable means System', () => {
  assert.equal(asMotionChoice('off'), 'off');
  assert.equal(asMotionChoice('on'), 'on');
  for (const value of [null, '', 'reduce', 1]) assert.equal(asMotionChoice(value), 'system');
});
