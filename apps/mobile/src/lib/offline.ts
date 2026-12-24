import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { offlineView, type OfflineLibrary } from './offline-view';
import { isSmartBatch } from '../../../../packages/core/client/smart-plan.js';
import { Directory, File, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { inspect, mediaHeaders, request, type Info, type Item, type Library, type MatroUser } from './server';
import { cachedLibrary, forgetOfflineAccount as forgetStoredAccount, loadServer, progressRecovery, recoveryScope } from './storage';
import { editSmart, offlineAccount as account, offlineKeepKey as keepKey, offlineMediaPrefix as prefix, offlineScopes, oversizedRow as oversized, serializeOfflineWrites, smartKey, wifiOnlyKey } from './offline-storage';
import { holdService, offlineNotice, watchServiceTimeout } from './offline-notifications';
import { WIFI_WAIT, cancelWifiResume, onUnmeteredWifi, scheduleWifiResume, watchWifi } from './offline-network';

import {
  CHUNK, DOWNLOAD_SLOTS, PREFETCH_PIECES, RETRY_DELAY_MS, RetryableDownloadError, chunkRange,
  fetchPiece, isTextCaption, keptAudio, offlinePath, optionalCaption, prepareDownload, retrying, withChoice,
} from '../../../../packages/core/client/offline-rules.js';
import { legacyUploadSubtitleIndex, sidecarSubtitleIndex, uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';
const recordKey = (scope: string, id: string) => prefix(scope) + id;
const decode = <T>(raw: string | null): T | null => {
  try { return raw ? JSON.parse(raw) as T : null; } catch { return null; }
};

/** `info` in the row is cut down for 0.8.0 to read; `sidecar` saves keep the full info and each caption in files next to the video. */
type Media = { uri: string; version: string; sourceRevision?: string; info: Info; text: Record<string, string>; sidecar?: boolean };
/** `audio` opens the copy; `extraAudio` lists more tracks kept beside it, in order. */
export type OfflineChoice = { audio: number | null; extraAudio?: number[]; burn: number | null; quality: string };
type RecordState = {
  id: string; title: string; size: number; have: number; complete: boolean; paused?: boolean;
  choice?: OfflineChoice;
  state?: 'queued' | 'preparing' | 'downloading'; prepared?: number; progressAt?: number; error?: string; retryAt?: number;
  /** Saves started together share a batch, so the whole group can be paused, resumed or cancelled. */
  batch?: string; batchLabel?: string;
  /** Position assigned when queued, so pending saves start in batch and arrival order rather than storage key order. */
  queueOrder?: number;
  /** The batch whose save created the file at `uri`. Cancelling a batch deletes only files it created, never an older video. */
  fileBatch?: string;
  /** A smart save whose prepared size would pass the storage cap. It waits, paused, until smart saves find room for it. */
  capped?: boolean;
  /** Stands in, in memory only, for a row neither reader could read or whose id is not its key's. It is listed read-only and never written, resumed or batched. */
  unreadable?: boolean;
};
type DownloadRecord = RecordState & Partial<Media>;
export type OfflineRecord = DownloadRecord & { replacement?: DownloadRecord };
export type SavedMedia = OfflineRecord & Media;
/** A replacement has its own queue state while the saved row still points to the playable copy. */
export const pendingDownload = (record: OfflineRecord): DownloadRecord | undefined =>
  record.replacement ?? (record.complete ? undefined : record);
export const canResumeDownload = (record?: Pick<DownloadRecord, 'capped'>) => !record?.capped;
const withDownload = (record: OfflineRecord, download: DownloadRecord): OfflineRecord =>
  record.complete ? { ...record, replacement: download } : download;
type OfflineJob = {
  id: string; title: string; have: number; size: number; /** Where this run began (bytes and time), for the transfer rate. */ initial: number; started: number; prepared: number | null; controller: AbortController;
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
const sidecarSuffix = /^\.(?:info\.json|captions\.json|caption-\d+\.vtt)(?:\.tmp)?$/;
/** Removes the video and every sidecar saved beside it, temporary ones included. */
function deleteSaved(uri: string | undefined) {
  if (!uri) return;
  const video = new File(uri);
  try {
    for (const entry of video.parentDirectory.list()) {
      if (entry instanceof File && entry.name.startsWith(video.name) && sidecarSuffix.test(entry.name.slice(video.name.length))) entry.delete();
    }
  } catch { /* No folder means no sidecars. */ }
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
  if (typeof uri !== 'string') return false;
  let name: string;
  try { name = decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1)); } catch { return false; }
  const start = encodeURIComponent(id) + '-';
  return name.startsWith(start) && /^[0-9a-f]{64}\.(?:mp4|webm)$/.test(name.slice(start.length)) && scopes.some(scope => new File(savedDirectory(scope), name).uri === uri);
};
function deleteOwnVideo(scopes: string[], id: string, uri: string | undefined) {
  if (ownVideo(scopes, id, uri)) deleteSaved(uri);
}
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
// No uri, batch or video: nothing can resume, batch, clean up or open a file for it. Only Remove deletes it.
const unreadableRow = (id: string): OfflineRecord => ({ id, title: '', size: 0, have: 0, complete: false, paused: true, unreadable: true, error: UNREADABLE });
/**
 * Writes, deletes and ownership checks use a row's id, so a row whose id, or its replacement's, is not the id in the key it was read from
 * is listed like an unreadable row and never drives a write or a delete.
 */
function checkedRow(scope: string, key: string, record: OfflineRecord | null) {
  const id = key.slice(prefix(scope).length);
  if (!record) return null;
  // The app never stores a row marked unreadable or a null replacement, so either is treated like a foreign id.
  const { replacement } = record;
  const trusted = record.id === id && !record.unreadable && (replacement === undefined || (replacement?.id === id && !replacement.unreadable));
  return trusted ? record : unreadableRow(id);
}
async function readRow(scope: string, key: string): Promise<OfflineRecord | null> {
  try { return checkedRow(scope, key, decode<OfflineRecord>(await AsyncStorage.getItem(key))); } catch (error) {
    if (!oversized(error)) throw error;
    // The native reader reads the row in slices, so the real record keeps its choice and size and compactLegacy rewrites it small.
    const full = decode<OfflineRecord>(await rowReader?.readStorageRow(key).catch(() => null) ?? null);
    return checkedRow(scope, key, full) ?? unreadableRow(key.slice(prefix(scope).length));
  }
}

const jobs = new Map<string, OfflineJob>();
// Retry times of failures whose record could not be written, so the queue does not restart them in a tight loop.
const unsavedRetry = new Map<string, number>();
const holds = new Map<string, () => void>();
watchServiceTimeout(() => holds.clear());
const retryDue = new Map<string, number>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const wifiQueues = new Map<string, { base: string; user: MatroUser; blocked: boolean }>();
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
  const records: OfflineRecord[] = rows ? rows.flatMap(([key, raw]) => checkedRow(scope, key, decode<OfflineRecord>(raw)) ?? []) : [];
  // One at a time, so at most one oversized row is held in memory by the native reader.
  if (!rows) for (const key of keys) { const record = await readRow(scope, key); if (record) records.push(record); }
  return records.map(record => kept(record, stored.has(keepKey(scope, record.id))));
}
/**
 * Moves a 0.8.0 row's inline captions and full info to files beside the video, then rewrites the row small. Unfinished rows
 * that still hold captions are slimmed too, so an oversized one is not read natively again on every refresh.
 */
async function compactLegacy(scope: string, scopes: string[], records: OfflineRecord[]) {
  for (const record of records) {
    if (jobs.has(recordKey(scope, record.id))) continue;
    const unfinishedInline = !record.complete && Object.keys(record.text ?? {}).length > 0;
    if (record.sidecar || !record.uri || !record.info || !(isSaved(record) || unfinishedInline)) continue;
    // Files are written only beside the title's own video, so a forged uri can't overwrite another title's info or captions.
    if (!ownVideo(scopes, record.id, record.uri)) continue;
    try {
      await writeChecked(infoFile(record.uri), JSON.stringify(record.info));
      // The ec50858 captions file stays where it is; Remove deletes it with the video.
      const text = { ...await captionsJson(record.uri), ...record.text };
      for (const [index, vtt] of Object.entries(text)) if (typeof vtt === 'string' && /^\d+$/.test(index)) await writeChecked(captionFile(record.uri, index), vtt);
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
const completedDownload = (record: DownloadRecord): DownloadRecord => ({
  ...record, complete: true, state: undefined, paused: undefined, error: undefined, retryAt: undefined, queueOrder: undefined,
});
async function recoverFinished(scope: string, records: OfflineRecord[]) {
  const recovered = new Map<string, OfflineRecord>();
  for (const record of records) {
    if (record.complete || record.unreadable || record.have !== record.size || jobs.has(recordKey(scope, record.id))) continue;
    const complete = completedDownload(record);
    if (isSaved(complete)) recovered.set(record.id, complete);
  }
  await writeRecords([...recovered].map(([id, record]) => [recordKey(scope, id), record]));
  return records.map(record => recovered.get(record.id) ?? record);
}
export const savedTitles = (base: string, user: MatroUser) => recordsFor(account(base, user));
export async function savedTitle(base: string, user: MatroUser, id: string) {
  const scope = account(base, user), record = await readRecord(scope, recordKey(scope, id));
  if (!record || !isSaved(record)) return undefined;
  const info = record.sidecar ? await sidecarInfo(record.uri) : undefined;
  return info ? { ...record, info } : record;
}
/** Reads one caption track of a saved copy, so playback never holds every track at once. */
export async function savedCaption(saved: SavedMedia, index: number) {
  // A file added on this phone is listed by its negative id; its caption sits where an upload's would.
  if (index < 0) index = uploadSubtitleIndex(index);
  if (typeof saved.text[index] === 'string') return saved.text[index]; // Saves from 0.8.0 keep captions in the row until compacted.
  const current = await readWhole(captionFile(saved.uri, index), vtt => vtt.length > 0);
  if (current !== undefined) return current;
  // Earlier builds stored uploaded captions at 10000 + id. Only fall back when no sidecar owns that legacy index.
  const legacy = legacyUploadSubtitleIndex(index);
  if (legacy === null || (saved.info.files ?? []).some(track => sidecarSubtitleIndex(track.id) === legacy)) return '';
  if (typeof saved.text[legacy] === 'string') return saved.text[legacy];
  return await readWhole(captionFile(saved.uri, legacy), vtt => vtt.length > 0) ?? '';
}
/** What to change on a saved copy: the new track list, and caption files to write or remove by index. */
export type SubtitleChange = { info: Info; write?: Record<number, string>; remove?: number[] };
/**
 * Edits the captions the person attached to a saved copy on this device. `plan` runs inside the serialized edit, so ids it
 * allocates cannot collide; `caption` reads a track already saved. False when nothing was changed.
 */
export function changeSavedSubtitles(base: string, user: MatroUser, id: string, plan: (info: Info, caption: (index: number) => Promise<string>) => SubtitleChange | null | Promise<SubtitleChange | null>) {
  return editQueue(async () => {
    const scope = account(base, user), key = recordKey(scope, id), record = await readRecord(scope, key);
    if (!record || !isSaved(record)) return false;
    const full = record.sidecar ? await sidecarInfo(record.uri) : record.info;
    if (!full) return false;
    const change = await plan(full, index => savedCaption({ ...record, info: full }, index));
    if (!change) return false;
    const { info, write = {}, remove = [] } = change;
    if (record.sidecar) {
      for (const [index, vtt] of Object.entries(write)) await writeChecked(captionFile(record.uri, index), vtt);
      await writeChecked(infoFile(record.uri), JSON.stringify(info));
      for (const index of remove) { try { captionFile(record.uri, index).delete(); } catch { /* Already gone. */ } }
    } else {
      const text: Record<string, string> = { ...record.text, ...write };
      for (const index of remove) delete text[index];
      await writeRecords([[key, { ...record, info, text }]]);
    }
    changed();
    return true;
  });
}
export async function offlineLibrary(base: string): Promise<OfflineLibrary | null> {
  const data = await cachedLibrary(base);
  if (!data) return null;
  const ids = new Set((await savedTitles(base, data.user)).filter(isSaved).map(entry => entry.id));
  const { progress } = await progressRecovery.snapshot(recoveryScope(base, data.user), data.items, data.progress);
  return offlineView(data, ids, progress);
}

// Serialize queue edits and slot assignment. Transfer jobs write only their own records.
let queueEdit = Promise.resolve();
let lastQueueOrder = 0;
function compareQueueOrder(a: DownloadRecord, b: DownloadRecord) {
  const aOrder = typeof a.queueOrder === 'number' && Number.isFinite(a.queueOrder) ? a.queueOrder : Infinity;
  const bOrder = typeof b.queueOrder === 'number' && Number.isFinite(b.queueOrder) ? b.queueOrder : Infinity;
  return aOrder === bOrder ? 0 : aOrder < bOrder ? -1 : 1;
}
/** The unfinished downloads of these rows, in the order the queue takes them. */
export const pendingInQueueOrder = (records: OfflineRecord[]) => records.flatMap(record => pendingDownload(record) ?? []).sort(compareQueueOrder);
export function editQueue<T>(run: () => Promise<T>) {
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
  scheduleWifiResume();
}
function watchQueueWifi(base: string, user: MatroUser) {
  const scope = account(base, user), queue = wifiQueues.get(scope) ?? { base, user, blocked: false };
  wifiQueues.set(scope, queue);
  unwatchWifi ??= watchWifi(available => {
    const blocked = !available;
    for (const [scope, queue] of wifiQueues) {
      if (blocked && queue.blocked) continue;
      if (blocked) blockWifi(scope, queue);
      reconnect(queue.base, queue.user);
    }
  });
  return queue;
}
const RECONNECT_TRIES = 5, RECONNECT_DELAY_MS = 5000;
/** A storage error while reconnecting would leave the queue waiting for Wi-Fi it already has, so it is tried again while Wi-Fi lasts. */
function reconnect(base: string, user: MatroUser, tries = RECONNECT_TRIES) {
  void editQueue(() => drain(base, user)).catch(() => {
    if (tries > 1 && wifiQueues.has(account(base, user)) && onUnmeteredWifi()) setTimeout(() => reconnect(base, user, tries - 1), RECONNECT_DELAY_MS);
  });
}
function clearWifiWait(scope: string) {
  wifiQueues.delete(scope);
  if (!wifiQueues.size) { unwatchWifi?.(); unwatchWifi = undefined; cancelWifiResume(); }
}

export async function forgetOfflineAccount(base: string) {
  const had = wifiQueues.size > 0;
  for (const [scope, queue] of [...wifiQueues]) if (queue.base === base) clearWifiWait(scope);
  if (!had) cancelWifiResume();
  await forgetStoredAccount(base);
}

async function drain(base: string, user: MatroUser) {
  const scope = account(base, user);
  try {
    const records = await recoverFinished(scope, await recordsFor(scope));
    await compactLegacy(scope, offlineScopes(base, user), records);
    // A failure whose record could not be written keeps its in-memory deadline over an older stored one.
    const pending = records.flatMap(saved => {
      const record = pendingDownload(saved), key = recordKey(scope, saved.id);
      return record && !record.paused && !jobs.has(key) ? [{ saved, record, retryAt: unsavedRetry.get(key) ?? record.retryAt }] : [];
    }).sort((a, b) => compareQueueOrder(a.record, b.record));
    clearTimeout(retryTimers.get(scope)); retryTimers.delete(scope);
    if ((pending.length || scopedJobs(scope).length) && await wifiOnly(scope)) {
      const queue = watchQueueWifi(base, user);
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
    for (const { saved } of starting) startDownload(base, user, saved);
    const nextRetry = pending.reduce((next, { saved, retryAt }) => retryAt && !jobs.has(recordKey(scope, saved.id)) ? Math.min(next, retryAt) : next, Infinity);
    if (nextRetry < Infinity) {
      retryDue.set(scope, nextRetry);
      // A full queue will drain again when a slot frees up. A due retry timer would just spin.
      if (scopedJobs(scope).length < DOWNLOAD_SLOTS) {
        if (!holds.has(scope)) holds.set(scope, holdService());
        retryTimers.set(scope, setTimeout(() => { retryTimers.delete(scope); void editQueue(() => drain(base, user)).catch(() => {}); }, Math.max(0, nextRetry - Date.now())));
      }
    } else retryDue.delete(scope);
  } finally {
    if (!scopedJobs(scope).length && !retryTimers.has(scope)) releaseHold(scope);
    changed();
  }
}

export function resumeInterrupted(base: string, user: MatroUser, { online = true } = {}) {
  const scope = account(base, user);
  return editQueue(async () => { if (online || await wifiOnly(scope)) await drain(base, user); });
}
export async function resumeWaitingForWifi() {
  try {
    // Re-enqueue if Wi-Fi dropped before the headless task ran (or on API 24-27, where WorkManager falls back to UNMETERED).
    if (!onUnmeteredWifi()) { scheduleWifiResume(); return; }
    const base = await loadServer();
    const cached = base ? await cachedLibrary(base) : null;
    if (!base || !cached) { cancelWifiResume(); return; }
    const { user } = cached, scope = account(base, user);
    await resumeInterrupted(base, user);
    const settled = () => AppState.currentState === 'active'
      || (!scopedJobs(scope).length && (waitingForWifi(base, user) || (!retryTimers.has(scope) && !holds.has(scope))));
    if (settled()) return;
    await new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (done || !settled()) return;
        done = true;
        stopOffline();
        appState.remove();
        resolve();
      };
      const stopOffline = watchOffline(finish);
      const appState = AppState.addEventListener('change', finish);
      finish();
    });
  } catch (error) {
    console.warn('Background Wi-Fi resume failed:', error);
    scheduleWifiResume();
  }
}
export function setWifiOnly(base: string, user: MatroUser, enabled: boolean) {
  const scope = account(base, user);
  return editQueue(async () => {
    await AsyncStorage.setItem(wifiOnlyKey(scope), enabled ? '1' : '0');
    await drain(base, user);
  });
}
export function retryInterrupted(base: string, user: MatroUser) {
  const scope = account(base, user);
  if ((retryDue.get(scope) ?? Infinity) <= Date.now() && scopedJobs(scope).length < DOWNLOAD_SLOTS) {
    return resumeInterrupted(base, user);
  }
}

export type Batch = { id: string; label: string };
type SmartCheck = () => Promise<(id: string) => boolean>;
const choiceChanged = (previous: OfflineChoice | undefined, choice: OfflineChoice) =>
  (previous?.audio ?? null) !== choice.audio || (previous?.extraAudio ?? []).join() !== (choice.extraAudio ?? []).join() || (previous?.burn ?? null) !== choice.burn || (previous?.quality || '') !== choice.quality;
/** A row the save dialog may still queue: nothing saved or queued for it, or a smart download waiting under the storage cap (the viewer takes it over). Anything else changed after the dialog was drawn. */
export const savableFresh = (previous: OfflineRecord | undefined, active: boolean) =>
  !active && (!previous || !!previous.unreadable || (!isSaved(previous) && !!previous.capped && isSmartBatch(previous.batch)));
/** Resolves to the ids it skipped because their row can't be read on this version.
 * `fresh`: the save dialog's picks; a pick that meanwhile got saved, queued or started (by Smart Keep, say) is left as it is, never converted or queued twice, and its id goes to `skipped`. */
export function saveOfflineBatch(base: string, user: MatroUser, items: Item[], nameOf: (item: Item) => string, { batch, choices, retrying: retried, checkSmart, fresh, skipped }: { batch?: Batch; choices?: ReadonlyMap<string, OfflineChoice>; retrying?: { has(id: string): boolean }; checkSmart?: SmartCheck; fresh?: boolean; skipped?: string[] } = {}) {
  const scope = account(base, user);
  const batchInfo = batch ?? (items.length > 1 ? { id: `b${Date.now().toString(36)}`, label: items[0].group } : undefined);
  const smart = isSmartBatch(batchInfo?.id), release = holdService();
  return editQueue(async () => {
    const records = new Map((await recoverFinished(scope, await recordsFor(scope))).map(record => [record.id, record]));
    let nextOrder = Math.max(Date.now(), lastQueueOrder + 1);
    for (const existing of records.values()) {
      const order = pendingDownload(existing)?.queueOrder;
      if (typeof order === 'number' && Number.isFinite(order) && order < Number.MAX_SAFE_INTEGER && order >= nextOrder) nextOrder = order + 1;
    }
    const assignOrder = () => {
      const order = nextOrder++;
      lastQueueOrder = Math.max(lastQueueOrder, order);
      return order;
    };
    const entries: [string, OfflineRecord][] = [], unreadable: string[] = [];
    const activeUpdates: Promise<void>[] = [];
    const allowed = await checkSmart?.();
    for (const item of items) {
      if (allowed && !allowed(item.id)) continue;
      const key = recordKey(scope, item.id), previous = records.get(item.id), job = jobs.get(key);
      if (fresh && !savableFresh(previous, !!job)) { skipped?.push(item.id); continue; }
      if (previous?.unreadable) { unreadable.push(item.id); continue; }
      if (job) {
        if (!smart) activeUpdates.push(job.makeManual(batchInfo));
        continue;
      }
      // A capped row cancelled or removed after the smart plan was made stays gone.
      if (!previous && retried?.has(item.id)) continue;
      // Smart saves only take back a row that is still theirs and waiting under the cap.
      if (previous && smart && !(previous.capped && isSmartBatch(previous.batch))) continue;
      const wasSmart = isSmartBatch(previous?.batch);
      const saved = previous && isSaved(previous) ? kept(previous, true) : undefined;
      const choice = choices?.get(item.id);
      const pending = saved ? saved.replacement : previous;
      const inherited = isSmartBatch(pending?.batch) ? undefined : pending;
      const batchFields = { batch: batchInfo?.id ?? inherited?.batch, batchLabel: batchInfo?.label ?? inherited?.batchLabel };
      if (saved && !pending && (!choice || !choiceChanged(saved.choice, choice))) {
        if (wasSmart) entries.push([key, { ...saved, ...batchFields }]);
        continue;
      }
      const record: DownloadRecord = {
        have: 0, size: 0, ...pending, id: item.id, title: nameOf(item), complete: false,
        choice: choice ?? pending?.choice ?? saved?.choice,
        state: 'queued', paused: false, error: undefined, retryAt: undefined, prepared: undefined, progressAt: undefined, capped: undefined,
        ...batchFields,
        queueOrder: batchInfo ? assignOrder() : inherited?.queueOrder ?? assignOrder(),
      };
      entries.push([key, saved ? withDownload(saved, record) : record]);
      unsavedRetry.delete(key);
    }
    // The unreadable row can't be written, so the user's Save is kept in a key of its own.
    if (!smart && unreadable.length) await AsyncStorage.multiSet(unreadable.map(id => [keepKey(scope, id), '1']));
    activeUpdates.push(writeRecords(entries));
    await Promise.all(activeUpdates);
    await drain(base, user);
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
    const pending = record && pendingDownload(record);
    if (record && pending) await writeRecords([[key, withDownload(record, pausedRecord(pending))]]);
    if (holds.has(scope) || wifiQueues.has(scope)) await drain(base, user); else changed();
  });
}
const unfinished = async (scope: string, batch: string) => (await recordsFor(scope)).flatMap(saved => {
  const record = pendingDownload(saved);
  return record?.batch === batch ? [{ saved, record }] : [];
});
/** Stops every running transfer of the batch, then lets `change` rewrite its records. The queue edit keeps other saves from starting in between. */
const stopBatch = (base: string, user: MatroUser, batch: string, change: (scope: string, records: Awaited<ReturnType<typeof unfinished>>) => Promise<void>) => editQueue(async () => {
  const scope = account(base, user), records = await unfinished(scope, batch), running = records.flatMap(({ record }) => jobs.get(recordKey(scope, record.id)) ?? []);
  running.forEach(job => job.controller.abort());
  await Promise.all(running.map(job => job.task));
  await change(scope, (await unfinished(scope, batch)));
  if (holds.has(scope) || wifiQueues.has(scope)) await drain(base, user); else changed();
});
export const pauseBatch = (base: string, user: MatroUser, batch: string) => stopBatch(base, user, batch, (scope, records) =>
  writeRecords(records.map(({ saved, record }) => [recordKey(scope, record.id), withDownload(saved, pausedRecord(record))])));
async function discardReplacement(scope: string, scopes: string[], saved: OfflineRecord) {
  const uri = saved.replacement?.uri;
  await writeRecords([[recordKey(scope, saved.id), { ...saved, replacement: undefined }]]);
  if (uri !== saved.uri) deleteOwnVideo(scopes, saved.id, uri);
}
async function skipSmartRecords(scope: string, records: DownloadRecord[]) {
  if (!records.some(record => isSmartBatch(record.batch))) return;
  const added = Object.fromEntries(records.flatMap(record => isSmartBatch(record.batch) ? [[record.id, record.batch!]] : []));
  await editSmart(AsyncStorage, scope, row => ({ ...row, skipped: { ...row.skipped, ...added } }));
}
export const cancelBatch = (base: string, user: MatroUser, batch: string) => stopBatch(base, user, batch, async (scope, records) => {
  if (isSmartBatch(batch)) await skipSmartRecords(scope, records.map(({ record }) => record));
  const scopes = offlineScopes(base, user);
  const unfinished = records.flatMap(({ saved, record }) => saved.replacement ? [] : [record]);
  // Only a partial file this batch created is deleted: a video saved before the title joined the batch only leaves the batch.
  const kept = unfinished.filter(record => record.uri && record.fileBatch !== batch), dropped = unfinished.filter(record => !kept.includes(record));
  if (dropped.length) {
    await AsyncStorage.multiRemove(dropped.flatMap(record => [recordKey(scope, record.id), keepKey(scope, record.id)]));
    for (const { id, uri } of dropped) deleteOwnVideo(scopes, id, uri);
  }
  for (const { saved } of records) {
    unsavedRetry.delete(recordKey(scope, saved.id));
    if (saved.replacement) await discardReplacement(scope, scopes, saved);
  }
  await writeRecords(kept.map(record => [recordKey(scope, record.id), { ...pausedRecord(record), batch: undefined, batchLabel: undefined }]));
});
export function resumeBatch(base: string, user: MatroUser, batch: string) {
  const scope = account(base, user), release = holdService();
  return editQueue(async () => {
    const unfinishedBatch = await unfinished(scope, batch);
    unfinishedBatch.forEach(({ record }) => unsavedRetry.delete(recordKey(scope, record.id)));
    const paused = unfinishedBatch.filter(({ record }) => record.paused && canResumeDownload(record));
    await writeRecords(paused.map(({ saved, record }) => [recordKey(scope, record.id), withDownload(saved, {
      ...record, paused: false, state: 'queued', error: undefined, retryAt: undefined,
    })]));
    await drain(base, user);
  }).finally(release);
}
export function removeOffline(base: string, user: MatroUser, id: string, { smartOnly = false, cancel = false, checkSmart }: { smartOnly?: boolean; cancel?: boolean; checkSmart?: SmartCheck } = {}) {
  return editQueue(async () => {
    const scope = account(base, user), key = recordKey(scope, id), job = jobs.get(key);
    if (smartOnly && job) return;
    job?.controller.abort();
    await job?.task;
    const record = await readRecord(scope, key);
    if (smartOnly && (!record || record.replacement || !isSmartBatch(record.batch) || !isSaved(record))) return;
    if (checkSmart && !(await checkSmart())(id)) return;
    // Whatever the user drops stays dropped: the whole save, or with Cancel on a finished video only its replacement.
    const dropped = cancel && record?.complete ? record.replacement : record && (pendingDownload(record) ?? record);
    if (!smartOnly && dropped) await skipSmartRecords(scope, [dropped]);
    unsavedRetry.delete(key);
    // A migrated video stays in its earlier account's folder, so an unreadable row's video is looked for in each of the account's folders.
    const scopes = offlineScopes(base, user);
    // Cancel keeps a finished video, and an unreadable row's videos too: only Remove deletes them.
    if (cancel && record && (record.complete || record.unreadable)) {
      if (record.replacement) await discardReplacement(scope, scopes, record);
    } else {
      const paths = record?.unreadable ? videosOf(scopes, id) : [record?.replacement?.uri, record?.uri];
      await AsyncStorage.multiRemove([key, keepKey(scope, id)]);
      for (const uri of paths) deleteOwnVideo(scopes, id, uri);
    }
    if (holds.has(scope) || wifiQueues.has(scope)) await drain(base, user); else changed();
  });
}

const SMART_CAPPED = 'Waiting for space under the storage cap';
/** Bytes each running save will take, held from its size check until its job has ended, so a stale row never hides them. */
const capReserved = new Map<string, number>();
/** Bytes a title holds on disk. A replacement adds its own file to the playable copy that stays until the replacement commits. */
function heldBytes(record: OfflineRecord, key: string) {
  const running = jobs.get(key)?.size ?? 0, reserved = capReserved.get(key) ?? 0;
  if (!record.replacement) return Math.max(savedBytes(record), record.complete || !record.paused ? record.size : 0, running, reserved);
  const { replacement } = record;
  return savedBytes(record) + (replacement.uri === record.uri ? 0 : Math.max(savedBytes(replacement), replacement.paused ? 0 : replacement.size, running, reserved));
}
/** Smart saves are admitted on an estimate, so the prepared size is checked before any transfer to keep them under the cap. */
async function overSmartCap(scope: string, key: string, size: number) {
  const cap = decode<{ capBytes?: unknown }>(await AsyncStorage.getItem(smartKey(scope)))?.capBytes;
  if (typeof cap !== 'number') return false;
  let used = size;
  for (const other of await recordsFor(scope)) {
    const otherKey = recordKey(scope, other.id);
    // The save's own playable copy stays on disk beside a replacement; its new bytes are `size`.
    if (otherKey !== key) used += heldBytes(other, otherKey);
    else if (other.replacement) used += savedBytes(other);
  }
  return used > cap;
}

function startDownload(base: string, user: MatroUser, saved: OfflineRecord) {
  const scopes = offlineScopes(base, user), scope = scopes[0], record = saved.replacement ?? saved;
  const key = recordKey(scope, record.id), controller = new AbortController(), { signal } = controller;
  const notice = offlineNotice(key, record.title);
  const route = offlinePath(record.id);
  const replacing = saved.replacement !== undefined;
  const writeReplacement = (write: () => Promise<void>) => serializeOfflineWrites(async () => {
    const exists = await AsyncStorage.getItem(key).catch(error => {
      if (oversized(error)) return true;
      throw error;
    });
    if (!exists) {
      controller.abort();
      throw new Error('The offline record moved to another scope.');
    }
    await write();
  });
  const persist = () => replacing
    ? writeReplacement(() => writeRecords([[key, withDownload(saved, record)]]))
    : writeRecords([[key, record]]);
  async function finish(next: DownloadRecord) {
    if (replacing) await writeReplacement(async () => {
      if (signal.aborted) return;
      await writeRecords([[key, completedDownload(next)]]);
      // A cleanup error must never put the previous row back. The old video goes only now that the new row is committed.
      for (const uri of new Set([saved.uri, record.uri])) {
        if (uri === next.uri) continue;
        try { deleteOwnVideo(scopes, saved.id, uri); } catch { /* The new copy is already playable. */ }
      }
    });
    else {
      const order = record.queueOrder;
      // Marked on the record itself, so a later makeManual write keeps it complete.
      Object.assign(record, completedDownload(next));
      try { await persist(); } catch (error) {
        Object.assign(record, { complete: false, state: 'downloading', queueOrder: order });
        throw error;
      }
    }
    if (signal.aborted) return;
    try { notice.done(); } catch { /* Notification failures cannot undo the completed row. */ }
  }
  const job: OfflineJob = {
    id: record.id, title: record.title, have: 0, size: 0, initial: 0, started: 0, prepared: record.prepared ?? null, controller, task: Promise.resolve(),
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
    const { size, version, type, sourceRevision } = preparation;
    const dir = savedDirectory(scope);
    const file = new File(dir, `${encodeURIComponent(record.id)}-${version}.${type === 'video/webm' ? 'webm' : 'mp4'}`);
    // A replacement that resolves to the playable copy's own file adds no bytes; otherwise its file sits beside the playable copy until it commits.
    const added = replacing && saved.uri === file.uri ? 0 : size;
    // Checked and reserved in the queue lock, so two smart saves can't both take the last room and a manual Save can't land in between.
    // Waiting on the lock stops at an abort, since pause, cancel and remove hold it while they wait for this job.
    const capped = isSmartBatch(record.batch) && await new Promise<boolean>((resolve, reject) => {
      const abort = () => reject(new Error('Cancelled.'));
      if (signal.aborted) return abort(); // An abort that came before the listener never fires it.
      signal.addEventListener('abort', abort, { once: true });
      editQueue(async () => {
        if (signal.aborted) return false;
        if (isSmartBatch(record.batch) && await overSmartCap(scope, key, added)) {
          Object.assign(record, { state: 'queued', paused: true, capped: true, size, prepared: undefined, progressAt: undefined, error: SMART_CAPPED });
          await persist();
          return true;
        }
        job.size = added; // Counted by smart saves preparing at the same time.
        capReserved.set(key, added);
        return false;
      }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
    if (capped) return;
    job.size = added;
    capReserved.set(key, added);
    Object.assign(record, { state: 'downloading', prepared: undefined, progressAt: undefined });
    if (replacing && saved.uri === file.uri) {
      // Different choices can resolve to the same direct-play file. Keep its video and captions untouched.
      if (saved.size !== size || !isSaved(saved)) throw new Error('The saved file no longer matches its version.');
      if (!signal.aborted) {
        const { replacement, ...original } = saved;
        await finish({ ...original, sourceRevision: sourceRevision ?? original.sourceRevision, choice: record.choice, batch: record.batch, batchLabel: record.batchLabel });
      }
      return;
    }
    const existed = file.exists, existing = existed ? file.size : 0;
    const obsolete = replacing ? record.uri !== saved.uri : savedBytes(record) < record.size;
    if (record.uri !== file.uri && obsolete) {
      deleteOwnVideo(scopes, record.id, record.uri);
    }
    // Pieces are written in order, so a short tail (a kill or a full disk mid-write) is the only damage: keep the whole pieces before it.
    const have = existing === size ? size : existing < size ? existing - existing % CHUNK : 0;

    const headers = await mediaHeaders(base);
    const info = await retrying(signal, () => inspect(base, record.id, signal, undefined, checkNetwork));
    const textTracks = info.embedded.filter(isTextCaption).length + info.uploaded.length + (info.files?.length ?? 0);
    const reserved = [...jobs.values()].reduce((bytes, other) => other === job ? bytes : bytes + other.size - other.have, 0);
    // Writes from `have` overwrite the partial tail, so only growth past the current file counts, plus room for the captions.
    if (have < size && size - existing + textTracks * CAPTION_BUDGET > Paths.availableDiskSpace - reserved) throw new DiskFullError();
    Object.assign(job, { have, size, prepared: null });
    // The batch owns the file only if it created it; an existing file, even an empty one, keeps its earlier owner.
    Object.assign(record, { uri: file.uri, size, have, version, sourceRevision, error: undefined, retryAt: undefined, capped: undefined,
      fileBatch: !existed ? record.batch : record.uri === file.uri ? record.fileBatch : undefined });
    // Save the path before writing so a kill or disk error leaves removable files.
    await persist();
    dir.create({ idempotent: true, intermediates: true });

    const captions: Info['embedded'] = [], uploads: Info['uploaded'] = [], files: NonNullable<Info['files']> = [];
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
    for (const track of info.uploaded) if (await caption('u' + track.id, uploadSubtitleIndex(track.id))) uploads.push(track);
    for (const track of info.files ?? []) if (await caption('f' + track.id, sidecarSubtitleIndex(track.id))) files.push(track);
    if (signal.aborted) return;
    const kept = { ...info, embedded: captions, uploaded: uploads, files, audio: keptAudio(info.audio, record.choice) };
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
      if (!job.started) Object.assign(job, { started: Date.now(), initial: start });
      record.have = job.have = start + bytes.length;
      await persist();
      notice.progress(record.have, size); changed();
    }
    if (signal.aborted) return;
    if (file.size !== size) throw new Error('The saved file did not reach its expected size.');
    await finish(record);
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
    void editQueue(() => { capReserved.delete(key); return drain(base, user); }).catch(() => {});
  });
}
