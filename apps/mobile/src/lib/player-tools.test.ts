import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoSkip } from '../../../../packages/core/client/auto-skip.js';
import { brightnessBaseline, chapterIndex, createBrightnessOverride, createPlayerGestures, framePath, sectionAt, seasonCopies, seekSettled, showCreditsNext, sleepMinutes, swipeLevel, swipeTarget, tapZone, type SwipeTarget } from '../player/playerTools.ts';
import { clampSubtitleSize, defaultSubtitleStyle, parseSubtitleStyle, resetSubtitleSize, subtitleTextStyle } from '../player/subtitleStyle.ts';

const intro = { type: 'intro' as const, start: 10, end: 40, source: 'manual' as const };
const outro = { type: 'outro' as const, start: 160, end: 200, source: 'automatic' as const };

test('taps in the outer thirds seek and the middle toggles the controls', () => {
  assert.equal(tapZone(40, 400), 'left');
  assert.equal(tapZone(200, 400), 'center');
  assert.equal(tapZone(360, 400), 'right');
  assert.equal(tapZone(10, 0), 'center');
});

test('Android swipes split the screen in halves and leave the system edges alone', () => {
  assert.equal(swipeTarget(100, 400, 400, 800), 'brightness');
  assert.equal(swipeTarget(300, 400, 400, 800), 'volume');
  assert.equal(swipeTarget(220, 400, 400, 800), 'volume', 'between the midpoint and the old right third');
  assert.equal(swipeTarget(10, 400, 400, 800), null);
  assert.equal(swipeTarget(390, 400, 400, 800), null);
  assert.equal(swipeTarget(100, 10, 400, 800), null);
  assert.equal(swipeTarget(300, 790, 400, 800), null);
  assert.equal(swipeTarget(Number.NaN, 400, 400, 800), null);
  assert.equal(swipeTarget(300, 400, Number.POSITIVE_INFINITY, 800), null);
});

test('iOS keeps the right-third volume swipe with no brightness and no edge rules', () => {
  assert.equal(swipeTarget(100, 400, 400, 800, false), null);
  assert.equal(swipeTarget(220, 400, 400, 800, false), null);
  assert.equal(swipeTarget(300, 400, 400, 800, false), 'volume');
  assert.equal(swipeTarget(395, 5, 400, 800, false), 'volume');
  assert.equal(swipeLevel(.5, 160, 800, 1, false), 1);
  assert.equal(swipeLevel(.5, -80, 800, 1, false), .25);
});

test('a swipe of 60% of the height moves a level by 100%, stays in range and never yields NaN', () => {
  assert.equal(swipeLevel(.5, 240, 800), 1);
  assert.equal(swipeLevel(.5, -120, 800), .25);
  assert.equal(swipeLevel(.2, -800, 800), 0);
  assert.equal(swipeLevel(1, 240, 800, 1.5), 1.5);
  assert.equal(swipeLevel(1, 960, 800, 1.5), 1.5);
  assert.equal(swipeLevel(.4, 10, 0), 1);
  assert.equal(swipeLevel(Number.NaN, 10, 800), null);
  assert.equal(swipeLevel(.4, Number.NaN, 800), null);
  assert.equal(swipeLevel(.4, 10, Number.NaN), null);
  assert.equal(swipeLevel(.4, 10, 800, Number.NaN), null);
});

test('the brightness baseline is the window override, or the middle when none is set', () => {
  assert.equal(brightnessBaseline(.3), .3);
  assert.equal(brightnessBaseline(-1), .5);
  assert.equal(brightnessBaseline(null), .5);
  assert.equal(brightnessBaseline(Number.NaN), .5);
  assert.equal(brightnessBaseline(2), .5);
});

test('the brightness override is handed back outside foreground playback and re-applied on return', () => {
  const calls: string[] = [];
  const brightness = createBrightnessOverride({ set: value => calls.push(`set ${value}`), restore: () => calls.push('restore') });
  brightness.seed(-1);
  assert.equal(brightness.start(), .5);
  assert.equal(brightness.set(.3), true);
  assert.equal(brightness.start(), .3);
  brightness.allow(false); // backgrounded, PiP or the error screen
  assert.equal(brightness.set(.9), false, 'no writes while not allowed');
  assert.equal(brightness.set(Number.NaN), false);
  brightness.allow(false);
  brightness.allow(true);
  brightness.release();
  assert.deepEqual(calls, ['set 0.3', 'restore', 'set 0.3', 'restore']);
  const untouched: string[] = [];
  const fresh = createBrightnessOverride({ set: value => untouched.push(`set ${value}`), restore: () => untouched.push('restore') });
  fresh.allow(false); fresh.allow(true);
  assert.deepEqual(untouched, ['restore'], 'nothing is applied when the viewer never swiped');
});

const at = (pageX: number, pageY: number) => ({ pageX, pageY });
function gestures(options: { android?: boolean; brightness?: () => boolean } = {}) {
  const log: string[] = [];
  const levels: Record<SwipeTarget, number> = { volume: .5, brightness: .4 };
  const core = createPlayerGestures({
    android: options.android ?? true,
    size: () => ({ width: 400, height: 800 }),
    canSwipe: target => target === 'volume' || (options.brightness?.() ?? true),
    level: target => levels[target],
    maxVolume: () => 1.5,
    setLevel: (target, value) => log.push(`${target} ${value.toFixed(2)}`),
    onTap: () => log.push('tap'),
    onSeek: seconds => log.push(`seek ${seconds}`),
  });
  return { core, log };
}

test('a side tap followed quickly by a swipe changes the level and never toggles the controls', context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { core, log } = gestures();
  core.start([at(300, 400)]); core.tap();
  context.mock.timers.tick(100);
  core.start([at(300, 400)]); core.move([at(300, 300)]); core.move([at(300, 160)]);
  context.mock.timers.tick(1000);
  core.tap();
  assert.deepEqual(log, ['volume 0.71', 'volume 1.00']);
});

test('a second finger cancels the pending tap and any swipe, so pinch stays pinch', context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { core, log } = gestures();
  core.start([at(100, 400)]); core.tap();
  context.mock.timers.tick(100);
  core.start([at(100, 400)]); core.start([at(100, 400), at(300, 400)]);
  core.move([at(100, 200), at(300, 600)]); core.move([at(100, 200)]);
  context.mock.timers.tick(1000);
  core.tap();
  assert.deepEqual(log, []);
});

test('taps still toggle, double taps still seek, and small or edge drags are taps', context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { core, log } = gestures();
  core.start([at(200, 400)]); core.tap();
  core.start([at(380, 400)]); core.tap(); context.mock.timers.tick(100);
  core.start([at(380, 400)]); core.tap();
  context.mock.timers.tick(1000);
  core.start([at(20, 400)]); core.move([at(20, 200)]); core.tap();
  context.mock.timers.tick(1000);
  core.start([at(300, 400)]); core.move([at(300, 390)]); core.tap();
  context.mock.timers.tick(1000);
  assert.deepEqual(log, ['tap', 'seek 10', 'tap', 'tap'], 'an edge drag is left to the system and ends as a tap');
});

test('brightness swipes stop writing once the player leaves foreground playback', () => {
  let allowed = true;
  const { core, log } = gestures({ brightness: () => allowed });
  core.start([at(100, 400)]); core.move([at(100, 280)]);
  allowed = false;
  core.move([at(100, 160)]);
  core.start([at(100, 400)]); core.move([at(100, 160)]);
  assert.deepEqual(log, ['brightness 0.65']);
});

test('iOS gestures ignore the left half and keep the 320-point volume scale', () => {
  const { core, log } = gestures({ android: false });
  core.start([at(100, 400)]); core.move([at(100, 240)]);
  core.start([at(380, 400)]); core.move([at(380, 240)]);
  assert.deepEqual(log, ['volume 1.00']);
});

test('seek frames are snapped to two-second buckets and the id is escaped', () => {
  assert.equal(framePath('a b', 12.9), '/api/items/a%20b/frame?t=12&w=320');
  assert.equal(framePath('x', -4, 480), '/api/items/x/frame?t=0&w=480');
});

test('the current chapter is the last one that has started', () => {
  const chapters = [{ start: 0, title: 'A' }, { start: 60, title: 'B' }, { start: 120, title: 'C' }];
  assert.equal(chapterIndex(chapters, 0), 0);
  assert.equal(chapterIndex(chapters, 59.9), 1);
  assert.equal(chapterIndex(chapters, 130), 2);
  assert.equal(chapterIndex(undefined, 5), -1);
});

test('auto-skip jumps past intros and recaps but never outros, and never backwards', () => {
  const autoSkip = createAutoSkip();
  assert.equal(autoSkip.target([intro, outro], 12, 200), 40);
  assert.equal(autoSkip.target([intro, outro], 170, 200), null);
  assert.equal(autoSkip.target([intro], 40, 200), null);
  assert.equal(autoSkip.target([{ ...intro, end: 500 }], 12, 200), 199.9);
  assert.equal(autoSkip.target([], 12, 200), null);
});

test('Next episode appears from a valid outro of an episode that has a successor', () => {
  assert.equal(showCreditsNext([outro], 165, 200, true), true);
  assert.equal(showCreditsNext([outro], 165, 200, false), false);
  assert.equal(showCreditsNext([outro], 100, 200, true), false);
  assert.equal(showCreditsNext([{ ...outro, start: 30 }], 100, 200, true), false, 'an early outro is ignored');
});

test('season copies keep openings and keep the outro the same distance from the end', () => {
  const copies = seasonCopies([intro, { ...outro, source: 'manual' }], 200, [{ id: 'b', duration: 150 }, { id: 'c', duration: 30 }]);
  assert.deepEqual(copies[0].markers.map(m => [m.type, m.start, m.end]), [['intro', 10, 40], ['outro', 110, 150]]);
  assert.deepEqual(copies[1].markers.map(m => [m.type, m.start, m.end]), [['intro', 10, 30], ['outro', 0, 30]], 'ranges are cut to a short episode, as the web player does');
  assert.ok(copies.every(copy => copy.markers.every(m => m.source === 'manual')));
});

test('sleep timer modes map to minutes', () => {
  assert.equal(sleepMinutes('30'), 30);
  assert.equal(sleepMinutes('off'), 0);
  assert.equal(sleepMinutes('episode'), 0);
});

test('subtitle style reads the shared preference, falls back to the web defaults and maps to native text style', () => {
  assert.deepEqual(parseSubtitleStyle(undefined), defaultSubtitleStyle);
  assert.deepEqual(parseSubtitleStyle({ font: 'comic', background: 'solid', bold: true, edge: 'laser' }), { ...defaultSubtitleStyle, background: 'solid', bold: true });
  const solid = subtitleTextStyle({ ...defaultSubtitleStyle, background: 'solid', bold: true, edge: 'shadow', font: 'serif' });
  assert.equal(solid.backgroundColor, '#000000ff');
  assert.equal(solid.fontWeight, '700');
  assert.equal(solid.fontFamily, 'serif');
  assert.equal(solid.textShadowRadius, 4);
  assert.equal(subtitleTextStyle({ ...defaultSubtitleStyle, background: 'none' }).backgroundColor, 'transparent');
  assert.equal(subtitleTextStyle(defaultSubtitleStyle).textShadowRadius, 0);
  assert.equal(subtitleTextStyle({ ...defaultSubtitleStyle, edge: 'outline' }).textShadowOffset?.width, 0);
});

test('a pending seek waits for its target, then follows the real clock when the file ignores it', () => {
  const pending = { time: 600, since: 0 };
  assert.equal(seekSettled(pending, 0, true, 1, 500), false, 'decoders report zero while seeking');
  assert.equal(seekSettled(pending, 600.2, true, 1, 500), true);
  assert.equal(seekSettled(pending, 4, false, 1, 10000), false, 'a paused player keeps the target');
  assert.equal(seekSettled(pending, 4, true, 1, 3500), true, 'a file without a seek index keeps playing from where it was');
});

test('the scrub label prefers a skip segment, then a named or numbered chapter', () => {
  const chapters = [{ start: 0, title: 'Chapter' }, { start: 80, title: 'The chase' }];
  assert.equal(sectionAt(10, [intro], chapters), 'Intro');
  assert.equal(sectionAt(40, [intro], chapters), 'Chapter 1');
  assert.equal(sectionAt(85, [], chapters), 'The chase');
  assert.equal(sectionAt(5, [], chapters.slice(0, 1)), '');
});

test('global subtitle size clamps and resets independently of per-title track choices', () => {
  assert.equal(parseSubtitleStyle({ size: .3 }).size, .5);
  assert.equal(parseSubtitleStyle({ size: 2.2 }).size, 2);
  assert.equal(parseSubtitleStyle({ size: NaN }).size, 1);
  assert.equal(parseSubtitleStyle({ size: 1.75 }).size, 1.75);
  assert.equal(clampSubtitleSize(.7 + .1), .8);
  assert.equal(resetSubtitleSize(), 1);
});
