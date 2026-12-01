import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORIENTATION_SETTLE_MS,
  closeOrientationPlan,
  createPlayerOrientationController,
  toggleOrientationPlan,
  type EntryOrientation,
  type OrientationLockTarget,
  type PhysicalOrientation,
} from '../player/orientation.ts';

const flush = () => Promise.resolve().then(() => Promise.resolve());

function createPhysicalSensor() {
  const listeners = new Set<(orientation: PhysicalOrientation) => void>();
  let subscriptions = 0;
  return {
    observe(listener: (orientation: PhysicalOrientation) => void) {
      subscriptions++;
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(orientation: PhysicalOrientation) {
      for (const listener of [...listeners]) listener(orientation);
    },
    activeCount: () => listeners.size,
    subscriptionCount: () => subscriptions,
  };
}

test('toggling fullscreen flips cleanly and prefers the active override over stale window dimensions', () => {
  assert.deepEqual(toggleOrientationPlan({ landscape: false, forced: null }), {
    forced: 'landscape',
    lock: 'landscape',
  });
  assert.deepEqual(toggleOrientationPlan({ landscape: true, forced: 'landscape' }), {
    forced: 'portrait',
    lock: 'portrait',
  });
  assert.deepEqual(toggleOrientationPlan({ landscape: true, forced: null }), {
    forced: 'portrait',
    lock: 'portrait',
  });
  assert.deepEqual(toggleOrientationPlan({ landscape: false, forced: 'portrait' }), {
    forced: 'landscape',
    lock: 'landscape',
  });
  // Double-press before the window finishes rotating still flips cleanly.
  assert.deepEqual(toggleOrientationPlan({ landscape: false, forced: 'landscape' }), {
    forced: 'portrait',
    lock: 'portrait',
  });
  assert.deepEqual(toggleOrientationPlan({ landscape: true, forced: 'portrait' }), {
    forced: 'landscape',
    lock: 'landscape',
  });
});

test('closing the player restores entry orientation when forced and unlocks straight to default otherwise', () => {
  assert.deepEqual(closeOrientationPlan({ forced: null, entry: 'portrait' }), {
    lock: 'default',
    releaseTo: null,
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'landscape', entry: 'portrait' }), {
    lock: 'portrait',
    releaseTo: 'default',
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'landscape', entry: 'landscape-right' }), {
    lock: 'landscape-right',
    releaseTo: 'default',
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'portrait', entry: 'portrait' }), {
    lock: 'default',
    releaseTo: null,
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'portrait', entry: 'portrait', settlingPortrait: true }), {
    lock: null,
    releaseTo: 'default',
  });
  assert.deepEqual(closeOrientationPlan({ forced: 'portrait', entry: 'landscape-left' }), {
    lock: 'landscape-left',
    releaseTo: 'default',
  });
});

test('exiting fullscreen while held sideways stays portrait in one press and releases to default once turned upright', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const sensor = createPhysicalSensor();
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
    observePhysicalOrientation: sensor.observe,
  });

  // Case A: button-forced fullscreen from portrait, then user turns phone sideways and taps Exit.
  controller.enter();
  controller.syncWindow(false);
  controller.toggle(false);
  controller.syncWindow(true);
  assert.deepEqual(applied, ['default', 'landscape']);

  controller.toggle(true);
  await flush();
  controller.syncWindow(false);
  sensor.emit('landscape');
  // Must stay portrait even well past the old 400ms settle window (one press exits, no snap-back).
  context.mock.timers.tick(ORIENTATION_SETTLE_MS * 3);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);
  assert.equal(sensor.activeCount(), 1);

  // Turning the phone upright immediately releases back to default and stops the sensor.
  sensor.emit('portrait');
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
  assert.equal(sensor.activeCount(), 0);

  // Case B: sensor-rotated landscape (auto-rotate), then user taps Exit while still sideways.
  applied.length = 0;
  controller.syncWindow(true);
  controller.toggle(true);
  await flush();
  controller.syncWindow(false);
  sensor.emit('landscape');
  context.mock.timers.tick(ORIENTATION_SETTLE_MS * 3);
  assert.deepEqual(applied, ['portrait']);
  assert.equal(sensor.activeCount(), 1);

  sensor.emit('portrait');
  assert.deepEqual(applied, ['portrait', 'default']);
  assert.equal(sensor.activeCount(), 0);
});

test('exiting fullscreen while already upright waits for the portrait window then releases immediately without a timer', async () => {
  const applied: OrientationLockTarget[] = [];
  const sensor = createPhysicalSensor();
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
    observePhysicalOrientation: sensor.observe,
  });

  controller.enter();
  controller.syncWindow(false);
  controller.toggle(false);
  controller.syncWindow(true);

  controller.toggle(true);
  await flush();
  // Sensor reports upright immediately, before the window finishes rotating to portrait.
  sensor.emit('portrait');
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);

  // Once the window rotates to portrait, default is restored immediately (no timed delay).
  controller.syncWindow(false);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
  assert.equal(sensor.activeCount(), 0);
});

test('double-pressing fullscreen before the window rotates stays consistent instead of pinning portrait', async () => {
  const applied: OrientationLockTarget[] = [];
  const sensor = createPhysicalSensor();
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
    observePhysicalOrientation: sensor.observe,
  });

  controller.enter();
  controller.syncWindow(false);
  controller.toggle(false);
  controller.syncWindow(true);

  // Double-press Exit while window is still landscape: second press cleanly reverses to landscape.
  controller.toggle(true);
  controller.toggle(true);
  await flush();
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'landscape']);
  assert.equal(sensor.activeCount(), 0);

  // One more press exits cleanly and releases once upright.
  controller.toggle(true);
  await flush();
  controller.syncWindow(false);
  sensor.emit('portrait');
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'landscape', 'portrait', 'default']);

  // Double-press Enter from portrait before window rotates cancels back to portrait and unlocks.
  applied.length = 0;
  controller.toggle(false);
  controller.toggle(false);
  await flush();
  sensor.emit('portrait');
  assert.deepEqual(applied, ['landscape', 'portrait', 'default']);
  assert.equal(sensor.activeCount(), 0);
});

test('without a physical orientation sensor, exiting stays portrait in one press and unlocks on close', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
    observePhysicalOrientation: () => null,
  });

  controller.enter();
  await flush();
  controller.syncWindow(true);
  controller.toggle(true);
  await flush();
  controller.syncWindow(false);
  context.mock.timers.tick(ORIENTATION_SETTLE_MS * 2);
  assert.deepEqual(applied, ['default', 'portrait']);

  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  assert.deepEqual(applied, ['default', 'portrait', 'default']);
});

test('closing restores entry orientation then unlocks, and reopening cancels the pending close release', async context => {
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

  // Reopening before the close settle timer fires cancels the stale timer and unlocks immediately.
  context.mock.timers.tick(150);
  controller.enter();
  await flush();
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);

  // The stale timer from the previous close must not fire over a new fullscreen lock.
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
  controller.syncWindow(true);
  controller.toggle(true);
  await flush();
  controller.syncWindow(false);
  assert.deepEqual(applied, ['default', 'portrait']);
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  assert.deepEqual(applied, ['default', 'portrait', 'landscape-right']);
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'portrait', 'landscape-right', 'default']);
});

test('same-tick episode remount preserves fullscreen and upright-release watches without flashing', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const sensor = createPhysicalSensor();
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
    observePhysicalOrientation: sensor.observe,
  });

  controller.enter();
  await flush();
  controller.syncWindow(false);
  controller.toggle(false);
  controller.syncWindow(true);
  assert.deepEqual(applied, ['default', 'landscape']);

  // React unmounts the previous episode and mounts the next in the same commit.
  controller.leave();
  controller.enter();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape']);

  // Exiting while sideways, then remounting another episode keeps waiting for upright.
  controller.toggle(true);
  await flush();
  controller.syncWindow(false);
  sensor.emit('landscape');
  controller.leave();
  controller.enter();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);
  assert.equal(sensor.activeCount(), 1);

  // Turning upright in the new episode releases to default.
  sensor.emit('portrait');
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
  assert.equal(sensor.activeCount(), 0);
});

test('closing immediately after exiting fullscreen lets the portrait settle finish before unlocking', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: OrientationLockTarget[] = [];
  const sensor = createPhysicalSensor();
  const controller = createPlayerOrientationController({
    isTv: false,
    readOrientation: async () => 'portrait',
    apply: target => { applied.push(target); },
    observePhysicalOrientation: sensor.observe,
  });

  controller.enter();
  await flush();
  controller.syncWindow(false);
  controller.toggle(false);
  controller.syncWindow(true);
  controller.toggle(true);
  // Closed before syncWindow(false) arrives; stops the sensor and waits for portrait to settle.
  controller.leave();
  context.mock.timers.tick(0);
  await flush();
  assert.equal(sensor.activeCount(), 0);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait']);

  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.deepEqual(applied, ['default', 'landscape', 'portrait', 'default']);
});

test('Android TV never reads, observes, or changes screen orientation', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let reads = 0;
  const applied: OrientationLockTarget[] = [];
  const sensor = createPhysicalSensor();
  const controller = createPlayerOrientationController({
    isTv: true,
    readOrientation: async () => { reads++; return 'landscape-left'; },
    apply: target => { applied.push(target); },
    observePhysicalOrientation: sensor.observe,
  });

  controller.enter();
  controller.syncWindow(true);
  controller.toggle(false);
  controller.toggle(true);
  controller.leave();
  context.mock.timers.tick(ORIENTATION_SETTLE_MS);
  assert.equal(reads, 0);
  assert.equal(sensor.subscriptionCount(), 0);
  assert.deepEqual(applied, []);
});
