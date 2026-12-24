import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { qualityPreference } from '../../../../packages/core/client/quality.js';
import { failedPicks, mergePreferences, queuePicks } from '../../../../packages/core/client/track-preferences.js';
import { createProgressRecovery } from '../../../../packages/core/client/recovery';
import type { Library, MatroUser, Preferences, Progress, TrackPreference } from '../../../../packages/core/client/server';
import { activeOfflineAccountKey as active, migrateOfflineAccount, offlineAccount, offlineLibraryKey as libraryKey } from './offline-storage';
export { offlineAccount, recoveryScope } from './offline-storage';
import { forgetFromHistory, rememberServer } from './server-history';

const KEY = 'matro.server';

export const loadServer = (): Promise<string | null> => AsyncStorage.getItem(KEY).catch(() => null);
export const saveServer = (base: string) => AsyncStorage.setItem(KEY, base).catch(() => {});
const HISTORY = 'matro.servers';
export const loadServerHistory = async (): Promise<string[]> => {
  try { const list = JSON.parse(await AsyncStorage.getItem(HISTORY) || '[]'); return Array.isArray(list) ? list.filter(entry => typeof entry === 'string') : []; } catch { return []; }
};
export const addServerToHistory = async (base: string) => AsyncStorage.setItem(HISTORY, JSON.stringify(rememberServer(await loadServerHistory(), base))).catch(() => {});
export const removeServerFromHistory = async (base: string) => AsyncStorage.setItem(HISTORY, JSON.stringify(forgetFromHistory(await loadServerHistory(), base))).catch(() => {});
export const forgetServer = () => AsyncStorage.removeItem(KEY).catch(() => {});
// Stream quality is a per-device choice (a phone and a TV on the same account want different tiers).
export const loadQuality = (): Promise<string> => AsyncStorage.getItem('matro.quality').then(qualityPreference, () => 'auto');
export const saveQuality = (quality: string) => AsyncStorage.setItem('matro.quality', quality).catch(() => {});
// On a metered network (mobile data) a stream starts at this quality instead; Wi-Fi keeps the choice above.
export const loadMobileQuality = (): Promise<string | null> => AsyncStorage.getItem('matro.quality.mobile').catch(() => null);
export const saveMobileQuality = (quality: string) => AsyncStorage.setItem('matro.quality.mobile', quality).catch(() => {});
// Play an MKV the server marks direct-playable as stored instead of through a transcode. On unless the user turns it off.
export const loadMkvDirect = (): Promise<boolean> => AsyncStorage.getItem('matro.mkvDirect').then(value => value !== 'off', () => true);
export const saveMkvDirect = (on: boolean) => AsyncStorage.setItem('matro.mkvDirect', on ? 'on' : 'off').catch(() => {});
export const progressRecovery = createProgressRecovery(AsyncStorage);
export async function readStored<T>(key: string): Promise<T | null> {
  const raw = await AsyncStorage.getItem(key);
  try { return raw ? JSON.parse(raw) as T : null; } catch { return null; }
}
let cacheWrites = Promise.resolve();
function writeCache(task: () => Promise<void>) {
  cacheWrites = cacheWrites.catch(() => {}).then(task);
  return cacheWrites;
}
const rowReader = requireOptionalNativeModule<{ readStorageRow(key: string): Promise<string | null> }>('MatroKeepAlive');
export const migrateLegacyScope = (base: string, user: MatroUser) =>
  writeCache(() => migrateOfflineAccount(AsyncStorage, base, user, key => rowReader?.readStorageRow(key) ?? Promise.resolve(null)));
// Track picks the server has not confirmed yet. Every library it sends gets them again until it has.
type Picks = { tracks: Record<string, TrackPreference>; revision: string; failed: number };
const picksKey = (scope: string) => `matro:track-picks:${scope}`;
export async function queuedPicks(base: string, user: MatroUser) {
  await cacheWrites.catch(() => {});
  return readStored<Picks>(picksKey(offlineAccount(base, user)));
}
/** The server took or refused what was sent; `failed`: it did neither. A pick made in the meantime keeps the row. */
export const settlePicks = (base: string, user: MatroUser, sent: Picks, failed = false) => writeCache(async () => {
  const key = picksKey(offlineAccount(base, user));
  if ((await readStored<Picks>(key))?.revision !== sent.revision) return;
  const keep = failed ? failedPicks(sent) : null;
  if (keep) await AsyncStorage.setItem(key, JSON.stringify(keep)); else await AsyncStorage.removeItem(key);
});
// Subtitles added here whose upload is still waiting, by item ID: the server cannot know these choices, so every
// library it sends gets them again until the upload has its id or another track is picked there.
type Waiting = Record<string, { title: string; ref: number }>;
const waitingKey = (scope: string) => `matro:waiting-subtitle-choices:${scope}`;
const waiting = async (scope: string) => await readStored<Waiting>(waitingKey(scope)) ?? {};
const storeWaiting = (scope: string, rows: Waiting) => AsyncStorage.setItem(waitingKey(scope), JSON.stringify(rows));
const withAdded = (preferences: Preferences, title: string, itemId: string, ref: number): Preferences =>
  mergePreferences(preferences, { tracks: { [title]: { added: { [itemId]: ref } } } });
async function editCached(scope: string, edit: (preferences: Preferences) => Preferences) {
  const cached = await readStored<Library>(libraryKey(scope));
  if (cached) await AsyncStorage.setItem(libraryKey(scope), JSON.stringify({ ...cached, preferences: edit(cached.preferences) }));
}

/** `sent`: picks that reached the server while it was answering, so its answer may not have them. */
type Sent = { scope: string; tracks: Record<string, TrackPreference> }[];
async function overlay(scope: string, preferences: Preferences, sent: Sent): Promise<Preferences> {
  const picks = await readStored<Picks>(picksKey(scope));
  for (const { tracks } of [...sent.filter(entry => entry.scope === scope), ...picks ? [picks] : []]) preferences = mergePreferences(preferences, { tracks });
  for (const [itemId, { title, ref }] of Object.entries(await waiting(scope))) preferences = withAdded(preferences, title, itemId, ref);
  return preferences;
}
/** The preferences with every pick made on this phone that the server's answer can be missing. */
export async function withPicks(base: string, user: MatroUser, preferences: Preferences, sent: Sent) {
  await cacheWrites.catch(() => {});
  return overlay(offlineAccount(base, user), preferences, sent);
}
export const rememberLibrary = (base: string, data: Library, sent: Sent = []) => writeCache(async () => {
  const scope = offlineAccount(base, data.user);
  data.preferences = await overlay(scope, data.preferences, sent);
  await AsyncStorage.setItem(libraryKey(scope), JSON.stringify(data));
  await AsyncStorage.setItem(active(base), scope);
});
/** A track choice is queued for the server and reaches the saved library at once, so it holds when the server is gone. */
export const rememberPreferences = (base: string, user: MatroUser, patch: Preferences | { tracks: null }) => writeCache(async () => {
  const scope = offlineAccount(base, user), rows = await waiting(scope), tracks = patch.tracks;
  // First, so that being killed further down loses nothing.
  if (tracks === null) await AsyncStorage.removeItem(picksKey(scope));
  else if (Object.keys(tracks ?? {}).length) await AsyncStorage.setItem(picksKey(scope), JSON.stringify(queuePicks(await readStored<Picks>(picksKey(scope)), tracks!)));
  // Another pick on a title ends the wait for what was added to it.
  for (const [itemId, row] of Object.entries(rows)) {
    if (tracks === null || Object.values(tracks ?? {}).some(choice => choice.added && itemId in choice.added && choice.added[itemId] !== row.ref)) delete rows[itemId];
  }
  await storeWaiting(scope, rows);
  await editCached(scope, preferences => mergePreferences(preferences, patch));
});
export const waitForUpload = (base: string, user: MatroUser, itemId: string, title: string, ref: number) => writeCache(async () => {
  const scope = offlineAccount(base, user);
  await storeWaiting(scope, { ...await waiting(scope), [itemId]: { title, ref } });
  await editCached(scope, preferences => withAdded(preferences, title, itemId, ref));
});
/** The file was given up: its choice goes, and the server's next library decides again. */
export const stopWaiting = (base: string, user: MatroUser, itemId: string, title: string) => writeCache(async () => {
  const scope = offlineAccount(base, user), { [itemId]: _, ...rest } = await waiting(scope);
  await storeWaiting(scope, rest);
  await editCached(scope, preferences => mergePreferences(preferences, { tracks: { [title]: { added: { [itemId]: null } } } }));
});
/** The show entry still waiting for this upload, if nothing else was picked meanwhile. */
export async function waitingTitle(base: string, user: MatroUser, itemId: string, ref: number) {
  await cacheWrites.catch(() => {});
  const row = (await waiting(offlineAccount(base, user)))[itemId];
  return row?.ref === ref ? row.title : undefined;
}
export const rememberProgress = (base: string, user: MatroUser, progress: Record<string, Progress>) => writeCache(async () => {
  if (!Object.keys(progress).length) return;
  const key = libraryKey(offlineAccount(base, user)), cached = await readStored<Library>(key);
  if (!cached) return;
  for (const [id, entry] of Object.entries(progress)) if ((cached.progress[id]?.updated || 0) <= entry.updated) cached.progress[id] = entry;
  await AsyncStorage.setItem(key, JSON.stringify(cached));
});
export const forgetOfflineAccount = (base: string) => writeCache(() => AsyncStorage.removeItem(active(base)));
export async function cachedLibrary(base: string) {
  await cacheWrites.catch(() => {});
  const scope = await AsyncStorage.getItem(active(base));
  const data = scope ? await readStored<Library>(libraryKey(scope)) : null;
  return data && scope === offlineAccount(base, data.user) ? data : null;
}

const RECENT = 'matro.recent-searches';
export const loadRecents = async (): Promise<string[]> => {
  try { const list = JSON.parse((await AsyncStorage.getItem(RECENT)) || '[]'); return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === 'string').slice(0, 6) : []; }
  catch { return []; }
};
export const saveRecents = (list: string[]) => AsyncStorage.setItem(RECENT, JSON.stringify(list.slice(0, 6))).catch(() => {});
