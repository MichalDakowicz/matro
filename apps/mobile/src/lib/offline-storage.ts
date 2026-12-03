import type { MatroUser } from '../../../../packages/core/client/server';
import type { SmartRule } from '../../../../packages/core/client/smart-plan.js';

// 0.7.12 and older wrote this scope. A server that sends no account key is one of those versions, so keep using it.
const unkeyedScope = (base: string, user: MatroUser) => `${base}:account:${user.id}:${user.username}`;
export const recoveryScope = (base: string, user: MatroUser) => user.accountKey ? `${base}:account-v2:${user.accountKey}` : unkeyedScope(base, user);
export const offlineAccount = (base: string, user: MatroUser) => encodeURIComponent(recoveryScope(base, user));
export const activeOfflineAccountKey = (base: string) => `matro:offline:active:${encodeURIComponent(base)}`;
export const offlineLibraryKey = (scope: string) => `matro:offline:library:${scope}`;
export const offlineMediaPrefix = (scope: string) => `matro:offline:media:${scope}:`;
export const wifiOnlyKey = (scope: string) => `matro:offline:wifi-only:${scope}`;
export const smartKey = (scope: string) => `matro:offline:smart:${scope}`;
/** Set when Save is pressed on a row that can't be read, so the row counts as a manual save once it reads again. */
export const offlineKeepKey = (scope: string, id: string) => `matro:offline:keep:${scope}:${id}`;
/** Saves the dock's Saved badge counts: running jobs plus records still waiting or stopped by an error. Paused saves are left out. */
type DownloadStatus = { id: string; complete: boolean; paused?: boolean; error?: string };
export const savesNeedingAttention = (records: (DownloadStatus & { replacement?: DownloadStatus })[], jobs: { id: string }[]) =>
  new Set([...records.map(record => record.replacement ?? record)
    .filter(record => !record.complete && (!record.paused || !!record.error)).map(record => record.id), ...jobs.map(job => job.id)]).size;

// Android cannot read a row over its 2 MB CursorWindow, and 0.8.0 kept every caption inline.
export const oversizedRow = (error: unknown) => /too big|CursorWindow|Row too big/i.test(String(error));

type SmartRow = { rules?: Record<string, SmartRule>; capBytes?: number | null; skipped?: Record<string, string> };
/**
 * The smart rules and the skip list share one row, so every read and edit of it takes its turn and none overwrites another.
 * A damaged row counts as empty.
 */
export function editSmart(storage: { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<unknown> }, scope: string, edit?: (row: SmartRow) => object) {
  return serializeOfflineWrites(async () => {
    const raw = await storage.getItem(smartKey(scope));
    let row: SmartRow = {};
    try { row = JSON.parse(raw || '{}') ?? {}; } catch { /* Damaged. */ }
    if (edit) await storage.setItem(smartKey(scope), JSON.stringify(edit(row)));
    return row;
  });
}

type ScopeStorage = {
  getAllKeys: () => Promise<readonly string[]>;
  getItem: (key: string) => Promise<string | null>;
  multiSet: (entries: [string, string][]) => Promise<unknown>;
  multiRemove: (keys: string[]) => Promise<unknown>;
};

/** Earlier scopes whose records belong to this account, in priority order. */
function earlierScopes(base: string, user: MatroUser) {
  // Builds before this fix wrote unkeyed accounts under account-v2:legacy.
  const testBuild = encodeURIComponent(`${base}:account-v2:legacy:${user.id}:${user.username}`);
  if (!user.accountKey) return [testBuild];
  // Only the server can tell that a keyed account is the same one an unkeyed scope belonged to.
  return user.legacyScope ? [encodeURIComponent(unkeyedScope(base, user)), testBuild] : [];
}
/** This account's scope and the earlier scopes migrated into it: the only folders its saved videos can sit in. */
export const offlineScopes = (base: string, user: MatroUser) => [offlineAccount(base, user), ...earlierScopes(base, user)];

const UNREADABLE = Symbol('unreadable');
let offlineWrites = Promise.resolve();
/** Orders account migration and replacement commits so a copied row cannot point at a deleted video. */
export function serializeOfflineWrites<T>(write: () => Promise<T>) {
  const next = offlineWrites.then(write);
  offlineWrites = next.then(() => {}, () => {});
  return next;
}
/**
 * Moves earlier saves into the current scope. Files stay where they are, and a record whose id already exists in the destination is left in place.
 * Rows are read one at a time, so one oversized row can't fail the rest; a row neither reader can read is never moved, removed or written over.
 */
export function migrateOfflineAccount(storage: ScopeStorage, base: string, user: MatroUser, readOversized?: (key: string) => Promise<string | null>) {
  return serializeOfflineWrites(() => migrateAccount(storage, base, user, readOversized));
}
async function migrateAccount(storage: ScopeStorage, base: string, user: MatroUser, readOversized?: (key: string) => Promise<string | null>) {
  const to = offlineAccount(base, user), active = activeOfflineAccountKey(base), sources = earlierScopes(base, user);
  if (!sources.length) return;
  const targets = new Map<string, string>(), keys = await storage.getAllKeys(), stored = new Set(keys);
  // A row's keep key moves with that row, so it never strands where no row reads it.
  const keeps = new Map<string, [string, string]>();
  for (const from of sources) {
    const exact = new Map([
      [offlineLibraryKey(from), offlineLibraryKey(to)],
      [`matro:recovery:v2:${from}`, `matro:recovery:v2:${to}`],
      [smartKey(from), smartKey(to)],
      [wifiOnlyKey(from), wifiOnlyKey(to)],
    ]);
    const prefixes = [[offlineMediaPrefix(from), offlineMediaPrefix(to)], [`matro:recovery:v1:${from}:`, `matro:recovery:v1:${to}:`]];
    for (const key of keys) {
      const target = exact.get(key) ?? prefixes.flatMap(([old, next]) => key.startsWith(old) ? [next + key.slice(old.length)] : [])[0];
      if (target) targets.set(key, target);
      const id = target && key.startsWith(offlineMediaPrefix(from)) ? key.slice(offlineMediaPrefix(from).length) : undefined;
      if (id !== undefined && stored.has(offlineKeepKey(from, id))) keeps.set(key, [offlineKeepKey(from, id), offlineKeepKey(to, id)]);
    }
  }
  const values = new Map<string, string | null | typeof UNREADABLE>();
  for (const key of new Set([active, ...targets.keys(), ...targets.values()])) {
    values.set(key, await storage.getItem(key).catch(async error => {
      if (!oversizedRow(error)) throw error;
      return await readOversized?.(key).catch(() => null) ?? UNREADABLE;
    }));
  }
  const copies: [string, string][] = [], moved: string[] = [];
  for (const [key, target] of targets) {
    const value = values.get(key);
    if (value == null || value === UNREADABLE) continue;
    const copy = key.startsWith(offlineLibraryKey('')) ? JSON.stringify({ ...JSON.parse(value), user }) : value;
    const existing = values.get(target);
    if (existing != null && existing !== copy) continue;
    if (existing == null) { copies.push([target, copy]); values.set(target, copy); } // Else an interrupted earlier run already copied it.
    moved.push(key);
    const keep = keeps.get(key);
    if (keep) { copies.push([keep[1], '1']); moved.push(keep[0]); }
  }
  const current = values.get(active);
  if (typeof current === 'string' && sources.includes(current)) copies.push([active, to]);
  if (copies.length) await storage.multiSet(copies);
  if (moved.length) await storage.multiRemove(moved);
}
