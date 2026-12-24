// Saved-for-offline files, kept apart from the browser: a key-value backend (IndexedDB in the page, a Map in tests) holds one
// record per title plus its pieces. A file is pulled in CHUNK-sized byte ranges, so a dropped connection resumes where it
// stopped instead of starting over, and nothing larger than one piece is ever held in memory while downloading.
import { CHUNK, PREFETCH_PIECES, chunkCount, chunkRange } from '../../../packages/core/client/offline-rules.js';
import { NO_SMART, isSmartBatch, planSmart, sameSmartRule } from '../../../packages/core/client/smart-plan.js';
import { compareEpisodes, groupTitles, normalizeProgress } from '../../../packages/core/client/watch-progress.js';
import { normalizeSavedWebSubtitles, uploadSubtitleIndex } from '../../../packages/core/client/subtitle-index.js';
export { CHUNK, chunkCount, chunkRange };
export const newRequestId = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');

export const metaKey = id => `meta:${id}`;
const SMART_SETTINGS = 'smart-settings';
const smartBatch = key => `smart:${key}`;
const showKey = item => item.groupId || item.group;
const storedBytes = record => Math.min((record.have || 0) * CHUNK, record.size || 0);
const chunkPrefix = id => `piece:${encodeURIComponent(id)}:`;
const chunkKey = (record, n) => record.transfer
  ? `${chunkPrefix(record.id)}${encodeURIComponent(record.version ?? '')}:${record.size}:${n}`
  : `chunk:${record.id}:${n}`; // Existing completed saves use these keys.
export { toVtt } from '../../../packages/core/client/subtitle-vtt.js';

export function memoryBackend() {
  const map = new Map();
  const access = data => ({
    get: async key => data.get(key), set: async (key, value) => { data.set(key, value); }, delete: async key => { data.delete(key); },
    keys: async prefix => [...data.keys()].filter(key => key.startsWith(prefix)),
  });
  let pending = Promise.resolve();
  return { ...access(map), transaction(_mode, run) {
    const work = pending.catch(() => {}).then(async () => {
      const copy = new Map(map), result = await run(access(copy));
      map.clear();
      for (const [key, value] of copy) map.set(key, value);
      return result;
    });
    pending = work;
    return work;
  } };
}

export function createStore(backend) {
  const meta = id => backend.get(metaKey(id));
  async function list(tx = backend) {
    const out = [];
    for (const key of await tx.keys('meta:')) { const record = await tx.get(key); if (record) out.push(record); }
    return out.sort((a, b) => !a.complete && !b.complete ? (a.queuedAt ?? 0) - (b.queuedAt ?? 0) || (a.order ?? 0) - (b.order ?? 0) : Number(!!a.complete) - Number(!!b.complete) || (b.savedAt ?? 0) - (a.savedAt ?? 0));
  }
  const update = (id, edit) => backend.transaction('readwrite', async tx => {
    const key = metaKey(id), previous = await tx.get(key), next = edit(previous);
    if (next && next !== previous) await tx.set(key, next);
    return next;
  });
  async function enqueueItems(tx, items, source) {
    const records = [], queuedAt = Date.now();
    for (const [index, { id, title, choice, batch, batchLabel }] of items.entries()) {
      const key = metaKey(id), previous = await tx.get(key);
      if (source === 'smart' && previous && previous.state !== 'capped') continue;
      const manual = source === 'manual' && isSmartBatch(previous?.batch);
      if (previous?.complete) {
        if (manual) await tx.set(key, { ...previous, batch, batchLabel });
        continue;
      }
      const record = previous?.requestId && resumable(previous) && !previous.error
        ? manual ? { ...previous, batch, batchLabel } : previous
        : { ...previous, id, title, choice: choice ?? previous?.choice,
          batch: batch ?? (manual ? undefined : previous?.batch), batchLabel: batchLabel ?? (manual ? undefined : previous?.batchLabel),
          state: 'queued', error: null, requestId: newRequestId(), queuedAt, order: index };
      if (record !== previous) await tx.set(key, record);
      records.push(record);
    }
    return records;
  }
  const enqueue = items => backend.transaction('readwrite', tx => enqueueItems(tx, items, 'manual'));
  const smartSettings = async (tx = backend) => (await tx.get(SMART_SETTINGS)) ?? NO_SMART;
  const updateSmart = ({ key, rule, capBytes }) => backend.transaction('readwrite', async tx => {
    const current = await smartSettings(tx);
    const next = { ...current, rules: { ...current.rules }, capBytes: capBytes === undefined ? current.capBytes : capBytes };
    if (key !== undefined) {
      if (rule) next.rules = { ...next.rules, [key]: rule };
      else delete next.rules[key];
      if (!sameSmartRule(current.rules[key], next.rules[key])) {
        next.skipped = Object.fromEntries(Object.entries(current.skipped || {}).filter(([, batch]) => batch !== smartBatch(key)));
      }
    }
    await tx.set(SMART_SETTINGS, next);
  });

  async function reconcileSmart(data) {
    const shows = Object.fromEntries(groupTitles(data.items.filter(item => item.kind === 'show'))
      .map(group => [showKey(group[0]), group.sort(compareEpisodes)]));
    const progress = normalizeProgress(data.progress || {});
    return backend.transaction('readwrite', async tx => {
      const settings = await smartSettings(tx);
      if (!Object.keys(settings.rules).length) return { records: [], capped: 0, removed: [] };
      const current = new Map((await list(tx)).map(record => [record.id, record]));
      const held = [...current.values()].map(record => ({
        id: record.id, batch: record.batch, complete: record.complete, capped: record.state === 'capped',
        bytes: resumable(record) || record.complete ? record.size || record.blockedBytes || 0 : storedBytes(record),
      }));
      const plan = planSmart({ shows, progress, preferences: data.preferences, settings, held, skipped: new Set(Object.keys(settings.skipped || {})),
        estimate: item => current.get(item.id)?.blockedBytes || item.size });
      for (const id of plan.remove) await deleteRecord(tx, current.get(id));
      const records = await enqueueItems(tx, plan.save.map(item => ({
        id: item.id, title: item.title, batch: smartBatch(showKey(item)),
        batchLabel: `Keeping ${data.metadata?.[showKey(item)]?.title || item.group} ready`,
      })), 'smart');
      return { records, capped: plan.capped, removed: plan.remove };
    });
  }

  async function changeBatch(batch, action) {
    return backend.transaction('readwrite', async tx => {
      const records = (await list(tx)).filter(record => record.batch === batch && !record.complete);
      if (action === 'resume') {
        return enqueueItems(tx, records.filter(record => ['paused', 'failed'].includes(record.state)), 'resume');
      }
      if (action === 'cancel' && records.length && isSmartBatch(batch)) await skipSmart(tx, records);
      for (const record of records) {
        if (action === 'cancel') await deleteRecord(tx, record);
        else await tx.set(metaKey(record.id), { ...record, state: 'paused', error: null });
      }
      return records;
    });
  }
  async function skipSmart(tx, records) {
    const settings = await smartSettings(tx);
    const skipped = { ...settings.skipped, ...Object.fromEntries(records.map(record => [record.id, record.batch])) };
    await tx.set(SMART_SETTINGS, { ...settings, skipped });
  }
  // Pulls every missing piece of `size` bytes through `fetchRange(start, end) -> Blob`. Pieces already stored are kept, so calling it
  // again after a failure resumes. Throws AbortError when `signal` fires, leaving the partial download in place.
  async function download({ id, size, type, version, sourceRevision, info, subtitles = {}, title = '', requestId, fetchRange, onProgress = () => {}, signal }) {
    const total = chunkCount(size), key = metaKey(id);
    const checkRequest = record => {
      if (requestId && (record?.requestId !== requestId || !resumable(record))) {
        throw new DOMException('Download paused.', 'AbortError');
      }
    };
    const record = await backend.transaction('readwrite', async tx => {
      const previous = await tx.get(key);
      if (previous?.complete && previous.version === version && previous.size === size) {
        if (!sourceRevision || previous.sourceRevision === sourceRevision) return previous;
        const updated = { ...previous, sourceRevision };
        await tx.set(key, updated);
        return updated;
      }
      checkRequest(previous);
      if (requestId && isSmartBatch(previous.batch)) {
        const { capBytes } = await smartSettings(tx);
        if (capBytes !== null) {
          const others = (await list(tx)).filter(record => record.id !== id);
          const used = others.reduce((total, record) => total + (resumable(record) ? (record.size || 0) : storedBytes(record)), 0);
          if (used + size > capBytes) {
            const capped = { ...previous, state: 'capped', blockedBytes: size };
            await tx.set(key, capped);
            return capped;
          }
        }
      }
      const same = previous?.transfer && previous.size === size && previous.version === version;
      if (!same && previous) await clearPieces(tx, previous);
      const next = { ...previous, id, size, type, version, sourceRevision, info, subtitles, title, chunks: total,
        transfer: same ? previous.transfer : newRequestId(), have: same ? previous.have : 0,
        complete: false, state: 'downloading', blockedBytes: undefined, savedAt: Date.now() };
      await tx.set(key, next);
      return next;
    });
    if (record.complete || record.state === 'capped') return record;
    const owned = async tx => {
      signal?.throwIfAborted();
      const current = await tx.get(key);
      if (current?.transfer !== record.transfer) throw new DOMException('Download changed in another tab.', 'AbortError');
      if (!current.complete) checkRequest(current);
      return current;
    };
    onProgress(Math.min(record.have * CHUNK, size), size);
    // Pieces are requested a few ahead of the one being stored, so the network doesn't idle while the disk works.
    const ahead = new Map();
    const request = n => {
      if (!ahead.has(n)) { const { start, end } = chunkRange(size, n), piece = fetchRange(start, end, got => onProgress(Math.min(size, start + got), size)); piece.catch(() => {}); ahead.set(n, piece); }
      return ahead.get(n);
    };
    for (let n = record.have; n < total; n++) {
      signal?.throwIfAborted();
      for (let k = n; k < Math.min(total, n + PREFETCH_PIECES); k++) request(k);
      const { start, end } = chunkRange(size, n), blob = await request(n); ahead.delete(n);
      if (blob.size !== end - start + 1) throw new Error('The server sent an incomplete piece.');
      await backend.transaction('readwrite', async tx => {
        const current = await owned(tx);
        if (current.have > n) return;
        await tx.set(chunkKey(current, n), blob);
        await tx.set(key, { ...current, have: n + 1 });
      });
      onProgress(end + 1, size);
    }
    return backend.transaction('readwrite', async tx => {
      const current = await owned(tx);
      if (current.complete) return current;
      for (let n = 0; n < total; n++) {
        const { start, end } = chunkRange(size, n);
        if ((await tx.get(chunkKey(current, n)))?.size !== end - start + 1) throw new Error('The saved file is missing a piece.');
      }
      const complete = { ...current, complete: true, state: 'complete', error: null, savedAt: Date.now() };
      await tx.set(key, complete);
      return complete;
    });
  }
  async function clearPieces(tx, record) {
    for (let n = 0; n < record.chunks; n++) await tx.delete(chunkKey(record, n));
  }
  async function deleteRecord(tx, record) {
    await clearPieces(tx, record);
    await tx.delete(metaKey(record.id));
  }
  // `unfinished` leaves a save that completed in the meantime alone, decided inside the same transaction.
  function remove(id, { skip = false, unfinished = false } = {}) {
    return backend.transaction('readwrite', async tx => {
      const record = await tx.get(metaKey(id));
      if (!record || (unfinished && record.complete)) return;
      if (skip && isSmartBatch(record.batch)) await skipSmart(tx, [record]);
      await deleteRecord(tx, record);
    });
  }
  // Read the metadata and pieces from one snapshot, so removal or replacement in another tab cannot split the read.
  function read(id) {
    return backend.transaction('readonly', async tx => {
      const record = await tx.get(metaKey(id));
      if (!record?.complete) return null;
      const parts = [];
      for (let n = 0; n < record.chunks; n++) {
        const part = await tx.get(chunkKey(record, n)), { start, end } = chunkRange(record.size, n);
        if (part?.size !== end - start + 1) return null;
        parts.push(part);
      }
      return { record, file: new Blob(parts, { type: record.type }) };
    });
  }
  // Bytes on this device: every stored piece, finished or not.
  async function usage() {
    let bytes = 0, titles = 0;
    for (const record of await list()) { titles += record.complete ? 1 : 0; bytes += storedBytes(record); }
    return { bytes, titles };
  }
  // A subtitle added on this device to a saved title (works with no connection).
  async function addSubtitle(id, key, track, text) {
    return Boolean(await update(id, record => {
      if (!record?.complete) return null;
      const list = record.info.subtitles;
      const subtitles = { ...record.subtitles, [key]: text };
      const kept = list.filter(other => {
        if (other.index !== track.index && track.uploaded && other.uploaded && other.uploadId === track.uploadId) {
          if (String(other.index) !== String(key) && !list.some(s => !s.uploaded && s.index === other.index)) delete subtitles[other.index];
          return false;
        }
        return other.index !== track.index;
      });
      return { ...record, info: { ...record.info, subtitles: [...kept, track] }, subtitles };
    }));
  }
  // Takes subtitles, with their text, out of a saved copy.
  async function dropSubtitles(id, gone) {
    await update(id, record => {
      const list = normalizeSavedWebSubtitles(record)?.info?.subtitles;
      const dropped = list?.filter(track => gone(track, list));
      if (!dropped?.length) return null;
      const next = normalizeSavedWebSubtitles(record), subtitles = { ...next.subtitles };
      for (const track of dropped) delete subtitles[track.index];
      return { ...next, info: { ...next.info, subtitles: list.filter(track => !dropped.includes(track)) }, subtitles };
    });
  }
  // A file added offline has a temporary index until the server has taken it.
  async function uploadedSubtitle(id, temporary, uploadId) {
    await update(id, record => {
      const list = record?.info?.subtitles, index = uploadSubtitleIndex(uploadId);
      if (!list?.some(track => track.index === temporary)) return null;
      const subtitles = { ...record.subtitles, [index]: record.subtitles?.[temporary] };
      delete subtitles[temporary];
      return { ...record, info: { ...record.info, subtitles: list.map(track => track.index === temporary ? { ...track, index, uploaded: true, uploadId } : track) }, subtitles };
    });
  }
  return { meta, list, enqueue, update, addSubtitle, dropSubtitles, uploadedSubtitle, download, remove, read, file: async id => (await read(id))?.file ?? null, usage,
    smartSettings, updateSmart, reconcileSmart, changeBatch };
}

export const resumable = record => ['queued', 'preparing', 'downloading'].includes(record?.state);
