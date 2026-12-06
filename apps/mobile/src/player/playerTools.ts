import { chapterIndex } from '../../../../packages/core/client/playback-status.js';
import { formatTime } from '../../../../packages/core/client/library.ts';
import { reachedOutro } from '../../../../packages/core/client/watch-progress.js';
import type { Segment } from '../lib/server';

export const DOUBLE_TAP_SECONDS = 5;
export const DOUBLE_TAP_MS = 260;
export type TapZone = 'left' | 'center' | 'right';
export type Chapter = { start: number; title: string };
export type MarkerType = Segment['type'];
export const markerTypes: MarkerType[] = ['intro', 'recap', 'outro'];

/** The outer thirds seek, the middle toggles the controls. */
export function tapZone(x: number, width: number): TapZone {
  const share = width > 0 ? x / width : .5;
  return share < .33 ? 'left' : share > .67 ? 'right' : 'center';
}

export type SwipeTarget = 'brightness' | 'volume';
/** Swipes that start this close to a screen edge belong to Android's back, notification and home gestures. */
export const SWIPE_EDGE = 32;

/**
 * Android phones: a vertical swipe on the left half sets brightness, on the right half volume; edge starts are left to the system.
 * Elsewhere (iOS) only the right third changes the volume, as before.
 */
export function swipeTarget(x: number, y: number, width: number, height: number, android = true): SwipeTarget | null {
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (!android) return tapZone(x, width) === 'right' ? 'volume' : null;
  if (x < SWIPE_EDGE || x > width - SWIPE_EDGE || y < SWIPE_EDGE || y > height - SWIPE_EDGE) return null;
  return x < width / 2 ? 'brightness' : 'volume';
}

/** Android: dragging up by 60% of the screen height moves a level by 1 (0–100%). iOS keeps 320 points per 100%. Clamped to 0–max; null for unusable input. */
export function swipeLevel(start: number, dy: number, height: number, max = 1, android = true) {
  const next = start + dy / (android ? Math.max(1, height * .6) : 320);
  return Number.isFinite(next) && Number.isFinite(max) ? Math.max(0, Math.min(max, next)) : null;
}

/** Brightness to start a swipe from: the window override, else the system level, else the middle when neither reads. -1 or null means unknown. */
export function brightnessBaseline(override: number | null | undefined) {
  return typeof override === 'number' && Number.isFinite(override) && override >= 0 && override <= 1 ? override : .5;
}

/**
 * The player's brightness override is only held while writes are allowed (foreground playback outside PiP and the error screen).
 * Leaving that state hands the window back to the system level; returning re-applies the level the viewer chose.
 */
export function createBrightnessOverride(io: { set: (value: number) => void; restore: () => void }) {
  let level: number | null = null, base = .5, allowed = true;
  return {
    start: () => level ?? base,
    seed: (override: number | null | undefined) => { base = brightnessBaseline(override); },
    set(value: number) {
      if (!allowed || !Number.isFinite(value)) return false;
      level = value; io.set(value);
      return true;
    },
    allow(next: boolean) {
      if (next === allowed) return;
      allowed = next;
      if (!next) io.restore(); else if (level !== null) io.set(level);
    },
    allowed: () => allowed,
    release: () => io.restore(),
  };
}

type Point = { pageX: number; pageY: number };
export type GestureCore = ReturnType<typeof createPlayerGestures>;

/**
 * Tap, double-tap and swipe arbitration for the native player, free of React so it can be tested.
 * A swipe or a second finger (pinch) cancels a pending single tap and the double-tap state.
 */
export function createPlayerGestures(o: {
  android: boolean;
  size: () => { width: number; height: number };
  canSwipe: (target: SwipeTarget) => boolean;
  level: (target: SwipeTarget) => number;
  maxVolume: () => number;
  setLevel: (target: SwipeTarget, value: number) => void;
  onTap: () => void;
  onSeek: (seconds: number) => void;
}) {
  let touch = { x: 0, y: 0, start: 0, target: null as SwipeTarget | null, multi: false, swiped: false };
  let last: { at: number; zone: TapZone } | null = null, pending: ReturnType<typeof setTimeout> | null = null;
  const settle = () => { if (pending) clearTimeout(pending); pending = null; last = null; };
  return {
    start(touches: ArrayLike<Point>) {
      if (touches.length !== 1) { touch.multi = true; settle(); return; }
      const { pageX: x, pageY: y } = touches[0], { width, height } = o.size();
      const found = swipeTarget(x, y, width, height, o.android), target = found && o.canSwipe(found) ? found : null;
      touch = { x, y, start: target ? o.level(target) : 0, target, multi: false, swiped: false };
    },
    move(touches: ArrayLike<Point>) {
      if (touches.length > 1) { touch.multi = true; settle(); return; }
      if (touch.multi || !touch.target || !touches.length) return;
      const point = touches[0], dy = touch.y - point.pageY;
      if (!touch.swiped) {
        if (!(Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(point.pageX - touch.x) * 1.5)) return;
        touch.swiped = true; settle();
      }
      if (touch.target === 'brightness' && !o.canSwipe('brightness')) return;
      const next = swipeLevel(touch.start, dy, o.size().height, touch.target === 'volume' ? o.maxVolume() : 1, o.android);
      if (next !== null) o.setLevel(touch.target, next);
    },
    tap() {
      if (touch.multi || touch.swiped) return;
      const zone = tapZone(touch.x, o.size().width), now = Date.now();
      if (pending) { clearTimeout(pending); pending = null; }
      if (zone !== 'center' && last?.zone === zone && now - last.at < DOUBLE_TAP_MS) {
        last = null;
        o.onSeek(zone === 'left' ? -DOUBLE_TAP_SECONDS : DOUBLE_TAP_SECONDS);
        return;
      }
      last = { at: now, zone };
      // A side tap waits briefly in case it is the first half of a double tap.
      if (zone === 'center') o.onTap(); else pending = setTimeout(() => { pending = null; o.onTap(); }, DOUBLE_TAP_MS);
    },
    dispose: () => { if (pending) clearTimeout(pending); pending = null; },
  };
}

/** Server preview frames are cached per second; two-second buckets keep scrubbing cheap. */
export function framePath(id: string, time: number, width = 320) {
  return `/api/items/${encodeURIComponent(id)}/frame?t=${Math.max(0, Math.floor(time / 2) * 2)}&w=${width}`;
}

export { chapterIndex };

export function chapterLabel(chapter: Chapter) {
  return chapter.title ? `${chapter.title} · ${formatTime(chapter.start)}` : formatTime(chapter.start);
}

export function sectionAt(time: number, markers: Segment[], chapters?: Chapter[]) {
  const marker = markers.find(({ start, end }) => start <= time && time < end);
  if (marker) return { intro: 'Intro', recap: 'Recap', outro: 'Outro' }[marker.type];
  if (!chapters || chapters.length < 2) return '';
  return [...chapters].reverse().find(chapter => time >= chapter.start)?.title || '';
}

/** "Next episode" appears from the credits of an episode that has a successor. */
export const showCreditsNext = (markers: Segment[], position: number, duration: number, hasNext: boolean) =>
  hasNext && reachedOutro(position, duration, markers);

/** Marks copied to the other episodes of a season: openings keep their times, an outro keeps its distance from the end. */
export function seasonCopies(manual: Segment[], duration: number, episodes: { id: string; duration: number }[]) {
  return episodes.map(episode => ({
    id: episode.id,
    markers: manual.map(marker => {
      const shift = marker.type === 'outro' ? episode.duration - duration : 0;
      return { ...marker, source: 'manual' as const, start: Math.max(0, marker.start + shift), end: Math.min(episode.duration, marker.end + shift) };
    }).filter(marker => marker.end > marker.start && marker.start < episode.duration),
  }));
}

export type SleepMode = 'off' | 'episode' | '15' | '30' | '60';
export const sleepModes: { mode: SleepMode; label: string }[] = [
  { mode: 'off', label: 'Off' }, { mode: 'episode', label: 'End of episode' }, { mode: '15', label: '15 minutes' }, { mode: '30', label: '30 minutes' }, { mode: '60', label: '60 minutes' },
];
export const sleepMinutes = (mode: SleepMode) => Number(mode) > 0 ? Number(mode) : 0;
// Native decoders report time zero while applying a seek, so a sample only counts once it
// lands near the target. A file without a seek index (fragmented MP4 with no sidx) ignores
// the seek and keeps playing from where it was: after 3 s of playback follow its real clock.
export function seekSettled(pending: { time: number; since: number }, currentTime: number, playing: boolean, rate = 1, now = Date.now()) {
  const waited = Math.max(0, now - pending.since), elapsed = waited / 1000 * rate;
  if (playing && waited > 3000) return true;
  return currentTime >= pending.time - .25 && currentTime <= pending.time + .5 + elapsed;
}

/** Continue watching shows the second immediately before playback stopped. */
export function continueFramePath(id: string, time: number, width = 320) {
  return `/api/items/${encodeURIComponent(id)}/frame?t=${Math.max(0, Math.floor(time))}&w=${width}`;
}
