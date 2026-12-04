import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { updateWatchOptions, type Library, type Preferences } from '../lib/server';

// The first hold repeat arrives after 420 ms. Keep the whole hold in one write.
const SAVE_DELAY_MS = 450;

/** Volume and caption size can repeat rapidly on TV. Apply them locally at once and send the last value after the hold. */
export function usePlaybackPreferenceWrites(base: string, data: RefObject<Library>, offline: RefObject<boolean>) {
  const pending = useRef<Partial<Preferences>>({}), timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const write = useCallback((patch: Partial<Preferences>) => {
    if (!offline.current) void updateWatchOptions(base, data.current, { preferences: patch }).catch(() => {});
  }, [base, data, offline]);

  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length) write(patch);
  }, [write]);
  useEffect(() => flush, [flush]);

  return (patch: Partial<Preferences>) => {
    // A style change can include the last locally chosen size, so queue the whole subtitle style together.
    const { volume, subtitles, ...immediate } = patch;
    if (Object.keys(immediate).length) write(immediate);
    if (volume === undefined && subtitles === undefined) return;
    if (volume !== undefined) pending.current.volume = volume;
    if (subtitles !== undefined) pending.current.subtitles = subtitles;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY_MS);
  };
}
