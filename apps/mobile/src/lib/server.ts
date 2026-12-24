export * from '../../../../packages/core/client/server';
import { accountChanged, changeProgress as sendProgress, changeProgressMany as sendProgressMany, legacyServer, library as loadLibrary, ServerError, writeWatchState, type Library, type MatroUser, type Preferences, type Progress } from '../../../../packages/core/client/server';
import { mergePreferences, tracksForServer } from '../../../../packages/core/client/track-preferences.js';
import type { Dismissal } from '../../../../packages/core/client/recovery';
import { migrateLegacyScope, offlineAccount, progressRecovery, queuedPicks, recoveryScope, rememberLibrary, rememberPreferences, rememberProgress, settlePicks, withPicks } from './storage';
import { createPendingWrites } from './pending-writes';
import { permanentFailure } from './subtitle-queue';

const writes = createPendingWrites();
export const changeProgress: typeof sendProgress = (...args) => writes.track(sendProgress(...args));
export const changeProgressMany: typeof sendProgressMany = (...args) => writes.track(sendProgressMany(...args));

const updates = new Map<string, Promise<unknown>>(), legacyPreferences = new Map<string, Preferences>();
// What reached the server while a library was loading, one list per load.
const loads = new Set<Parameters<typeof withPicks>[3]>();
/** Track picks go through a queue on the phone: whatever waits there is sent along, and stays until the server has it. */
export function updateWatchOptions(base: string, data: Pick<Library, 'user' | 'preferences' | 'api'>, patch: Pick<Parameters<typeof writeWatchState>[2], 'preferences'>) {
  const { user } = data, scope = recoveryScope(base, user);
  const picking = !!patch.preferences?.tracks, legacy = legacyServer(data);
  const kept = patch.preferences?.tracks !== undefined ? rememberPreferences(base, user, patch.preferences).then(() => true, () => false) : undefined;
  if (patch.preferences && legacy) {
    // An older server replaces preferences whole: send them merged, building on what was sent last until the library reloads.
    const preferences = mergePreferences(legacyPreferences.get(scope) ?? data.preferences, patch.preferences);
    legacyPreferences.set(scope, preferences);
    patch = { ...patch, preferences };
  }
  const update = (updates.get(scope) || Promise.resolve()).catch(() => {}).then(() => kept).then(async queued => {
    const picks = picking && queued ? await queuedPicks(base, user).catch(() => null) : null;
    if (picking && queued && !picks) return {}; // The write before this one already took it along.
    let { preferences } = patch;
    if (picks) preferences = legacy ? mergePreferences(preferences!, { tracks: picks.tracks }) : { ...preferences, tracks: picks.tracks };
    if (preferences?.tracks) preferences = { ...preferences, tracks: tracksForServer(preferences.tracks) };
    try {
      const result = await writeWatchState(base, user.id, { ...patch, preferences });
      if (patch.preferences?.tracks === null) for (const sent of loads) sent.length = 0;
      if (picks) for (const sent of loads) sent.push({ scope: offlineAccount(base, user), tracks: picks.tracks });
      if (picks) await settlePicks(base, user, picks).catch(() => {});
      return result;
    } catch (error) {
      if (picks && permanentFailure(error)) await settlePicks(base, user, picks).catch(() => {});
      throw error;
    }
  });
  updates.set(scope, update);
  return writes.track(update.finally(() => { if (updates.get(scope) === update) updates.delete(scope); }));
}

// Picks that never reached the server, once it has answered with its library: `data` already has them on top.
async function sendWaitingPicks(base: string, data: Library) {
  const picks = await queuedPicks(base, data.user).catch(() => null);
  if (!picks) return;
  let timer: ReturnType<typeof setTimeout>;
  const sent = updateWatchOptions(base, data, { preferences: { tracks: {} } })
    .catch(error => accountChanged(error) ? undefined : settlePicks(base, data.user, picks, true)).catch(() => {});
  // The library does not wait long for a slow answer.
  await Promise.race([sent, new Promise(resolve => { timer = setTimeout(resolve, 5000); })]).finally(() => clearTimeout(timer));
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
  const sent: Parameters<typeof withPicks>[3] = [];
  loads.add(sent);
  try {
    const data = await loadAndSync(base, accountId, sent);
    // Last, as a track can be picked at any point of the load.
    data.preferences = await withPicks(base, data.user, data.preferences, sent).catch(() => data.preferences);
    return data;
  } finally { loads.delete(sent); }
}
async function loadAndSync(base: string, accountId: number | undefined, sent: Parameters<typeof withPicks>[3]) {
  const data = await writes.after(() => loadLibrary(base, accountId)), scope = recoveryScope(base, data.user);
  legacyPreferences.delete(scope);
  await migrateLegacyScope(base, data.user).catch(error => console.warn('Offline account migration failed:', error));
  const cached = await rememberLibrary(base, data, sent).then(() => true, () => false);
  await sendWaitingPicks(base, data);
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
