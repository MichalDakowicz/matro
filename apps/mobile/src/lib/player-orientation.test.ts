import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORIENTATION_SETTLE_MS,
  closeOrientationPlan,
  createPlayerOrientationController,
  playerOrientationLock,
  toggleOrientationPlan,
  type EntryOrientation,
  type OrientationLockTarget,
} from '../player/orientation.ts';

const flush = () => Promise.resolve().then(() => Promise.resolve());

test('player orientation policy unlocks phones to default, locks forced fullscreen to landscape, and leaves TV alone', () => {
  assert.equal(playerOrientationLock({ playerOpen: true, fullscreen: false, isTv: false }), 'default');
  assert.equal(playerOrientationLock({ playerOpen: true, fullscreen: true, isTv: false }), 'landscape');
  assert.equal(playerOrientationLock({ playerOpen: false, fullscreen: false, isTv: false }), 'default');
  assert.equal(playerOrientationLock({ playerOpen: false, fullscreen: true, isTv: false }), 'default');
  assert.equal(playerOrientationLock({ playerOpen: true, fullscreen: false, isTv: true }), null);
  assert.equal(playerOrientationLock({ playerOpen: true, fullscreen: true, isTv: true }), null);
  assert.equal(playerOrientationLock({ playerOpen: false, fullscreen: false, isTv: true }), null);
});

test('toggling fullscreen forces landscape from portrait and releases back to default after leaving button-forced landscape', () => {
  assert.deepEqual(toggleOrientationPlan({ landscape: false, forced: null, isTv: false }), {
    forced: 'landscape',
    lock: 'landscape',
    releaseTo: null,
  });
  assert.deepEqual(toggleOrientationPlan({ landscape: true, forced: 'landscape', isTv: false }), {
    forced: null,
    lock: 'portrait',
    releaseTo: 'default',
  });
  // Sensor-rotated landscape holds portrait until close/toggle so it does not snap back while held sideways.
  assert.deepEqual(toggleOrientationPlan({ landscape: true, forced: null, isTv: false }), {
    forced: 'portrait',
    lock: 'portrait',
    releaseTo: null,
  });
  assert.equal(toggleOrientationPlan({ landscape: false, forced: null, isTv: true }), null);
});

test('closing the player restores entry orientation when forced and unlocks straight to default otherwise', () => {
  assert.deepEqual(closeOrientationPlan({ forced: null, entry: 'portrait', isTv: false }), {
    lock: 'default',
    releaseTo: null,
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'landscape', entry: 'portrait', isTv: false }), {
    lock: 'portrait',
    releaseTo: 'default',
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'landscape', entry: 'landscape-right', isTv: false }), {
    lock: 'landscape-right',
    releaseTo: 'default',
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'portrait', entry: 'portrait', isTv: false }), {
    lock: 'default',
    releaseTo: null,
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'portrait', entry: 'landscape-left', isTv: false }), {
    lock: 'landscape-left',
    releaseTo: 'default',
  });
  assert.equal(closeOrientationPlan({ forced: 'landscape', entry: 'portrait', isTv: true }), null);
});

test('exiting fullscreen rotates back to portrait and releases to default so auto-rotate keeps working', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
  });

  controller.enter();
  assert.deepEqual(applied, ['default']);

  controller.toggle(false);
  assert.deepEqual(applied, ['default', 'landscape']);

  controller.toggle(true);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);
  await flush();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
});

test('closing from fullscreen restores entry orientation then unlocks, and reopening cancels the pending release', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  let current: EntryOrientation = 'portrait';
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => current,
    apply: target => { applied.push(target); },
  });

  controller.enter();
  await flush();
  controller.toggle(false);
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);

  // Reopening before the settle timer fires cancels the stale timer and unlocks immediately.
  context.mock.timers.tick(150);
  controller.enter();
  await flush();
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);

  // The cancelled timer from the previous close must not fire over a new fullscreen lock.
  controller.toggle(false);
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default', 'landscape']);

  // Closing restores the portrait entry orientation and then releases to default.
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default', 'landscape', 'portrait', 'default']);

  // Entering from landscape-right, toggling to portrait, and closing restores landscape-right before unlocking.
  current = 'landscape-right';
  applied.length = 0;
  controller.enter();
  await flush();
  controller.toggle(true);
  assert.deepEqual(applied, ['default', 'portrait']);
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  assert.deepEqual(applied, ['default', 'portrait', 'landscape-right']);
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'portrait', 'landscape-right', 'default']);
});

test('sensor-rotated landscape pinned to portrait releases back to default on close', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
  });

  controller.enter();
  await flush();
  // User rotated phone sideways (no button press) and tapped Exit Fullscreen: stay portrait without bouncing back.
  controller.toggle(true);
  await flush();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'portrait']);

  // Closing releases the portrait pin straight back to default.
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  assert.deepEqual(applied, ['default', 'portrait', 'default']);
});

test('same-tick episode remount keeps forced fullscreen intact without flashing portrait', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
  });

  controller.enter();
  await flush();
  controller.toggle(false);
  assert.deepEqual(applied, ['default', 'landscape']);

  // React unmounts the previous episode and mounts the next in the same commit.
  controller.leave();
  controller.enter();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape']);

  // Exiting fullscreen in the new episode still knows landscape was button-forced and unlocks after settling.
  controller.toggle(true);
  await flush();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
});

test('closing immediately after exiting fullscreen lets the portrait settle finish before unlocking', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
  });

  controller.enter();
  await flush();
  controller.toggle(false);
  controller.toggle(true);
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  // Still settling in portrait; has not cut straight to default early.
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);

  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
});

test('Android TV never reads or changes screen orientation', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const applied: OrientationLockTarget[] = [];
  const controller = createPlayerOrientationController({
    isTv: true,
    readOrientation: async () => { reads++; return 'landscape-left'; },
    apply: target => { applied.push(target); },
  });

  controller.enter();
  controller.toggle(false);
  controller.toggle(true);
  controller.leave();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.equal(reads, 0);
  assert.deepEqual(applied, []);
});
