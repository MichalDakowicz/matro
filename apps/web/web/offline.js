import { DOWNLOAD_SLOTS, RetryableDownloadError, fetchPiece, isTextCaption, keptAudio, offlinePath, optionalCaption, prepareDownload, retrying, withChoice } from '../../../packages/core/client/offline-rules.js';
import { isSmartBatch } from '../../../packages/core/client/smart-plan.js';
import { createStore, newRequestId, resumable } from './offline-store.js';
import { notify } from './alerts.js';
import { CAPPED_ERROR, SAVED_COPY, failedTitle, readyTitle } from '../../../packages/core/client/offline-copy.js';
import { ApiError, api } from './http.js';
import { copyRecoveryScope, copyStoredScope, scopeRange } from '../../../packages/browser-ui/recovery.js';
import { failure } from '../../../packages/core/client/playback-status.js';
import { failedPicks, mergePreferences, queuePicks } from '../../../packages/core/client/track-preferences.js';

const database = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('matro-saved-media', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('files');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const resultOf = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function transaction(mode, operation, scope = '') {
  const db = await database();
  try {
    const tx = db.transaction('files', mode), store = tx.objectStore('files');
    const completed = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    const work = async () => {
      try {
        return await operation({
          get: key => resultOf(store.get(scope + key)),
          set: (key, value) => resultOf(store.put(value, scope + key)),
          delete: key => resultOf(store.delete(scope + key)),
          keys: async prefix => (await resultOf(store.getAllKeys(IDBKeyRange.bound(scope + prefix, scope + prefix + '\uffff')))).map(key => key.slice(scope.length)),
        });
      } catch (error) {
        try { tx.abort(); } catch { /* The transaction already finished. */ }
        throw error;
      }
    };
    const [result] = await Promise.all([work(), completed]);
    return result;
  } finally { db.close(); }
}
async function change(mode, operation) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('files', mode);
      const action = operation(transaction.objectStore('files'));
      transaction.oncomplete = () => resolve(action.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
const db = {
  get: key => transaction('readonly', tx => tx.get(key)),
  set: (key, value) => transaction('readwrite', tx => tx.set(key, value)),
  delete: key => transaction('readwrite', tx => tx.delete(key)),
  keys: prefix => transaction('readonly', tx => tx.keys(prefix)),
};
export const accountScope = user => `account-v2:${user.accountKey || `legacy:${user.id}:${user.username}`}`;
const activeKey = 'active-account-scope';
export async function migrateLegacyScope(user) {
  if (!user.legacyScope || !user.accountKey) return;
  const oldScope = `account:${user.id}:${user.username}`, newScope = accountScope(user);
  const from = `account:${user.id}:${encodeURIComponent(user.username)}:`, to = newScope + ':';
  const finishRecovery = await copyRecoveryScope(localStorage, oldScope, newScope);
  await change('readwrite', store => copyStoredScope(store, from, to,
    (value, key) => key === 'library' ? { ...value, user } : value,
    () => {
      const active = store.get(activeKey);
      active.onsuccess = () => { if (active.result === from) store.put(to, activeKey); };
      store.delete(scopeRange(from));
    }));
  await finishRecovery();
}
export const networkLost = error => error instanceof TypeError || error instanceof ApiError && error.status >= 500;
// A refusal that trying again cannot fix.
const refused = error => error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status) && error.code !== 'account-changed';
// What the server's subtitles show after their name.
export const KIND = { full: '', forced: ' (forced)', sdh: ' (SDH)' };
export async function lastOfflineUser() {
  const scope = await db.get(activeKey);
  if (!scope?.startsWith('account-v2:')) return null;
  const library = await db.get(scope + 'library'), records = await db.keys(scope + 'meta:');
  const user = library?.user;
  return records.length && user?.accountKey && `${accountScope(user)}:` === scope ? user : null;
}
export const forgetOfflineSession = () => db.delete(activeKey);

export function mergeProgress(previous, incoming) {
  const merged = { ...previous };
  for (const [id, entry] of Object.entries(incoming || {})) {
    if (!entry) continue;
    const other = merged[id], order = (entry.updated || 0) - (other?.updated || 0);
    if (!other || order > 0 || (order === 0 && (!other.hidden || entry.hidden))) {
      merged[id] = other?.hidden && entry.hidden === undefined ? { ...entry, hidden: true } : entry;
    }
  }
  return merged;
}

export function createOffline(user, { inspect, subtitlePath, sendSubtitle, saveTracks, onChosen, onSmartSaved, backend: given } = {}) {
  const scope = `${accountScope(user)}:`;
  const backend = given || {
    get: key => db.get(scope + key), set: (key, value) => db.set(scope + key, value), delete: key => db.delete(scope + key),
    keys: async prefix => (await db.keys(scope + prefix)).map(key => key.slice(scope.length)),
    transaction: (mode, operation) => transaction(mode, operation, scope),
  };
  const store = createStore(backend), jobs = new Map(), listeners = new Set();
  const emit = () => { for (const notify of listeners) notify(); };
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`matro-offline:${scope}`) : null;
  if (channel) channel.onmessage = ({ data }) => { if (Array.isArray(data)) void abortRecords(data); emit(); };
  const urls = new Map();
  const withLock = (key, options, run) => navigator.locks
    ? navigator.locks.request(scope + key, options, run) : run();
  const updateJob = (record, edit) => store.update(record.id, current =>
    current?.requestId === record.requestId && resumable(current) ? edit(current) : null);
  const paused = () => new DOMException('Download paused.', 'AbortError');
  let running = 0, stopped = false, capped = 0;

  async function runJob(job) {
    const { item, controller: { signal } } = job, { id, requestId, choice } = item;
    const current = await updateJob(item, record => ({ ...record, state: 'preparing', error: null }));
    if (!current) {
      if ((await store.meta(id))?.complete) return;
      throw paused();
    }
    signal.throwIfAborted();
    job.active = true; emit();
    const root = offlinePath(id);
    try {
      let info = await retrying(signal, () => inspect(id, { signal, deadline: true }));
      const status = await prepareDownload(signal, () => api('GET', withChoice(root, choice), undefined, { signal, deadline: true }), progress => {
        job.prepared = progress ?? null; emit();
      }, { stallWithoutProgress: false });
      job.prepared = null;
      const texts = {}, tracks = [];
      const send = (path, headers, requestSignal) => fetch(path, { credentials: 'same-origin', signal: requestSignal, headers });
      for (const track of info.subtitles) {
        if (!isTextCaption(track) || (choice?.subtitles && !choice.subtitles.includes(track.index))) continue;
        const caption = await optionalCaption(requestSignal => send(subtitlePath(id, track.index), {}, requestSignal), signal);
        if (caption !== undefined) { texts[track.index] = caption; tracks.push(track); }
      }
      const burnedSubtitle = info.subtitles.find(track => track.index === choice?.burn);
      info = { ...info, audio: keptAudio(info.audio, choice), subtitles: tracks, burnedSubtitle, offlineQuality: choice?.quality || 'original', qualities: [] };
      let first = true;
      const fetchRange = async (start, end) => new Blob([await fetchPiece(send, root, status, { start, end }, signal, choice)]);
      const saved = await store.download({ id, ...status, info, subtitles: texts, title: item.title, requestId, fetchRange, signal,
        onProgress(have, size) {
          if (first) { first = false; job.started = Date.now(); job.initial = have; }
          Object.assign(job, { have, size }); emit();
        } });
      if (saved.state === 'capped') throw new Error(CAPPED_ERROR);
      void notify(readyTitle(item.title), SAVED_COPY.readyBody);
      if (isSmartBatch(saved.batch)) onSmartSaved?.();
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') {
        const retries = error instanceof RetryableDownloadError || networkLost(error);
        await updateJob(item, record => ({ ...record, state: retries ? record.state : 'failed', error: failure(error) }));
        if (!retries) void notify(failedTitle(item.title), failure(error));
      }
      throw error;
    }
  }

  function pump() {
    if (stopped) return;
    for (const job of jobs.values()) {
      if (running >= DOWNLOAD_SLOTS) break;
      if (job.running) continue;
      job.running = true; running++;
      const { id } = job.item, { signal } = job.controller;
      void Promise.resolve().then(() => withLock(`download:${id}`, { signal }, () => runJob(job)))
        .finally(() => {
          job.controller.abort();
          running--; jobs.delete(id); emit(); pump();
        }).then(job.resolve, job.reject);
    }
  }
  function schedule(record) {
    if (stopped) return Promise.reject(paused());
    const previous = jobs.get(record.id);
    if (previous) return previous.item.requestId === record.requestId ? previous.done
      : previous.done.catch(() => {}).then(() => schedule(record));
    const job = { item: record, controller: new AbortController(), have: 0, size: 0, prepared: null };
    job.done = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    jobs.set(record.id, job);
    emit(); pump();
    return job.done;
  }
  const scheduleQueued = records => { for (const record of records) void schedule(record).catch(() => {}); };
  async function enqueue(items) {
    const records = await store.enqueue(items);
    const outcomes = await Promise.allSettled(records.map(schedule));
    const failure = outcomes.find(result => result.status === 'rejected' && result.reason.name !== 'AbortError')
      || outcomes.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
  async function resume() {
    const records = (await store.list()).filter(record => resumable(record) && !jobs.has(record.id))
      .sort((a, b) => a.queuedAt - b.queuedAt || a.order - b.order);
    scheduleQueued(records);
  }
  async function abortRecords(records) {
    const stopping = [];
    for (const { id, requestId } of records) {
      const job = jobs.get(id);
      if (!job || job.item.requestId !== requestId) continue;
      job.controller.abort();
      if (!job.running) { jobs.delete(id); job.reject(paused()); }
      stopping.push(job.done.catch(() => {}));
    }
    await Promise.all(stopping);
  }
  async function stopRecords(records) {
    channel?.postMessage(records.map(({ id, requestId }) => ({ id, requestId })));
    await abortRecords(records);
  }
  async function cancel(id) {
    const record = await store.update(id, current => resumable(current) ? { ...current, state: 'paused', error: null } : null);
    if (record) await stopRecords([record]);
    emit();
  }
  async function changeBatch(batch, action) {
    const records = await store.changeBatch(batch, action);
    if (action === 'resume') scheduleQueued(records);
    else await stopRecords(records);
    emit();
  }
  async function reconcileSmart(data) {
    if (stopped) return;
    const plan = await store.reconcileSmart(data);
    capped = plan.capped;
    scheduleQueued(plan.records);
    emit();
  }
  let pending = Promise.resolve();
  const serialize = task => { const next = pending.catch(() => {}).then(task); pending = next; return next; };
  async function library() {
    const saved = await backend.get('library');
    if (!saved) throw new Error('Connect to your Matro server to load the library.');
    const records = await store.list(), ids = new Set(records.filter(record => record.complete).map(record => record.id));
    const queued = await backend.get('pending');
    return { ...saved, preferences: await withQueued(saved.preferences), progress: mergeProgress(saved.progress, queued?.progress), items: saved.items.filter(item => ids.has(item.id)), folders: [], metadataEnabled: false };
  }
  // A queued upload's temporary index, from its key.
  const temporaryIndex = key => Number(key.slice('upload:'.length));
  const picks = () => backend.get('picks');
  // Preferences plus the picks and the subtitles added here that the server has not taken yet; its copy cannot know them.
  // `earlier`: the picks that waited when it was asked; they may have reached it just after it answered.
  async function withQueued(preferences, earlier) {
    let next = preferences;
    for (const waiting of [earlier, await picks()]) if (waiting) next = mergePreferences(next || {}, { tracks: waiting.tracks });
    for (const { key, id, chosen } of await subtitleUploads()) {
      if (chosen) next = mergePreferences(next || {}, { tracks: { [chosen]: { added: { [id]: temporaryIndex(key) } } } });
    }
    return next;
  }
  // A choice reaches the saved library and the queue for the server at once. A queued upload remembers the title entry that points at it.
  const rememberPreferences = patch => backend.transaction('readwrite', async tx => {
    const saved = await tx.get('library');
    if (saved) await tx.set('library', { ...saved, preferences: mergePreferences(saved.preferences || {}, patch) });
    if (patch.tracks) await tx.set('picks', queuePicks(await tx.get('picks'), patch.tracks));
    else if (patch.tracks === null) await tx.delete('picks');
    for (const key of await tx.keys('upload:')) {
      const upload = await tx.get(key);
      let chosen = patch.tracks === null ? undefined : upload.chosen;
      for (const [title, choice] of Object.entries(patch.tracks || {})) {
        if (choice.added && upload.id in choice.added) chosen = choice.added[upload.id] === temporaryIndex(key) ? title : undefined;
      }
      if (chosen !== upload.chosen) await tx.set(key, { ...upload, chosen });
    }
  });
  // Sends every waiting pick. `loading`: the server has just sent its library, so a failure counts towards giving them up.
  const sendPicks = ({ loading = false } = {}) => withLock('picks', {}, async () => {
    const waiting = await picks();
    if (!waiting) return;
    const settle = keep => backend.transaction('readwrite', async tx => {
      if ((await tx.get('picks'))?.revision !== waiting.revision) return; // Another pick joined them meanwhile.
      if (keep) await tx.set('picks', keep); else await tx.delete('picks');
    });
    try { if (!await saveTracks(waiting.tracks)) return; } // Nothing was sent: this page is offline.
    catch (error) {
      if (refused(error)) await settle(); else if (loading) await settle(failedPicks(waiting));
      throw error;
    }
    await settle();
  });
  async function savePicks(tracks) {
    await rememberPreferences({ tracks });
    // Only a refusal is worth telling: after anything else they are still queued.
    await sendPicks().catch(error => { if (error instanceof ApiError && !networkLost(error)) throw error; });
  }
  return {
    picks, withQueued, rememberPreferences, savePicks, sendPicks,
    store, enqueue, resume, library, cancel, jobs, changeBatch, reconcileSmart,
    get capped() { return capped; },
    async updateSmart(change) { await store.updateSmart(change); emit(); },
    shutdown() {
      stopped = true;
      channel?.close();
      for (const job of jobs.values()) {
        job.controller.abort();
        if (!job.running) { jobs.delete(job.item.id); job.reject(paused()); }
      }
    },
    async remember(data) { await backend.set('library', data); await db.set(activeKey, scope); },
    async cachedProgress() {
      const [saved, queued] = await Promise.all([backend.get('library'), backend.get('pending')]);
      return { items: saved?.items || [], progress: mergeProgress(saved?.progress, queued?.progress) };
    },
    queue: ({ progress }) => backend.transaction('readwrite', async tx => {
      const previous = await tx.get('pending');
      await tx.set('pending', { progress: mergeProgress(previous?.progress, progress), revision: newRequestId() });
    }),
    sync: save => withLock('progress', {}, async () => {
      const body = await backend.get('pending');
      if (!body) return false;
      await save({ progress: body.progress });
      await backend.transaction('readwrite', async tx => {
        const current = await tx.get('pending');
        if (current?.revision === body.revision) await tx.delete('pending');
      });
      return true;
    }),
    async playback(id) {
      const meta = await store.meta(id);
      if (!meta?.complete) return null;
      const version = meta.transfer ?? meta.savedAt;
      const cached = urls.get(id);
      if (cached?.version === version) return { ...meta, url: cached.url };
      const saved = await store.read(id);
      if (!saved) return null;
      const { record, file } = saved, readVersion = record.transfer ?? record.savedAt;
      if (urls.get(id)?.version !== readVersion) {
        if (urls.has(id)) URL.revokeObjectURL(urls.get(id).url);
        urls.set(id, { url: URL.createObjectURL(file), version: readVersion });
      }
      return { ...record, url: urls.get(id).url };
    },
    release(keep) {
      for (const [id, { url }] of urls) if (url !== keep?.split('#')[0]) { URL.revokeObjectURL(url); urls.delete(id); }
    },
    async remove(id, { unfinished = false } = {}) {
      await cancel(id); await jobs.get(id)?.done.catch(() => {});
      await store.remove(id, { skip: true, unfinished }); emit();
    },
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async queueSubtitle(id, track, text, body, query) {
      await backend.set(`upload:${track.index}`, { id, body, query, queuedAt: Date.now() });
      if (text) await store.addSubtitle(id, track.index, track, text);
      emit();
    },
    subtitleUploads,
    // A deleted subtitle leaves every saved copy, and a saved copy keeps only the added ones its server still lists.
    async forgetUpload(uploadId) {
      for (const record of await store.list()) await store.dropSubtitles(record.id, track => track.uploadId === uploadId);
    },
    async keepUploads(id, uploadIds) {
      const waiting = new Set((await subtitleUploads()).map(upload => temporaryIndex(upload.key)));
      // A file added offline and saved by 0.9.x keeps its temporary index: it goes only once the copy has the server's.
      await store.dropSubtitles(id, (track, list) => track.uploaded ? !uploadIds.includes(track.uploadId)
        : track.index < 0 && !waiting.has(track.index) && list.some(other => other.uploaded && !other.found && other.addedBy === user.username && other.language === track.language
          && Object.values(KIND).some(suffix => other.title === track.title + suffix)));
    },
    flushSubtitles: () => serialize(() => withLock('uploads', {}, flushSubtitles)),
    retrySubtitle: key => serialize(() => withLock('uploads', {}, async () => {
      const upload = await backend.get(key);
      if (!upload) return;
      const queued = { ...upload, error: null };
      await backend.set(key, queued);
      await uploadSubtitle(key, queued);
      emit();
    })),
    discardSubtitle: key => serialize(() => withLock('uploads', {}, async () => {
      const upload = await backend.get(key);
      if (upload) await store.dropSubtitles(upload.id, track => track.index === temporaryIndex(key));
      await backend.delete(key); emit();
    })),
  };

  async function subtitleUploads() {
    const uploads = await Promise.all((await backend.keys('upload:')).map(async key => {
      const upload = await backend.get(key);
      return upload && { ...upload, key };
    }));
    return uploads.filter(Boolean).sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0));
  }
  async function flushSubtitles() {
    for (const { key, ...upload } of await subtitleUploads()) {
      if (!upload.error) await uploadSubtitle(key, upload);
    }
    emit();
  }
  async function uploadSubtitle(key, upload) {
    let sent;
    try { sent = await sendSubtitle(upload); }
    catch (error) {
      if (refused(error)) {
        await backend.set(key, { ...upload, error: failure(error) });
      }
      return;
    }
    // The saved copy knows it by the server's id from now on, so deleting it there reaches this copy too.
    if (sent?.subtitle) {
      const chosen = (await backend.get(key))?.chosen;
      if (chosen) {
        // One transaction lets go of the upload and queues the pick of the server's id, so no failure here loses the choice.
        const tracks = { [chosen]: { added: { [upload.id]: sent.subtitle.id } } };
        await savePicks(tracks).catch(() => {});
        onChosen?.({ tracks });
      }
      await store.uploadedSubtitle(upload.id, temporaryIndex(key), sent.subtitle.id);
    }
    await backend.delete(key);
  }
}
