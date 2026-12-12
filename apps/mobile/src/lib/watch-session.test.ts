import test from 'node:test';
import assert from 'node:assert/strict';
import { watchSession, whatToWatchAvailable } from './watch-session.ts';

test('one load at a time: a second tap is refused until the answer has landed', () => {
  const session = watchSession();
  assert.equal(session.start(), 0, 'nothing starts before the page opens');
  session.begin();
  const id = session.start();
  assert.ok(id);
  assert.equal(session.start(), 0);
  assert.equal(session.settle(id), true);
  assert.equal(session.start(), 0, 'still landing');
  session.landed();
  assert.ok(session.start() > id);
});

test('Cancel acts only on the request it was shown for, and only before its answer', () => {
  const session = watchSession(); session.begin();
  const id = session.start();
  assert.equal(session.settle(id), true);
  assert.equal(session.cancel(id), false, 'the answer won: Cancel does nothing');
  session.landed();
  const next = session.start();
  assert.equal(session.cancel(id), false, 'a stale Cancel does not stop the newer request');
  assert.equal(session.cancel(next), true);
  assert.equal(session.settle(next), false, 'the cancelled answer is ignored');
});

test('dismissing drops the pending answer and refuses a second dismissal', () => {
  const session = watchSession(); session.begin();
  const id = session.start();
  assert.equal(session.end(), true);
  assert.equal(session.end(), false);
  assert.equal(session.settle(id), false);
  assert.equal(session.cancel(id), false);
  assert.equal(session.start(), 0);
  session.begin();
  assert.equal(session.settle(id), false, 'a reopened page ignores the old request');
  assert.ok(session.start());
});

test('What to watch is available only online with the feature on', () => {
  assert.equal(whatToWatchAvailable({ whatToWatchEnabled: true }, false), true);
  assert.equal(whatToWatchAvailable({ whatToWatchEnabled: true }, true), false);
  assert.equal(whatToWatchAvailable({ whatToWatchEnabled: false }, false), false);
  assert.equal(whatToWatchAvailable(null, false), false);
});
