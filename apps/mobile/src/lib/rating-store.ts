import type { Rating, TitleKey } from '../../../../packages/core/client/server';
import { dirtyBody, FIELDS, roundField, scoresOf, type Field, type Scores } from './mnemo.ts';

type Fields = Partial<Scores>;
type Put = (scope: string, key: TitleKey, body: Partial<Record<Field, number | null>>) => Promise<{ rating: Rating }>;
export type RatingEvent =
  | { type: 'settled'; scope: string; key: TitleKey; rating: Rating | null } // the stored scorecard changed: mirror it into the library data
  | { type: 'changed'; scope: string; key: TitleKey }                        // what the screen shows changed
  | { type: 'failed'; scope: string; key: TitleKey; message: string };
export type ReadToken = { rev: number; read: number };

type Entry = {
  confirmed: Rating | null;           // last scorecard the server stored (or the library's)
  dirty: Fields; sent: Fields;        // edits not sent yet / in the request that is out
  rev: number;                        // bumps on every edit, every settled write and every adopted library value
  reads: number; lastRead: number;    // GET ordering
  timer?: ReturnType<typeof setTimeout>; runs: number; chain: Promise<void>;
};
const has = (fields: Fields) => FIELDS.some(field => fields[field] !== undefined);
const overlay = (confirmed: Rating | null, ...layers: Fields[]): Rating | null => {
  const scores: Scores = scoresOf(confirmed);
  let touched = false;
  for (const layer of layers) for (const field of FIELDS) if (layer[field] !== undefined) { scores[field] = layer[field] as number; touched = true; }
  return touched ? { ...scores, updated: Date.now() } : confirmed;
};

/** Who a scorecard belongs to: the server address and the account on it. */
export const scopeOf = (base: string, accountId: number) => `${base}\n${accountId}`;
export const unscope = (scope: string) => { const cut = scope.lastIndexOf('\n'); return { base: scope.slice(0, cut), accountId: Number(scope.slice(cut + 1)) }; };

/**
 * Scorecards being edited, kept outside any screen so a save that is out (or waiting on its debounce) survives the title page
 * closing and reopening: one queue per account and key, sending only the fields that changed (the server merges a partial scorecard).
 * A key is idle when nothing is waiting or in flight; only an idle key takes values from the server or the library, and only when no
 * edit or write has finished since the value was asked for (`rev`).
 */
export function createRatingStore(put: Put, timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout }) {
  const entries = new Map<string, Entry>(), listeners = new Set<(event: RatingEvent) => void>();
  const id = (scope: string, key: string) => `${scope}\n${key}`;
  const emit = (event: RatingEvent) => listeners.forEach(listener => listener(event));
  const entry = (scope: string, key: string, fallback?: Rating | null) => {
    let e = entries.get(id(scope, key));
    if (!e) { e = { confirmed: fallback ?? null, dirty: {}, sent: {}, rev: 0, reads: 0, lastRead: 0, runs: 0, chain: Promise.resolve() }; entries.set(id(scope, key), e); }
    return e;
  };
  const idle = (e: Entry) => !e.timer && !e.runs && !has(e.dirty) && !has(e.sent);

  /** What the screen shows for a key: the stored scorecard with the edits not yet stored on top. `fallback` is the library's value for a key never touched. */
  const read = (scope: string, key: string, fallback?: Rating | null): Rating | null => {
    const e = entries.get(id(scope, key));
    return e ? overlay(e.confirmed, e.sent, e.dirty) : fallback ?? null;
  };

  const send = async (scope: string, key: TitleKey, e: Entry) => {
    if (entries.get(id(scope, key)) !== e || !has(e.dirty)) return;
    const body = dirtyBody(key, e.dirty);
    if (!Object.keys(body).length) { e.dirty = {}; return; }
    e.sent = e.dirty; e.dirty = {};
    try {
      const { rating } = await put(scope, key, body);
      if (entries.get(id(scope, key)) !== e) return;
      e.confirmed = rating; e.sent = {}; e.rev++;
      // With newer edits still waiting the library keeps the old value; the next settle mirrors the merged one.
      emit(has(e.dirty) ? { type: 'changed', scope, key } : { type: 'settled', scope, key, rating });
    } catch (error) {
      if (entries.get(id(scope, key)) !== e) return;
      e.sent = {}; e.rev++;
      emit({ type: 'changed', scope, key });
      emit({ type: 'failed', scope, key, message: error instanceof Error ? error.message : 'Could not save your rating.' });
    }
  };

  /** Saves what is waiting now, after any request already out for this key. Resolves when that save has settled. */
  const flush = (scope: string, key: TitleKey): Promise<void> => {
    const e = entries.get(id(scope, key));
    if (!e) return Promise.resolve();
    if (e.timer) { timers.clear(e.timer); e.timer = undefined; }
    // With nothing out the request starts right now; otherwise it follows the one that is.
    const run = e.runs++ ? e.chain.then(() => send(scope, key, e)) : send(scope, key, e);
    e.chain = run.finally(() => { e.runs--; });
    return e.chain;
  };

  return {
    read,
    /** One field changed. `wait` debounces a slider being dragged; without it the save starts now. `fallback`: the library's scorecard for a first edit. */
    change(scope: string, key: TitleKey, field: Field, value: number, wait = 0, fallback?: Rating | null) {
      const e = entry(scope, key, fallback);
      e.dirty = { ...e.dirty, [field]: roundField(field, value) }; e.rev++;
      emit({ type: 'changed', scope, key });
      if (e.timer) { timers.clear(e.timer); e.timer = undefined; }
      if (wait) e.timer = timers.set(() => { e.timer = undefined; void flush(scope, key); }, wait);
      else void flush(scope, key);
    },
    flush,
    /** Before asking the server for a key's newest state: null while an edit is waiting or out (the answer would be older than what is shown). */
    begin(scope: string, key: TitleKey, fallback?: Rating | null): ReadToken | null {
      const e = entry(scope, key, fallback);
      return idle(e) ? { rev: e.rev, read: ++e.reads } : null;
    },
    /** The answer to `begin`. Dropped when an edit started, a write finished or a later answer already arrived since. */
    receive(scope: string, key: TitleKey, token: ReadToken, rating: Rating | null): boolean {
      const e = entries.get(id(scope, key));
      if (!e || !idle(e) || e.rev !== token.rev || token.read <= e.lastRead) return false;
      e.lastRead = token.read; e.confirmed = rating;
      emit({ type: 'settled', scope, key, rating });
      return true;
    },
    /** The library was reloaded: an idle key takes the library's scorecard when that one is newer than what the store has. */
    adopt(scope: string, ratings: Record<string, Rating> | undefined) {
      if (!ratings) return;
      for (const [full, e] of entries) {
        if (!full.startsWith(scope + '\n') || !idle(e)) continue;
        const key = full.slice(scope.length + 1) as TitleKey, library = ratings[key];
        if (!library || (library.updated ?? 0) <= (e.confirmed?.updated ?? 0)) continue;
        e.confirmed = library; e.rev++;
        emit({ type: 'changed', scope, key });
      }
    },
    subscribe(listener: (event: RatingEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** Sign-out or a server switch: forget everything, including saves that have not been sent. */
    clear() { for (const e of entries.values()) if (e.timer) timers.clear(e.timer); entries.clear(); },
  };
}
