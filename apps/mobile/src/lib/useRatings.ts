import { useCallback, useEffect, useReducer, useRef } from 'react';
import { mnemoTitle, putRating, type MnemoStatus, type Rating, type TitleKey } from './server';
import { scoresOf, type Field, type Scores } from './mnemo';
import { createRatingStore, scopeOf, unscope } from './rating-store';

/** One save queue per account and key for the whole app: it outlives the title page, so closing and reopening mid-save cannot start a second queue. */
export const ratingStore = createRatingStore((scope, key, body) => { const { base, accountId } = unscope(scope); return putRating(base, accountId, key, body); });

/**
 * Your scorecards for one title page. A change shows at once and is saved by the app-wide `ratingStore` (only the fields you changed,
 * one request at a time per key); a failed save puts the last confirmed scores back. `onChange` mirrors every settled change into the library data.
 * Works unlinked: the server keeps the scores and only sends them to Mnemo when the account is linked.
 */
export function useRatings({ base, accountId, initial, linked, onChange, onStatus, notify }: {
  base: string; accountId: number; initial: Record<string, Rating> | undefined; linked: boolean;
  onChange: (key: TitleKey, rating: Rating | null) => void; onStatus: (status: MnemoStatus) => void; notify: (text: string) => void;
}) {
  const scope = scopeOf(base, accountId), [version, bump] = useReducer((n: number) => n + 1, 0), alive = useRef(true);
  const cb = useRef({ onChange, onStatus, notify }); cb.current = { onChange, onStatus, notify }; // callers pass fresh closures every render; these must not restart effects
  const initialRef = useRef(initial); initialRef.current = initial;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => ratingStore.subscribe(event => {
    if (event.scope !== scope) return;
    bump();
    if (event.type === 'settled') cb.current.onChange(event.key, event.rating);
    else if (event.type === 'failed') cb.current.notify(event.message);
  }), [scope]);
  // A reloaded library may be newer than what the store kept while this page was closed.
  useEffect(() => { ratingStore.adopt(scope, initial); }, [scope, initial]);
  const get = useCallback((key: string): Scores => scoresOf(ratingStore.read(scope, key, initial?.[key])), [scope, initial, version]);

  /** `wait` debounces a slider being dragged; without it the change is saved now. */
  const change = useCallback((key: TitleKey, field: Field, value: number, wait = 0) => ratingStore.change(scope, key, field, value, wait, initialRef.current?.[key]), [scope]);

  // Ask Mnemo for the newest state of one key; an unreachable Mnemo leaves what Matro has.
  const refresh = useCallback(async (key: TitleKey) => {
    if (!linked) return;
    const token = ratingStore.begin(scope, key, initialRef.current?.[key]);
    if (!token) return;
    try {
      const { rating, ...status } = await mnemoTitle(base, accountId, key);
      if (alive.current) cb.current.onStatus({ enabled: status.enabled, linked: status.linked, name: status.name, lastSync: status.lastSync, webUrl: status.webUrl });
      ratingStore.receive(scope, key, token, rating);
    } catch { /* Offline or Mnemo down: the saved rating stays. */ }
  }, [base, accountId, scope, linked]);

  return { get, change, refresh };
}
