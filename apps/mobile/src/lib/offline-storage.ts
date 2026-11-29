import type { MatroUser } from '../../../../packages/core/client/server';

// 0.7.12 and older wrote this scope. A server that sends no account key is one of those versions, so keep using it.
const unkeyedScope = (base: string, user: MatroUser) => `${base}:account:${user.id}:${user.username}`;
export const recoveryScope = (base: string, user: MatroUser) => user.accountKey ? `${base}:account-v2:${user.accountKey}` : unkeyedScope(base, user);
export const offlineAccount = (base: string, user: MatroUser) => encodeURIComponent(recoveryScope(base, user));
export const activeOfflineAccountKey = (base: string) => `matro:offline:active:${encodeURIComponent(base)}`;
export const offlineLibraryKey = (scope: string) => `matro:offline:library:${scope}`;
export const offlineMediaPrefix = (scope: string) => `matro:offline:media:${scope}:`;
export const wifiOnlyKey = (scope: string) => `matro:offline:wifi-only:${scope}`;
/** Saves the dock's Saved badge counts: running jobs plus records still waiting or stopped by an error. Paused saves are left out. */
export const savesNeedingAttention = (records: { id: string; complete: boolean; paused?: boolean; error?: string }[], jobs: { id: string }[]) =>
  new Set([...records.filter(record => !record.complete && (!record.paused || !!record.error)).map(record => record.id), ...jobs.map(job => job.id)]).size;

type ScopeStorage = {
  getAllKeys: () => Promise<readonly string[]>;
  multiGet: (keys: string[]) => Promise<readonly (readonly [string, string | null])[]>;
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

/** Moves earlier saves into the current scope. Files stay where they are, and a record whose id already exists in the destination is left in place. */
export async function migrateOfflineAccount(storage: ScopeStorage, base: string, user: MatroUser) {
  const to = offlineAccount(base, user), active = activeOfflineAccountKey(base), sources = earlierScopes(base, user);
  if (!sources.length) return;
  const targets = new Map<string, string>(), keys = await storage.getAllKeys();
  for (const from of sources) {
    const exact = new Map([
      [offlineLibraryKey(from), offlineLibraryKey(to)],
      [`matro:recovery:v2:${from}`, `matro:recovery:v2:${to}`],
      [`matro:offline:smart:${from}`, `matro:offline:smart:${to}`],
      [wifiOnlyKey(from), wifiOnlyKey(to)],
    ]);
    const prefixes = [[offlineMediaPrefix(from), offlineMediaPrefix(to)], [`matro:recovery:v1:${from}:`, `matro:recovery:v1:${to}:`]];
    for (const key of keys) {
      const target = exact.get(key) ?? prefixes.flatMap(([old, next]) => key.startsWith(old) ? [next + key.slice(old.length)] : [])[0];
      if (target) targets.set(key, target);
    }
  }
  const values = new Map(await storage.multiGet([active, ...new Set([...targets.keys(), ...targets.values()])]));
  const copies: [string, string][] = [], moved: string[] = [];
  for (const [key, target] of targets) {
    const value = values.get(key);
    if (value == null) continue;
    const copy = key.startsWith(offlineLibraryKey('')) ? JSON.stringify({ ...JSON.parse(value), user }) : value;
    const existing = values.get(target);
    if (existing === copy) moved.push(key); // An interrupted earlier run already copied it.
    if (existing != null) continue;
    copies.push([target, copy]);
    values.set(target, copy);
    moved.push(key);
  }
  if (sources.includes(values.get(active) ?? '')) copies.push([active, to]);
  if (copies.length) await storage.multiSet(copies);
  if (moved.length) await storage.multiRemove(moved);
}
