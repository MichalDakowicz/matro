export type OrientationLockTarget = 'default' | 'landscape' | 'portrait' | 'landscape-left' | 'landscape-right';
export type EntryOrientation = 'portrait' | 'landscape-left' | 'landscape-right';
export type ForcedOrientation = 'landscape' | 'portrait' | null;
export type OrientationPlan = { lock: OrientationLockTarget; releaseTo: 'default' | null };

export const ORIENTATION_SETTLE_MS = 400;

/** Target orientation lock for the player's state. `null` leaves the platform alone (Android TV). */
export function playerOrientationLock({
  playerOpen,
  fullscreen,
  isTv,
}: {
  playerOpen: boolean;
  fullscreen: boolean;
  isTv: boolean;
}): OrientationLockTarget | null {
  if (isTv) return null;
  if (!playerOpen) return 'default';
  return fullscreen ? 'landscape' : 'default';
}

/** Orientation transition when the user taps the fullscreen button or presses Back while landscape. */
export function toggleOrientationPlan({
  landscape,
  forced,
  isTv,
}: {
  landscape: boolean;
  forced: ForcedOrientation;
  isTv: boolean;
}): (OrientationPlan & { forced: ForcedOrientation }) | null {
  if (isTv) return null;
  if (!landscape) return { forced: 'landscape', lock: 'landscape', releaseTo: null };
  // Leaving button-forced landscape: rotate to portrait first (needed when system rotation lock is on),
  // then release to default so system auto-rotate works again.
  if (forced === 'landscape') return { forced: null, lock: 'portrait', releaseTo: 'default' };
  // Physically turned into landscape with auto-rotate on: hold portrait until the player closes or toggles again,
  // so it does not snap straight back to landscape while the phone is still held sideways.
  return { forced: 'portrait', lock: 'portrait', releaseTo: null };
}

/** Orientation restoration when the player closes and returns to the library. */
export function closeOrientationPlan({
  forced,
  entry,
  isTv,
}: {
  forced: ForcedOrientation;
  entry: EntryOrientation;
  isTv: boolean;
}): OrientationPlan | null {
  if (isTv) return null;
  if (forced === 'landscape') return { lock: entry, releaseTo: 'default' };
  if (forced === 'portrait' && entry !== 'portrait') return { lock: entry, releaseTo: 'default' };
  return { lock: 'default', releaseTo: null };
}

type OrientationAdapter = {
  isTv: boolean;
  readOrientation: () => Promise<EntryOrientation>;
  apply: (target: OrientationLockTarget) => Promise<void> | void;
};

/**
 * Owns the player's screen-orientation session across episode remounts.
 * Opening unlocks to `default` (honouring the phone's auto-rotate / rotation-lock setting);
 * closing defers one tick so an immediate remount (next/selected episode) keeps the current orientation.
 */
export function createPlayerOrientationController(adapter: OrientationAdapter) {
  let active = 0;
  let open = false;
  let forced: ForcedOrientation = null;
  let entry: EntryOrientation = 'portrait';
  let session = 0;
  let pendingRelease = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;

  const clearClose = () => { clearTimeout(closeTimer); closeTimer = undefined; };
  const clearRelease = () => { clearTimeout(releaseTimer); releaseTimer = undefined; pendingRelease = false; };
  const send = (target: OrientationLockTarget) => {
    try { void Promise.resolve(adapter.apply(target)).catch(() => {}); }
    catch { /* Orientation updates are best-effort. */ }
  };
  const applyPlan = (plan: OrientationPlan, token: number) => {
    clearRelease();
    const release = plan.releaseTo;
    if (release) pendingRelease = true;
    const scheduleRelease = () => {
      if (token !== session || !release) return;
      releaseTimer = setTimeout(() => {
        releaseTimer = undefined;
        pendingRelease = false;
        if (token === session) send(release);
      }, ORIENTATION_SETTLE_MS);
    };
    try {
      void Promise.resolve(adapter.apply(plan.lock)).catch(() => {}).finally(scheduleRelease);
    } catch {
      scheduleRelease();
    }
  };

  return {
    enter() {
      if (adapter.isTv) return;
      active++;
      clearClose();
      if (open) return;
      open = true;
      forced = null;
      entry = 'portrait';
      const token = ++session;
      clearRelease();
      void adapter.readOrientation().then(value => {
        if (token === session) entry = value;
      }).catch(() => {});
      const target = playerOrientationLock({ playerOpen: true, fullscreen: false, isTv: adapter.isTv });
      if (target) send(target);
    },
    toggle(landscape: boolean) {
      if (adapter.isTv) return;
      const plan = toggleOrientationPlan({ landscape, forced, isTv: adapter.isTv });
      if (!plan) return;
      forced = plan.forced;
      applyPlan(plan, session);
    },
    leave() {
      if (adapter.isTv) return;
      active = Math.max(0, active - 1);
      if (active > 0) return;
      clearClose();
      closeTimer = setTimeout(() => {
        closeTimer = undefined;
        if (active > 0 || !open) return;
        const lastForced = forced, lastEntry = entry;
        open = false;
        forced = null;
        const plan = closeOrientationPlan({ forced: lastForced, entry: lastEntry, isTv: adapter.isTv });
        if (!plan) return;
        // Let an in-flight settle-to-default release finish rotating back to portrait before unlocking.
        if (plan.lock === 'default' && !plan.releaseTo && pendingRelease) return;
        applyPlan(plan, ++session);
      }, 0);
    },
  };
}
