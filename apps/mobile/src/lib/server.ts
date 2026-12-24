export * from '../../../../packages/core/client/server';
import { accountChanged, changeProgress as sendProgress, changeProgressMany as sendProgressMany, legacyServer, library as loadLibrary, ServerError, writeWatchState, type Library, type MatroUser, type Preferences, type Progress } from '../../../../packages/core/client/server';
import { mergePreferences } from '../../../../packages/core/client/track-preferences.js';
import type { Dismissal } from '../../../../packages/core/client/recovery';
import { migrateLegacyScope, progressRecovery, recoveryScope, rememberLibrary, rememberPreferences, rememberProgress } from './storage';
import { createPendingWrites } from './pending-writes';

const writes = createPendingWrites();
export const changeProgress: typeof sendProgress = (...args) => writes.track(sendProgress(...args));
export const changeProgressMany: typeof sendProgressMany = (...args) => writes.track(sendProgressMany(...args));

const updates = new Map<string, Promise<unknown>>(), legacyPreferences = new Map<string, Preferences>();
// A queued upload's temporary negative index means nothing to the server; for it the title has no added subtitle yet.
const forServer = <T extends Pick<Parameters<typeof writeWatchState>[2], 'preferences'>>(patch: T): T => {
  const tracks = patch.preferences?.tracks;
  if (!tracks) return patch;
  return { ...patch, preferences: { ...patch.preferences, tracks: Object.fromEntries(Object.entries(tracks).map(([key, choice]) => [key, !choice.added ? choice
    : { ...choice, added: Object.fromEntries(Object.entries(choice.added).map(([id, ref]) => [id, typeof ref === 'number' && ref < 0 ? null : ref])) }])) } };
};
export function updateWatchOptions(base: string, data: Pick<Library, 'user' | 'preferences' | 'api'>, patch: Pick<Parameters<typeof writeWatchState>[2], 'preferences'>) {
  const { user } = data, scope = recoveryScope(base, user);
  const kept = patch.preferences?.tracks !== undefined ? rememberPreferences(base, user, patch.preferences).catch(() => {}) : undefined;
  if (patch.preferences && legacyServer(data)) {
    // An older server replaces preferences whole: send them merged, building on what was sent last until the library reloads.
    const preferences = mergePreferences(legacyPreferences.get(scope) ?? data.preferences, patch.preferences);
    legacyPreferences.set(scope, preferences);
    patch = { ...patch, preferences };
  }
  const update = (updates.get(scope) || Promise.resolve()).catch(() => {}).then(() => kept).then(() => writeWatchState(base, user.id, forServer(patch)));
  updates.set(scope, update);
  return writes.track(update.finally(() => { if (updates.get(scope) === update) updates.delete(scope); }));
}

async function syncProgress(base: string, user: MatroUser, progress: Record<string, Progress>) {
  // An older server answers without the merged entries; it keeps the newer checkpoint, so take what was sent as saved.
  const confirmed = (await writes.track(writeWatchState(base, user.id, { progress }))).progress ?? progress;
  await rememberProgress(base, user, confirmed);
  await progressRecovery.confirm(recoveryScope(base, user), progress, confirmed);
  return confirmed;
}
export const saveProgress = (base: string, id: string, entry: Progress, user: MatroUser) => syncProgress(base, user, { [id]: entry });

export async function syncDismissal(base: string, user: MatroUser, dismissal: Dismissal) {
  const { progress } = await changeProgress(base, user.id, dismissal.id, { dismiss: true, dismissedAt: dismissal.at });
  await rememberProgress(base, user, progress);
  await progressRecovery.confirm(recoveryScope(base, user), {}, progress, dismissal);
  return progress;
}

export async function library(base: string, accountId?: number) {
  const data = await writes.after(() => loadLibrary(base, accountId)), scope = recoveryScope(base, data.user);
  legacyPreferences.delete(scope);
  await migrateLegacyScope(base, data.user).catch(error => console.warn('Offline account migration failed:', error));
  const cached = await rememberLibrary(base, data).then(() => true, () => false);
  const initial = await progressRecovery.snapshot(scope, data.items, data.progress, cached).catch(() => null);
  if (!initial) return data;
  const { pending } = initial;
  if (!Object.keys(pending.progress).length && !Object.keys(pending.dismissals).length) return { ...data, progress: initial.progress };
  try {
    if (Object.keys(pending.progress).length) {
      const confirmed = await syncProgress(base, data.user, pending.progress);
      Object.assign(data.progress, confirmed);
    }
    for (const dismissal of Object.values(pending.dismissals)) {
      try { Object.assign(data.progress, await syncDismissal(base, data.user, dismissal)); }
      catch (error) { if (!(error instanceof ServerError && error.status === 404)) throw error; }
    }
  } catch (error) { if (accountChanged(error)) throw error; }
  const recovered = await progressRecovery.snapshot(scope, data.items, data.progress).catch(() => null);
  return recovered ? { ...data, progress: recovered.progress } : data;
}
