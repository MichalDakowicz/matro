import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { isSmartBatch } from '../../../../packages/core/client/smart-plan.js';
import { Directory, File, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { inspect, mediaHeaders, request, type Info, type Item, type Library, type MatroUser } from './server';
import { cachedLibrary, progressRecovery, recoveryScope } from './storage';
export { forgetOfflineAccount } from './storage';
import { offlineAccount as account, offlineKeepKey as keepKey, offlineMediaPrefix as prefix, offlineScopes, oversizedRow as oversized, smartKey, wifiOnlyKey } from './offline-storage';
import { holdService, offlineNotice, watchServiceTimeout } from './offline-notifications';
import { WIFI_WAIT, onUnmeteredWifi, watchWifi } from './offline-network';

import {
  CHUNK, DOWNLOAD_SLOTS, PREFETCH_PIECES, RETRY_DELAY_MS, RetryableDownloadError, chunkRange,
  fetchPiece, isTextCaption, keptAudio, offlinePath, optionalCaption, prepareDownload, retrying, withChoice,
} from '../../../../packages/core/client/offline-rules.js';
const recordKey = (scope: string, id: string) => prefix(scope) + id;
const decode = <T>(raw: string | null): T | null => {
  try { return raw ? JSON.parse(raw) as T : null; } catch { return null; }
};

/** `info` in the row is cut down for 0.8.0 to read; `sidecar` saves keep the full info and each caption in files next to the video. */
type Media = { uri: string; version: string; info: Info; text: Record<string, string>; sidecar?: boolean };
export type OfflineChoice = { audio: number | null; burn: number | null; quality: string };
type RecordState = {
  id: string; title: string; size: number; have: number; complete: boolean; paused?: boolean;
  choice?: OfflineChoice;
  state?: 'queued' | 'preparing' | 'downloading'; prepared?: number; progressAt?: number; error?: string; retryAt?: number;
  /** Saves started together share a batch, so the whole group can be paused, resumed or cancelled. */
  batch?: string; batchLabel?: string;
  /** The batch whose save created the file at `uri`. Cancelling a batch deletes only files it created, never an older video. */
  fileBatch?: string;
  /** A smart save whose prepared size would pass the storage cap. It waits, paused, until smart saves find room for it. */
  capped?: boolean;
  /** Stands in, in memory only, for a row neither reader could read. It is listed read-only and never written, resumed or batched. */
  unreadable?: boolean;
};
export type OfflineRecord = RecordState & Partial<Media>;
export type SavedMedia = RecordState & Media;
type OfflineJob = {
  id: string; title: string; have: number; size: number; prepared: number | null; controller: AbortController;
  task: Promise<void>; wifiInterrupted?: boolean; dismissNotice(): void; makeManual(batch?: Batch): Promise<void>;
};
class DiskFullError extends Error {
  constructor() { super('Not enough storage to save this title. Free up space, then resume.'); }
}
const diskFull = (error: unknown) => /ENOSPC|no space left on device|not enough (?:disk )?(?:space|storage)|out of (?:disk )?space/i.test(String(error));

// Track metadata and captions live next to the video: a row holding every track outgrew AsyncStorage's 2 MB row and 6 MB database limits.
const infoFile = (uri: string) => new File(uri + '.info.json');
const captionFile = (uri: string, index: number | string) => new File(`${uri}.caption-${index}.vtt`);
const CAPTION_BUDGET = 2 * 1024 * 1024; // Disk room set aside per caption track.
/** Writes beside the target, then moves over it, so a kill or a full disk never leaves a half-written file under the real name. */
function writeWhole(target: File, content: string) {
  const temp = new File(target.uri + '.tmp');
  temp.write(content);
  temp.moveSync(target, { overwrite: true });
}
/** Reads a file written by writeWhole. A kill between the overwrite's delete and its rename leaves only the `.tmp`, so that counts too. */
async function readWhole(target: File, valid: (content: string) => boolean) {
  for (const file of [target, new File(target.uri + '.tmp')]) {
    try { if (file.exists) { const content = await file.text(); if (valid(content)) return content; } } catch { /* Try the next copy. */ }
  }
}
/** Writes, then reads back, so a row is only slimmed once its data is really in the file. */
async function writeChecked(target: File, content: string) {
  writeWhole(target, content);
  if (await target.text() !== content) throw new Error('A saved file did not read back as written.');
}
/** The row keeps only what 0.8.0 needs to play the copy (without captions), so its size stays bounded. */
const rowInfo = ({ duration, directPlay, video, audio }: Info): Info => ({ duration, directPlay, video, audio, embedded: [], uploaded: [], files: [] });
// A damaged or foreign file only loses the extra metadata and captions.
const validInfo = (info: Info | null) => !!info && typeof info.duration === 'number' && Array.isArray(info.audio) && Array.isArray(info.embedded) && Array.isArray(info.uploaded);
async function sidecarInfo(uri: string): Promise<Info | undefined> {
  const content = await readWhole(infoFile(uri), raw => validInfo(decode<Info>(raw)));
  return content ? JSON.parse(content) : undefined;
}
/** Builds from ec50858 kept every caption of a save in one `<video>.captions.json`. */
async function captionsJson(uri: string): Promise<Record<string, string>> {
  const captions = decode<Record<string, unknown>>(await readWhole(new File(uri + '.captions.json'), raw => !!decode(raw)) ?? null);
  return Object.fromEntries(Object.entries(captions ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
/** Removes the video and every file saved beside it, temporary ones included. */
function deleteSaved(uri: string | undefined) {
  if (!uri) return;
  const video = new File(uri), sidecar = video.name + '.';
  try { for (const entry of video.parentDirectory.list()) if (entry instanceof File && entry.name.startsWith(sidecar)) entry.delete(); } catch { /* No folder means no sidecars. */ }
  if (video.exists) video.delete();
}
const savedDirectory = (scope: string) => {
  const name = Array.from(scope, character => character.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return new Directory(Paths.document, 'matro-saved', ...(name.match(/.{1,100}/g) || []));
};
const UNREADABLE = 'This save can’t be read on this version. Its video is kept on the phone.';
/**
 * True only for the title's own video, under the name startDownload gives it, directly in one of the account's folders,
 * so a forged or stale path can't reach another title, another account or a folder outside the saved ones.
 */
const ownVideo = (scopes: string[], id: string, uri: string | undefined) => {
  const name = uri?.slice(uri.lastIndexOf('/') + 1) ?? '', start = encodeURIComponent(id) + '-';
  return name.startsWith(start) && /^[0-9a-f]{64}\.(?:mp4|webm)$/.test(name.slice(start.length)) && scopes.some(scope => new File(savedDirectory(scope), name).uri === uri);
};
/** Videos of a title in the account's folders, whatever their version. Only Remove of an unreadable save looks for them. */
const videosOf = (scopes: string[], id: string) => scopes.flatMap(scope => {
  try {
    return savedDirectory(scope).list().flatMap(entry => entry instanceof File && ownVideo([scope], id, entry.uri) ? [entry.uri] : []);
  } catch { return []; } // No saved folder yet.
});
const rowReader = requireOptionalNativeModule<{ readStorageRow(key: string): Promise<string | null> }>('MatroKeepAlive');
/** Every record write goes through here. A placeholder for an unreadable row is never written over that row. */
async function writeRecords(entries: [string, OfflineRecord][]) {
  const rows = entries.filter(([, record]) => !record.unreadable).map(([key, record]): [string, string] => [key, JSON.stringify(record)]);
  if (rows.length) await AsyncStorage.multiSet(rows);
}
const pausedRecord = (record: OfflineRecord): OfflineRecord => ({ ...record, paused: true, error: undefined, retryAt: undefined });
/** A Save pressed while the row was unreadable makes the recovered row a manual save, so smart cleanup and requeue leave it. */
const kept = (record: OfflineRecord, keep: boolean): OfflineRecord => keep && isSmartBatch(record.batch) ? { ...record, batch: undefined, batchLabel: undefined } : record;
async function readRecord(scope: string, key: string): Promise<OfflineRecord | null> {
  const record = await readRow(scope, key);
  return record && kept(record, isSmartBatch(record.batch) && !!await AsyncStorage.getItem(keepKey(scope, record.id)));
}
async function readRow(scope: string, key: string): Promise<OfflineRecord | null> {
  try { return decode<OfflineRecord>(await AsyncStorage.getItem(key)); } catch (error) {
    if (!oversized(error)) throw error;
    const id = key.slice(prefix(scope).length);
    // The native reader reads the row in slices, so the real record keeps its choice and size and compactLegacy rewrites it small.
    const full = decode<OfflineRecord>(await rowReader?.readStorageRow(key).catch(() => null) ?? null);
    // No uri, batch or video: nothing can resume, batch, clean up or open a file for it. Only Remove deletes it.
    return full?.id === id ? full : { id, title: '', size: 0, have: 0, complete: false, paused: true, unreadable: true, error: UNREADABLE };
  }
}

const jobs = new Map<string, OfflineJob>();
// Retry times of failures whose record could not be written, so the queue does not restart them in a tight loop.
const unsavedRetry = new Map<string, number>();
const holds = new Map<string, () => void>();
watchServiceTimeout(() => holds.clear());
const retryDue = new Map<string, number>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const wifiQueues = new Map<string, { base: string; blocked: boolean }>();
let unwatchWifi: (() => void) | undefined;
const observers = new Set<() => void>();
const changed = () => { observers.forEach(listener => listener()); };
export function watchOffline(listener: () => void) { observers.add(listener); return () => { observers.delete(listener); }; }

function scopedJobs(scope: string) {
  return [...jobs.entries()].filter(([key]) => key.startsWith(prefix(scope))).map(([, job]) => job);
}
export const activeDownloads = (base: string, user: MatroUser) => scopedJobs(account(base, user));
const wifiOnly = async (scope: string) => await AsyncStorage.getItem(wifiOnlyKey(scope)) === '1';
export const loadWifiOnly = (base: string, user: MatroUser) => wifiOnly(account(base, user));
export const waitingForWifi = (base: string, user: MatroUser) => wifiQueues.get(account(base, user))?.blocked === true;

async function recordsFor(scope: string): Promise<OfflineRecord[]> {
  const all = await AsyncStorage.getAllKeys(), keys = all.filter(key => key.startsWith(prefix(scope))), stored = new Set(all);
  if (!keys.length) return [];
  // Android fails the whole multiGet when one row is too big to read, so then read rows one at a time.
  const rows = await AsyncStorage.multiGet(keys).catch(() => null);
  const records: OfflineRecord[] = rows ? rows.flatMap(([, raw]) => decode<OfflineRecord>(raw) ?? []) : [];
  // One at a time, so at most one oversized row is held in memory by the native reader.
  if (!rows) for (const key of keys) { const record = await readRow(scope, key); if (record) records.push(record); }
  return records.map(record => kept(record, stored.has(keepKey(scope, record.id))));
}
/**
 * Moves a 0.8.0 row's inline captions and full info to files beside the video, then rewrites the row small. Unfinished rows
 * that still hold captions are slimmed too, so an oversized one is not read natively again on every refresh.
 */
async function compactLegacy(scope: string, records: OfflineRecord[]) {
  for (const record of records) {
    const unfinishedInline = !record.complete && Object.keys(record.text ?? {}).length > 0 && !jobs.has(recordKey(scope, record.id));
    if (record.sidecar || !record.uri || !record.info || !(isSaved(record) || unfinishedInline)) continue;
    try {
      await writeChecked(infoFile(record.uri), JSON.stringify(record.info));
      // The ec50858 captions file stays where it is; Remove deletes it with the video.
      const text = { ...await captionsJson(record.uri), ...record.text };
      for (const [index, vtt] of Object.entries(text)) if (typeof vtt === 'string') await writeChecked(captionFile(record.uri, index), vtt);
      const small = { ...record, info: rowInfo(record.info), text: {}, sidecar: true };
      await writeRecords([[recordKey(scope, record.id), small]]);
      Object.assign(record, small);
    } catch { /* The row stays as it was and is tried again on the next pass. */ }
  }
}

export function savedBytes(record: OfflineRecord) {
  if (!record.uri) return 0;
  const file = new File(record.uri);
  return file.exists ? file.size : 0;
}
export const isSaved = (record: OfflineRecord): record is SavedMedia =>
  !!(record.complete && record.size > 0 && record.info && record.text && record.uri && record.version && savedBytes(record) === record.size);
export const savedTitles = (base: string, user: MatroUser) => recordsFor(account(base, user));
export async function savedTitle(base: string, user: MatroUser, id: string) {
  const scope = account(base, user), record = await readRecord(scope, recordKey(scope, id));
  if (!record || !isSaved(record)) return undefined;
  const info = record.sidecar ? await sidecarInfo(record.uri) : undefined;
  return info ? { ...record, info } : record;
}
/** Reads one caption track of a saved copy, so playback never holds every track at once. */
export async function savedCaption(saved: SavedMedia, index: number) {
  if (typeof saved.text[index] === 'string') return saved.text[index]; // Saves from 0.8.0 keep captions in the row until compacted.
  return await readWhole(captionFile(saved.uri, index), vtt => vtt.length > 0) ?? '';
}
export async function offlineLibrary(base: string): Promise<(Library & { catalogIds: string[] }) | null> {
  const data = await cachedLibrary(base);
  if (!data) return null;
  const ids = new Set((await savedTitles(base, data.user)).filter(isSaved).map(entry => entry.id));
  const items = data.items.filter(item => ids.has(item.id));
  const { progress } = await progressRecovery.snapshot(recoveryScope(base, data.user), data.items, data.progress);
  return { ...data, items, progress, folders: [], queue: data.queue.filter(id => ids.has(id)), catalogIds: data.items.map(item => item.id) };
}

// Serialize queue edits and slot assignment. Transfer jobs write only their own records.
let queueEdit = Promise.resolve();
function editQueue<T>(run: () => Promise<T>) {
  const next = queueEdit.then(run);
  queueEdit = next.then(() => {}, () => {});
  return next;
}

function releaseHold(scope: string) {
  holds.get(scope)?.();
  holds.delete(scope);
}
function blockWifi(scope: string, queue: { blocked: boolean }) {
  queue.blocked = true;
  clearTimeout(retryTimers.get(scope)); retryTimers.delete(scope);
  retryDue.delete(scope);
  for (const job of scopedJobs(scope)) {
    if (!job.controller.signal.aborted) {
      job.wifiInterrupted = true;
      job.controller.abort();
    }
    job.dismissNotice();
  }
  releaseHold(scope);
}
function watchQueueWifi(base: string, scope: string) {
  const queue = wifiQueues.get(scope) ?? { base, blocked: false };
  wifiQueues.set(scope, queue);
  unwatchWifi ??= watchWifi(available => {
    const blocked = !available;
    for (const [scope, queue] of wifiQueues) {
      if (blocked && queue.blocked) continue;
      if (blocked) blockWifi(scope, queue);
      reconnect(queue.base, scope);
    }
  });
  return queue;
}
const RECONNECT_TRIES = 5, RECONNECT_DELAY_MS = 5000;
/** A storage error while reconnecting would leave the queue waiting for Wi-Fi it already has, so it is tried again while Wi-Fi lasts. */
function reconnect(base: string, scope: string, tries = RECONNECT_TRIES) {
  void editQueue(() => drain(base, scope)).catch(() => {
    if (tries > 1 && wifiQueues.has(scope) && onUnmeteredWifi()) setTimeout(() => reconnect(base, scope, tries - 1), RECONNECT_DELAY_MS);
  });
}
function clearWifiWait(scope: string) {
  wifiQueues.delete(scope);
  if (!wifiQueues.size) { unwatchWifi?.(); unwatchWifi = undefined; }
}

async function drain(base: string, scope: string) {
  try {
    const records = await recordsFor(scope);
    await compactLegacy(scope, records);
    // A failure whose record could not be written keeps its in-memory deadline over an older stored one.
    const pending = records.map(record => ({ ...record, retryAt: unsavedRetry.get(recordKey(scope, record.id)) ?? record.retryAt }))
      .filter(record => !record.complete && !record.paused && !jobs.has(recordKey(scope, record.id)));
    clearTimeout(retryTimers.get(scope)); retryTimers.delete(scope);
    if ((pending.length || scopedJobs(scope).length) && await wifiOnly(scope)) {
      const queue = watchQueueWifi(base, scope);
      if (!onUnmeteredWifi()) {
        blockWifi(scope, queue);
        return;
      }
      queue.blocked = false;
    } else clearWifiWait(scope);
    const now = Date.now();
    const ready = pending.filter(record => !record.retryAt || record.retryAt <= now);
    const available = DOWNLOAD_SLOTS - scopedJobs(scope).length;
    const starting = ready.slice(0, available);
    // Keep the service alive between titles and reacquire the hold for active jobs after a native timeout.
    if ((starting.length || available < DOWNLOAD_SLOTS) && !holds.has(scope)) holds.set(scope, holdService());
    for (const record of starting) startDownload(base, scope, record);
    const nextRetry = pending.reduce((next, record) => record.retryAt && !jobs.has(recordKey(scope, record.id)) ? Math.min(next, record.retryAt) : next, Infinity);
    if (nextRetry < Infinity) {
      retryDue.set(scope, nextRetry);
      // A full queue will drain again when a slot frees up. A due retry timer would just spin.
      if (scopedJobs(scope).length < DOWNLOAD_SLOTS) {
        if (!holds.has(scope)) holds.set(scope, holdService());
        retryTimers.set(scope, setTimeout(() => { retryTimers.delete(scope); void editQueue(() => drain(base, scope)).catch(() => {}); }, Math.max(0, nextRetry - Date.now())));
      }
    } else retryDue.delete(scope);
  } finally {
    if (!scopedJobs(scope).length && !retryTimers.has(scope)) releaseHold(scope);
    changed();
  }
}

export function resumeInterrupted(base: string, user: MatroUser, { online = true } = {}) {
  const scope = account(base, user);
  return editQueue(async () => { if (online || await wifiOnly(scope)) await drain(base, scope); });
}
export function setWifiOnly(base: string, user: MatroUser, enabled: boolean) {
  const scope = account(base, user);
  return editQueue(async () => {
    await AsyncStorage.setItem(wifiOnlyKey(scope), enabled ? '1' : '0');
    await drain(base, scope);
  });
}
export function retryInterrupted(base: string, user: MatroUser) {
  const scope = account(base, user);
  if ((retryDue.get(scope) ?? Infinity) <= Date.now() && scopedJobs(scope).length < DOWNLOAD_SLOTS) {
    return resumeInterrupted(base, user);
  }
}

export type Batch = { id: string; label: string };
/** Resolves to the ids it skipped because their row can't be read on this version. */
export function saveOfflineBatch(base: string, user: MatroUser, items: Item[], nameOf: (item: Item) => string, { batch, choices }: { batch?: Batch; choices?: ReadonlyMap<string, OfflineChoice> } = {}) {
  const scope = account(base, user);
  const batchInfo = batch ?? (items.length > 1 ? { id: `b${Date.now().toString(36)}`, label: items[0].group } : undefined);
  const smart = isSmartBatch(batchInfo?.id), release = holdService();
  return editQueue(async () => {
    const records = new Map((await recordsFor(scope)).map(record => [record.id, record]));
    const entries: [string, OfflineRecord][] = [], unreadable: string[] = [];
    const activeUpdates: Promise<void>[] = [];
    for (const item of items) {
      const key = recordKey(scope, item.id), previous = records.get(item.id), job = jobs.get(key);
      if (previous?.unreadable) { unreadable.push(item.id); continue; }
      if (job) {
        if (!smart) activeUpdates.push(job.makeManual(batchInfo));
        continue;
      }
      // Smart saves only take back a row that is still theirs and waiting under the cap.
      if (previous && smart && !(previous.capped && isSmartBatch(previous.batch))) continue;
      const wasSmart = isSmartBatch(previous?.batch);
      const inherited = wasSmart ? undefined : previous;
      const batchFields = { batch: batchInfo?.id ?? inherited?.batch, batchLabel: batchInfo?.label ?? inherited?.batchLabel };
      if (previous && isSaved(previous)) {
        if (wasSmart) entries.push([key, { ...previous, ...batchFields }]);
        continue;
      }
      const record: OfflineRecord = {
        have: 0, size: 0, ...previous, id: item.id, title: nameOf(item), complete: false,
        choice: choices?.get(item.id) ?? previous?.choice,
        state: 'queued', paused: false, error: undefined, retryAt: undefined, prepared: undefined, progressAt: undefined, capped: undefined,
        ...batchFields,
      };
      entries.push([key, record]);
      unsavedRetry.delete(key);
    }
    // The unreadable row can't be written, so the user's Save is kept in a key of its own.
    if (!smart && unreadable.length) await AsyncStorage.multiSet(unreadable.map(id => [keepKey(scope, id), '1']));
    activeUpdates.push(writeRecords(entries));
    await Promise.all(activeUpdates);
    await drain(base, scope);
    return unreadable;
  }).finally(release);
}
export const saveOffline = (base: string, user: MatroUser, item: Item, title: string) =>
  saveOfflineBatch(base, user, [item], () => title);

export function pauseOffline(base: string, user: MatroUser, id: string) {
  return editQueue(async () => {
    const scope = account(base, user), key = recordKey(scope, id), job = jobs.get(key);
    job?.controller.abort();
    await job?.task;
    unsavedRetry.delete(key);
    const record = await readRecord(scope, key);
    if (record && !record.complete) await writeRecords([[key, pausedRecord(record)]]);
    if (holds.has(scope) || wifiQueues.has(scope)) await drain(base, scope); else changed();
  });
}
const unfinished = async (scope: string, batch: string) => (await recordsFor(scope)).filter(record => record.batch === batch && !record.complete);
/** Stops every running transfer of the batch, then lets `change` rewrite its records. The queue edit keeps other saves from starting in between. */
const stopBatch = (base: string, user: MatroUser, batch: string, change: (scope: string, records: OfflineRecord[]) => Promise<void>) => editQueue(async () => {
  const scope = account(base, user), records = await unfinished(scope, batch), running = records.flatMap(record => jobs.get(recordKey(scope, record.id)) ?? []);
  running.forEach(job => job.controller.abort());
  await Promise.all(running.map(job => job.task));
  await change(scope, (await unfinished(scope, batch)));
  if (holds.has(scope) || wifiQueues.has(scope)) await drain(base, scope); else changed();
});
export const pauseBatch = (base: string, user: MatroUser, batch: string) => stopBatch(base, user, batch, (scope, records) =>
  writeRecords(records.map(record => [recordKey(scope, record.id), pausedRecord(record)])));
export const cancelBatch = (base: string, user: MatroUser, batch: string) => stopBatch(base, user, batch, async (scope, records) => {
  const scopes = offlineScopes(base, user);
  // Only a partial file this batch created is deleted: a video saved before the title joined the batch only leaves the batch.
  const kept = records.filter(record => record.uri && record.fileBatch !== batch), dropped = records.filter(record => !kept.includes(record));
  for (const record of records) unsavedRetry.delete(recordKey(scope, record.id));
  for (const record of dropped) if (ownVideo(scopes, record.id, record.uri)) deleteSaved(record.uri);
  await writeRecords(kept.map(record => [recordKey(scope, record.id), { ...pausedRecord(record), batch: undefined, batchLabel: undefined }]));
  if (dropped.length) await AsyncStorage.multiRemove(dropped.flatMap(record => [recordKey(scope, record.id), keepKey(scope, record.id)]));
});
export function resumeBatch(base: string, user: MatroUser, batch: string) {
  const scope = account(base, user), release = holdService();
  return editQueue(async () => {
    const unfinishedBatch = (await recordsFor(scope)).filter(record => record.batch === batch && !record.complete);
    unfinishedBatch.forEach(record => unsavedRetry.delete(recordKey(scope, record.id)));
    const paused = unfinishedBatch.filter(record => record.paused);
    await writeRecords(paused.map(record => [recordKey(scope, record.id), { ...record, paused: false, state: 'queued', error: undefined, retryAt: undefined }]));
    await drain(base, scope);
  }).finally(release);
}
export function removeOffline(base: string, user: MatroUser, id: string, { smartOnly = false } = {}) {
  return editQueue(async () => {
    const scope = account(base, user), key = recordKey(scope, id), job = jobs.get(key);
    if (smartOnly && job) return;
    job?.controller.abort();
    await job?.task;
    const record = await readRecord(scope, key);
    if (smartOnly && (!record || !isSmartBatch(record.batch) || !isSaved(record))) return;
    unsavedRetry.delete(key);
    // A migrated video stays in its earlier account's folder, so an unreadable row's video is looked for in each of the account's folders.
    const scopes = offlineScopes(base, user);
    if (record?.unreadable) videosOf(scopes, id).forEach(deleteSaved);
    else if (ownVideo(scopes, id, record?.uri)) deleteSaved(record?.uri);
    await AsyncStorage.multiRemove([key, keepKey(scope, id)]);
    if (holds.has(scope) || wifiQueues.has(scope)) await drain(base, scope); else changed();
  });
}

const SMART_CAPPED = 'Waiting for space under the storage cap';
/** Bytes each running save will take, held from its size check until its job has ended, so a stale row never hides them. */
const capReserved = new Map<string, number>();
/** Smart saves are admitted on an estimate, so the prepared size is checked before any transfer to keep them under the cap. */
async function overSmartCap(scope: string, key: string, size: number) {
  const cap = decode<{ capBytes?: unknown }>(await AsyncStorage.getItem(smartKey(scope)))?.capBytes;
  if (typeof cap !== 'number') return false;
  let used = size;
  for (const other of await recordsFor(scope)) {
    const otherKey = recordKey(scope, other.id);
    if (otherKey !== key) used += Math.max(savedBytes(other), other.complete || !other.paused ? other.size : 0, jobs.get(otherKey)?.size ?? 0, capReserved.get(otherKey) ?? 0);
  }
  return used > cap;
}

function startDownload(base: string, scope: string, record: OfflineRecord) {
  const key = recordKey(scope, record.id), controller = new AbortController(), { signal } = controller;
  const notice = offlineNotice(key, record.title);
  const route = offlinePath(record.id);
  const persist = () => writeRecords([[key, record]]);
  const job: OfflineJob = {
    id: record.id, title: record.title, have: 0, size: 0, prepared: record.prepared ?? null, controller, task: Promise.resolve(),
    dismissNotice: notice.dismiss,
    async makeManual(batch) {
      if (!isSmartBatch(record.batch)) return;
      Object.assign(record, { batch: batch?.id, batchLabel: batch?.label });
      // Capped just before this Save: it is manual now, so it queues again once this job ends.
      if (record.capped) Object.assign(record, { capped: undefined, paused: false, error: undefined });
      await persist();
    },
  };
  // Recheck before traffic in case the default network changed before Expo delivered its event.
  function checkNetwork() {
    const queue = wifiQueues.get(scope);
    if (!queue || onUnmeteredWifi()) return;
    blockWifi(scope, queue);
    changed();
    throw new Error(WIFI_WAIT);
  }
  async function download() {
    record.state = 'preparing';
    record.progressAt ??= Date.now();
    // An unfinished 0.8.0 row may still hold every caption; they are fetched again, so don't rewrite them on each persist.
    if (record.info) Object.assign(record, { info: rowInfo(record.info), text: {} });
    await persist();
    notice.preparing(job.prepared);
    const preparation = await prepareDownload(signal, () => request(base, withChoice(route, record.choice), { signal, beforeFetch: checkNetwork }), async (progress, advancedAt) => {
      if (progress !== undefined && (progress !== record.prepared || advancedAt !== record.progressAt)) {
        record.prepared = progress;
        record.progressAt = advancedAt;
        await persist();
      }
      job.prepared = progress ?? null;
      notice.preparing(job.prepared); changed();
    }, { lastProgress: record.prepared, advancedAt: record.progressAt });
    const { size, version, type } = preparation;
    // Checked and reserved in the queue lock, so two smart saves can't both take the last room and a manual Save can't land in between.
    // Waiting on the lock stops at an abort, since pause, cancel and remove hold it while they wait for this job.
    const capped = isSmartBatch(record.batch) && await new Promise<boolean>((resolve, reject) => {
      const abort = () => reject(new Error('Cancelled.'));
      if (signal.aborted) return abort(); // An abort that came before the listener never fires it.
      signal.addEventListener('abort', abort, { once: true });
      editQueue(async () => {
        if (signal.aborted) return false;
        if (isSmartBatch(record.batch) && await overSmartCap(scope, key, size)) {
          Object.assign(record, { state: 'queued', paused: true, capped: true, size, prepared: undefined, progressAt: undefined, error: SMART_CAPPED });
          await persist();
          return true;
        }
        job.size = size; // Counted by smart saves preparing at the same time.
        capReserved.set(key, size);
        return false;
      }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
    if (capped) return;
    job.size = size;
    capReserved.set(key, size);
    Object.assign(record, { state: 'downloading', prepared: undefined, progressAt: undefined });
    const dir = savedDirectory(scope);
    const file = new File(dir, `${encodeURIComponent(record.id)}-${version}.${type === 'video/webm' ? 'webm' : 'mp4'}`);
    const existed = file.exists, existing = existed ? file.size : 0;
    if (record.uri !== file.uri) deleteSaved(record.uri);
    // Pieces are written in order, so a short tail (a kill or a full disk mid-write) is the only damage: keep the whole pieces before it.
    const have = existing === size ? size : existing < size ? existing - existing % CHUNK : 0;

    const headers = await mediaHeaders(base);
    const info = await retrying(signal, () => inspect(base, record.id, signal, undefined, checkNetwork));
    const textTracks = info.embedded.filter(isTextCaption).length + info.uploaded.length;
    const reserved = [...jobs.values()].reduce((bytes, other) => other === job ? bytes : bytes + other.size - other.have, 0);
    // Writes from `have` overwrite the partial tail, so only growth past the current file counts, plus room for the captions.
    if (have < size && size - existing + textTracks * CAPTION_BUDGET > Paths.availableDiskSpace - reserved) throw new DiskFullError();
    Object.assign(job, { have, size, prepared: null });
    // The batch owns the file only if it created it; an existing file, even an empty one, keeps its earlier owner.
    Object.assign(record, { uri: file.uri, size, have, version, error: undefined, retryAt: undefined, capped: undefined,
      fileBatch: !existed ? record.batch : record.uri === file.uri ? record.fileBatch : undefined });
    // Save the path before writing so a kill or disk error leaves removable files.
    await persist();
    dir.create({ idempotent: true, intermediates: true });

    const captions: Info['embedded'] = [], uploads: Info['uploaded'] = [];
    const send = (path: string, extraHeaders: Record<string, string>, requestSignal: AbortSignal) => {
      checkNetwork();
      return fetch(base + path, { headers: { ...headers, ...extraHeaders }, signal: requestSignal });
    };
    // Each caption goes to its own file as it arrives, so only one track is held in memory.
    const caption = async (track: string, index: number) => {
      const vtt = await optionalCaption(requestSignal => send(`/api/items/${encodeURIComponent(record.id)}/subtitles/${track}`, {}, requestSignal), signal);
      if (vtt !== undefined) writeWhole(captionFile(file.uri, index), vtt);
      return vtt !== undefined;
    };
    for (const track of info.embedded) if (isTextCaption(track) && await caption('e' + track.index, track.index)) captions.push(track);
    for (const track of info.uploaded) if (await caption('u' + track.id, 10000 + track.id)) uploads.push(track);
    if (signal.aborted) return;
    const kept = { ...info, embedded: captions, uploaded: uploads, files: [], audio: keptAudio(info.audio, record.choice) };
    writeWhole(infoFile(file.uri), JSON.stringify(kept));
    Object.assign(record, { info: rowInfo(kept), text: {}, sidecar: true });
    await persist();
    if (!file.exists || !have) file.create({ overwrite: true });
    notice.progress(have, size); changed();

    const requestPiece = (start: number) => {
      const piece = fetchPiece(send, route, preparation, chunkRange(size, start / CHUNK), signal, record.choice);
      void piece.catch(() => {}); // A prefetched piece may fail before its turn to be written.
      return piece;
    };
    const ahead = new Map<number, Promise<Uint8Array>>();
    for (let start = have; start < size; start = record.have) {
      if (signal.aborted) return;
      for (let next = start; next < Math.min(size, start + PREFETCH_PIECES * CHUNK); next += CHUNK) {
        if (!ahead.has(next)) ahead.set(next, requestPiece(next));
      }
      const bytes = await ahead.get(start)!;
      ahead.delete(start);
      if (signal.aborted) return;
      const writer = file.open();
      try { writer.offset = start; writer.writeBytes(bytes); } finally { writer.close(); }
      record.have = job.have = start + bytes.length;
      await persist();
      notice.progress(record.have, size); changed();
    }
    if (signal.aborted) return;
    // Marked on the record itself, so a later makeManual write keeps it complete.
    Object.assign(record, { complete: true, state: undefined });
    try { await persist(); } catch (error) {
      Object.assign(record, { complete: false, state: 'downloading' });
      throw error;
    }
    notice.done();
  }

  jobs.set(key, job);
  unsavedRetry.delete(key);
  job.task = download().catch(async error => {
    if (signal.aborted) return;
    const retry = error instanceof RetryableDownloadError;
    record.error = diskFull(error) ? new DiskFullError().message : error instanceof Error ? error.message : 'Could not finish saving this title.';
    record.paused = !retry;
    record.retryAt = retry ? Date.now() + RETRY_DELAY_MS : undefined;
    if (record.paused) notice.failed(record.error);
    await persist().catch(() => { unsavedRetry.set(key, record.retryAt ?? Date.now() + RETRY_DELAY_MS); });
  }).catch(() => {}).finally(async () => {
    controller.abort(); // Cancel prefetched work if any piece failed.
    if (job.wifiInterrupted && record.state === 'preparing') {
      record.progressAt = undefined;
      await persist().catch(() => {});
    }
    try { notice.dismiss(); } catch { /* A notification error must not strand the job, its cap reservation or the service hold. */ }
    jobs.delete(key);
    // Released in the queue lock, after the final row write, so a cap check always sees the reservation or the written row.
    void editQueue(() => { capReserved.delete(key); return drain(base, scope); }).catch(() => {});
  });
}
