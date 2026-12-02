import { useCallback, useEffect, useRef, useState } from 'react';
import { mnemoTitle, putRating, type MnemoStatus, type Rating, type TitleKey } from './server';
import { FIELDS, ratingBody, roundField, scoresOf, type Field, type Scores } from './mnemo';

const SAVE_DELAY = 450;
type Ratings = Record<string, Rating>;

/**
 * Your scorecards for one title page. A change shows at once and is saved as the whole scorecard of that key, one request at a
 * time per key; a failed save puts the last confirmed scores back. `onChange` mirrors every settled change into the library data.
 * Works unlinked: the server keeps the scores and only sends them to Mnemo when the account is linked.
 */
export function useRatings({ base, accountId, initial, linked, onChange, onStatus, notify }: {
  base: string; accountId: number; initial: Ratings | undefined; linked: boolean;
  onChange: (key: TitleKey, rating: Rating | null) => void; onStatus: (status: MnemoStatus) => void; notify: (text: string) => void;
}) {
  const [map, setMap] = useState<Ratings>(initial ?? {}), mapRef = useRef(map);
  const cb = useRef({ onChange, onStatus, notify }); cb.current = { onChange, onStatus, notify }; // callers pass fresh closures every render; these must not restart effects
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>()), chains = useRef(new Map<string, Promise<unknown>>());
  const versions = useRef(new Map<string, number>()), confirmed = useRef(new Map<string, Scores>()), alive = useRef(true);
  const put = useCallback((key: string, rating: Rating | null) => {
    const next = { ...mapRef.current }; if (rating) next[key] = rating; else delete next[key];
    mapRef.current = next; setMap(next); cb.current.onChange(key as TitleKey, rating);
  }, []);
  useEffect(() => () => { alive.current = false; }, []);
  const pending = (key: string) => timers.current.has(key) || versions.current.has(key);
  const get = useCallback((key: string): Scores => scoresOf(map[key]), [map]);

  const save = useCallback(async (key: TitleKey) => {
    clearTimeout(timers.current.get(key)); timers.current.delete(key);
    const version = versions.current.get(key), scores = scoresOf(mapRef.current[key]);
    const run = (chains.current.get(key) || Promise.resolve()).catch(() => {}).then(() => putRating(base, accountId, key, ratingBody(key, scores)));
    chains.current.set(key, run);
    try {
      const { rating } = await run;
      if (versions.current.get(key) === version) { put(key, rating); confirmed.current.delete(key); }
      else confirmed.current.set(key, scoresOf(rating));
    } catch (error) {
      if (versions.current.get(key) === version) {
        const before = confirmed.current.get(key); confirmed.current.delete(key);
        put(key, before && FIELDS.some(field => before[field] > 0) ? { ...before, updated: mapRef.current[key]?.updated ?? 0 } : null);
        cb.current.notify(error instanceof Error ? error.message : 'Could not save your rating.');
      }
    }
    if (versions.current.get(key) === version) { versions.current.delete(key); chains.current.delete(key); }
  }, [base, accountId, put]);

  /** `wait` debounces a slider being dragged; without it the change is saved now. */
  const change = useCallback((key: TitleKey, field: Field, value: number, wait = 0) => {
    if (!confirmed.current.has(key)) confirmed.current.set(key, scoresOf(mapRef.current[key]));
    const scores = { ...scoresOf(mapRef.current[key]), [field]: roundField(field, value) };
    const next = { ...mapRef.current, [key]: { ...scores, updated: Date.now() } };
    mapRef.current = next; setMap(next);
    versions.current.set(key, (versions.current.get(key) ?? 0) + 1);
    clearTimeout(timers.current.get(key));
    if (wait) timers.current.set(key, setTimeout(() => void save(key), wait)); else void save(key);
  }, [save]);

  // Ask Mnemo for the newest state of one key; an unreachable Mnemo leaves what Matro has.
  const refresh = useCallback(async (key: TitleKey) => {
    if (!linked || pending(key)) return;
    try {
      const { rating, ...status } = await mnemoTitle(base, accountId, key);
      if (!alive.current || pending(key)) return;
      cb.current.onStatus({ enabled: status.enabled, linked: status.linked, name: status.name, lastSync: status.lastSync, webUrl: status.webUrl });
      put(key, rating);
    } catch { /* Offline or Mnemo down: the saved rating stays. */ }
  }, [base, accountId, linked, put]);

  return { get, change, refresh };
}
