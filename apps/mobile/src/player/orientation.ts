export type OrientationLockTarget = 'default' | 'landscape' | 'portrait' | 'landscape-left' | 'landscape-right';
export type EntryOrientation = 'portrait' | 'landscape-left' | 'landscape-right';
export type PhysicalOrientation = 'portrait' | 'landscape';
export type ForcedOrientation = 'landscape' | 'portrait' | null;
export type CloseOrientationPlan = { lock: OrientationLockTarget | null; releaseTo: 'default' | null };

export const ORIENTATION_SETTLE_MS = 400;

/**
 * Orientation transition when the user taps the fullscreen button or presses Back while landscape.
 * Uses the active forced override over `landscape` so a rapid double-press before the window finishes
 * rotating flips cleanly instead of reading a stale window dimension.
 */
export function toggleOrientationPlan({
  landscape,
  forced,
}: {
  landscape: boolean;
  forced: ForcedOrientation;
}): { forced: 'landscape' | 'portrait'; lock: 'landscape' | 'portrait' } {
  const effectiveLandscape = forced === 'landscape' ? true : forced === 'portrait' ? false : landscape;
  return effectiveLandscape
    ? { forced: 'portrait', lock: 'portrait' }
    : { forced: 'landscape', lock: 'landscape' };
}

/** Orientation restoration when the player closes and returns to the library. */
export function closeOrientationPlan({
  forced,
  entry,
  settlingPortrait = false,
}: {
  forced: ForcedOrientation;
  entry: EntryOrientation;
  settlingPortrait?: boolean;
}): CloseOrientationPlan {
  if (forced === 'landscape') return { lock: entry, releaseTo: 'default' };
  if (forced === 'portrait' && entry !== 'portrait') return { lock: entry, releaseTo: 'default' };
  if (forced === 'portrait' && settlingPortrait) return { lock: null, releaseTo: 'default' };
  return { lock: 'default', releaseTo: null };
}

type OrientationAdapter = {
  isTv: boolean;
  readOrientation: () => Promise<EntryOrientation>;
  apply: (target: OrientationLockTarget) => Promise<void> | void;
  observePhysicalOrientation?: (listener: (orientation: PhysicalOrientation) => void) => (() => void) | null;
};

/**
 * Owns the player's screen-orientation session across episode remounts.
 * Opening unlocks to `default` (honouring the phone's auto-rotate / rotation-lock setting);
 * exiting fullscreen locks portrait until the device is physically upright, then releases to `default`;
 * closing defers one tick so an immediate remount (next/selected episode) keeps the current orientation.
 */
export function createPlayerOrientationController(adapter: OrientationAdapter) {
  let mounts = 0;
  let open = false;
  let forced: ForcedOrientation = null;
  let entry: EntryOrientation = 'portrait';
  let windowLandscape = false;
  let session = 0;
  let generation = 0;
  let stopWatch: (() => void) | null = null;
  let onWindowUpdate: (() => void) | null = null;

  const clearWatch = () => {
    const stop = stopWatch;
    stopWatch = null;
    onWindowUpdate = null;
    try { stop?.(); } catch { /* Best-effort cleanup. */ }
  };

  const apply = (target: OrientationLockTarget, onSettled?: () => void) => {
    try {
      const done = Promise.resolve(adapter.apply(target)).catch(() => {});
      if (onSettled) void done.finally(onSettled);
    } catch {
      onSettled?.();
    }
  };

  return {
    enter() {
      if (adapter.isTv) return;
      mounts++;
      if (open) return;
      open = true;
      forced = null;
      entry = 'portrait';
      clearWatch();
      const enterSession = ++session;
      generation++;
      void adapter.readOrientation().then(value => {
        if (open && enterSession === session) entry = value;
      }).catch(() => {});
      apply('default');
    },
    syncWindow(landscape: boolean) {
      if (adapter.isTv) return;
      windowLandscape = landscape;
      onWindowUpdate?.();
    },
    toggle(landscape: boolean) {
      if (adapter.isTv) return;
      windowLandscape = landscape;
      const plan = toggleOrientationPlan({ landscape, forced });
      forced = plan.forced;
      clearWatch();
      const token = ++generation;

      if (plan.lock === 'landscape') {
        apply('landscape');
        return;
      }

      let lockApplied = false;
      let physicalUpright = false;
      const maybeRelease = () => {
        if (token !== generation || !lockApplied || !physicalUpright || windowLandscape) return;
        forced = null;
        generation++;
        clearWatch();
        apply('default');
      };

      try {
        stopWatch = adapter.observePhysicalOrientation?.(physical => {
          if (token !== generation) return;
          physicalUpright = physical === 'portrait';
          maybeRelease();
        }) ?? null;
      } catch {
        stopWatch = null;
      }

      if (stopWatch) {
        onWindowUpdate = maybeRelease;
      }

      apply('portrait', () => {
        if (token !== generation) return;
        lockApplied = true;
        maybeRelease();
      });
    },
    leave() {
      if (adapter.isTv) return;
      mounts = Math.max(0, mounts - 1);
      if (mounts > 0) return;
      setTimeout(() => {
        if (mounts > 0 || !open) return;
        const lastForced = forced;
        const lastEntry = entry;
        const settlingPortrait = windowLandscape;
        open = false;
        forced = null;
        clearWatch();
        session++;
        const token = ++generation;
        const plan = closeOrientationPlan({ forced: lastForced, entry: lastEntry, settlingPortrait });
        const scheduleRelease = () => {
          if (token !== generation || !plan.releaseTo) return;
          setTimeout(() => {
            if (token === generation && plan.releaseTo) apply(plan.releaseTo);
          }, ORIENTATION_SETTLE_MS);
        };
        if (plan.lock) apply(plan.lock, scheduleRelease);
        else scheduleRelease();
      }, 0);
    },
  };
}
