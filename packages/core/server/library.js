const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { scan, idFor } = require('./scan');
const { firstSeasonOf } = require('../media-scan.cjs');
const { editionFilename, sanitizeEditionLabel, verifyEditionMerge, findMatchingSidecars, executeEditionMoves, migrateUserStateIds } = require('../attach-editions-fs.cjs');
const { probe } = require('./media');
const { HttpError } = require('./http');
const { tx } = require('./db');

const contains = (root, file) => {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
const maxRemovedShare = 0.25;
const minute = 60 * 1000;
const scanTimedOut = 'Folder scan timed out. Existing titles were kept.';
const probeUnavailable = failures => failures >= 3
  ? new HttpError(422, 'This file could not be read. It may be damaged or unsupported.')
  : new HttpError(503, 'This file is temporarily unreadable. Try again in a moment.');
const sourceChanged = () => new HttpError(503, 'This file changed during inspection. Try again after the library refreshes.');

const fingerprintOf = stat => [stat.size, stat.mtimeNs, stat.ino || ''].join(':');

async function sourceStat(file) {
  const stat = await fs.stat(file, { bigint: true });
  if (!stat.isFile()) throw new Error('The media path is no longer a file.');
  return { size: Number(stat.size), mtime: Number(stat.mtimeMs), fingerprint: fingerprintOf(stat) };
}

// `autoProbe: false` is for one-shot tools such as the CLI, which should exit instead of probing every file.
function createLibrary(db, {
  autoProbe = true, excludedFiles, onChange, onFoldersChanged, onScan, onScanned, onProbed, probeFile = probe, scanTimeoutMs = minute
} = {}) {
  const q = {
    folders: db.prepare('SELECT id, path, added, (SELECT COUNT(*) FROM active_items WHERE folder_id = f.id) AS items FROM active_folders f ORDER BY path'),
    roots: db.prepare('SELECT id, path, canonical_path FROM active_folders ORDER BY length(path), path'),
    folder: db.prepare('SELECT * FROM active_folders WHERE id = ?'),
    byPath: db.prepare('SELECT * FROM folders WHERE path = ?'),
    addFolder: db.prepare(`INSERT INTO folders (path, canonical_path, added) VALUES (?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET removed = 0, canonical_path = excluded.canonical_path, added = excluded.added RETURNING id`),
    dropFolder: db.prepare('UPDATE folders SET removed = 1 WHERE id = ? AND removed = 0'),
    moveItem: db.prepare('UPDATE items SET folder_id = ? WHERE id = ?'),
    existing: db.prepare('SELECT id, path FROM active_items WHERE folder_id = ?'),
    showGroups: db.prepare("SELECT DISTINCT group_id FROM items WHERE folder_id = ? AND kind = 'show'"),
    // Catalogs from before fingerprints keep their probes while size and mtime still match.
    upsert: db.prepare(`INSERT INTO items (id, folder_id, path, title, group_id, group_title, year, kind, season, episode, size, mtime, added, fingerprint, edition_group, edition_label, season_group)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET folder_id = excluded.folder_id, title = excluded.title, group_id = excluded.group_id, group_title = excluded.group_title,
        year = excluded.year, kind = excluded.kind, season = excluded.season, episode = excluded.episode, removed = 0,
        probe = CASE WHEN (items.fingerprint = excluded.fingerprint OR (items.fingerprint IS NULL AND items.size = excluded.size AND items.mtime = excluded.mtime)) THEN items.probe END,
        duration = CASE WHEN (items.fingerprint = excluded.fingerprint OR (items.fingerprint IS NULL AND items.size = excluded.size AND items.mtime = excluded.mtime)) THEN items.duration END,
        probe_failures = CASE WHEN items.fingerprint = excluded.fingerprint THEN items.probe_failures ELSE 0 END,
        probe_error = CASE WHEN items.fingerprint = excluded.fingerprint THEN items.probe_error END,
        probed_at = CASE WHEN items.fingerprint = excluded.fingerprint THEN items.probed_at END,
        retry_probe_after = CASE WHEN items.fingerprint = excluded.fingerprint THEN items.retry_probe_after END,
        edition_group = excluded.edition_group, edition_label = excluded.edition_label, season_group = excluded.season_group,
        size = excluded.size, mtime = excluded.mtime, fingerprint = excluded.fingerprint
      WHERE items.removed = 1 OR items.folder_id != excluded.folder_id OR items.title != excluded.title
        OR items.group_id != excluded.group_id OR items.group_title != excluded.group_title OR items.year IS NOT excluded.year
        OR items.kind != excluded.kind OR items.season IS NOT excluded.season OR items.episode IS NOT excluded.episode
        OR items.edition_group IS NOT excluded.edition_group OR items.edition_label IS NOT excluded.edition_label OR items.season_group IS NOT excluded.season_group
        OR items.fingerprint IS NOT excluded.fingerprint`),
    dropItem: db.prepare('UPDATE items SET removed = 1 WHERE id = ?'),
    item: db.prepare('SELECT * FROM active_items WHERE id = ?'),
    preludes: db.prepare('SELECT group_id, item_id FROM show_preludes'),
    preludeByGroup: db.prepare('SELECT group_id, item_id FROM show_preludes WHERE group_id = ?'),
    preludesByItem: db.prepare('SELECT group_id, item_id FROM show_preludes WHERE item_id = ?'),
    showEpisodes: db.prepare("SELECT id, group_title, season, season_group FROM active_items WHERE kind = 'show' AND group_id = ?"),
    setPrelude: db.prepare(`INSERT INTO show_preludes (group_id, item_id, created) VALUES (?, ?, ?)
      ON CONFLICT(group_id) DO UPDATE SET item_id = excluded.item_id, created = excluded.created`),
    deletePrelude: db.prepare('DELETE FROM show_preludes WHERE group_id = ?'),
    deletePreludeByItem: db.prepare('DELETE FROM show_preludes WHERE item_id = ? AND group_id != ?'),
    deleteRemovedByIdOrPath: db.prepare('DELETE FROM items WHERE removed = 1 AND (id = ? OR path = ?)'),
    insertMigratedItem: db.prepare(`INSERT INTO items (id, folder_id, path, title, group_id, group_title, year, kind, season, episode, size, mtime, added, duration, probe, removed, fingerprint, probe_failures, probe_error, probed_at, retry_probe_after, edition_group, edition_label, season_group, probe_stale)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`),
    moveSubtitles: db.prepare('UPDATE subtitles SET item_id = ? WHERE item_id = ?'),
    copyMnemoWatches: db.prepare('INSERT OR IGNORE INTO mnemo_recent_watches (user_id, item_id, recorded_at) SELECT user_id, ?, recorded_at FROM mnemo_recent_watches WHERE item_id = ?'),
    deleteMnemoWatches: db.prepare('DELETE FROM mnemo_recent_watches WHERE item_id = ?'),
    allUserStates: db.prepare('SELECT user_id, data, updated FROM user_state'),
    updateUserState: db.prepare('UPDATE user_state SET data = ?, updated = ?, revision = revision + 1 WHERE user_id = ?'),
    activeByPath: db.prepare('SELECT id FROM active_items WHERE path = ?'),
    setProbe: db.prepare(`UPDATE items SET probe = ?, duration = ?, probe_stale = 0, probe_failures = 0, probe_error = NULL, probed_at = ?, retry_probe_after = NULL
      WHERE id = ? AND fingerprint IS ? AND removed = 0`),
    setProbeFailure: db.prepare(`UPDATE items SET probe_failures = ?, probe_error = ?, probed_at = ?, retry_probe_after = ?
      WHERE id = ? AND fingerprint IS ? AND removed = 0`),
    unprobed: db.prepare(`SELECT rowid, id, path, fingerprint, probe_failures FROM items
      WHERE rowid > ? AND removed = 0 AND (probe IS NULL OR probe_stale = 1) AND COALESCE(retry_probe_after, 0) <= ? ORDER BY rowid LIMIT 1`),
    nextRetry: db.prepare(`SELECT MIN(retry_probe_after) AS at FROM items
      WHERE removed = 0 AND (probe IS NULL OR probe_stale = 1) AND retry_probe_after > ?`)
  };
  const state = { scanning: false, probing: false, lastScan: null, revision: randomUUID() };
  const pending = new Map(), queuedScans = new Map(), scanErrors = new Map();
  const reading = new Set();
  let scanQueue = Promise.resolve(), scanningFolder = false;
  let allFoldersScan, folderAdds = Promise.resolve(), probeAgain = false, retryTimer;
  const changed = () => { state.revision = randomUUID(); onChange?.(); };

  async function readSnapshot(root, knownShows) {
    // A native read can remain blocked after our deadline. Leave at most one
    // such read per root behind in the filesystem thread pool.
    if (reading.has(root)) throw new Error(scanTimedOut);
    reading.add(root);
    const controller = new AbortController(), { signal } = controller;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(scanTimedOut);
        controller.abort(error);
        reject(error);
      }, scanTimeoutMs).unref();
    });
    const progress = () => {
      signal.throwIfAborted();
      timer.refresh();
    };
    const read = (async () => {
      const rows = await scan(root, excludedFiles, knownShows, {
        signal, readdir: (dir, options) => { progress(); return fs.readdir(dir, options); }
      });
      const live = [];
      for (const row of rows) {
        progress();
        const stat = await sourceStat(row.path).catch(() => null);
        if (stat) live.push([row, stat]);
      }
      return { rows, live };
    })().finally(() => reading.delete(root));
    try { return await Promise.race([read, deadline]); }
    finally { clearTimeout(timer); }
  }

  async function refreshScannedMetadata(folderId) {
    if (await onScan?.(folderId).catch(() => false)) changed();
    onScanned?.();
  }

  async function scanFolder(folderId) {
    const folder = q.folder.get(folderId);
    if (!folder) return { ok: false, error: 'Folder was removed from the library.' };
    let rows, live;
    const knownShows = new Set(q.showGroups.all(folderId).map(row => row.group_id));
    try { ({ rows, live } = await readSnapshot(folder.path, knownShows)); }
    catch (error) { return { folder: folder.path, ok: false, error: error.code === 'ENOENT' ? 'Folder is not available.' : error.message }; }
    const known = new Set(q.existing.all(folderId).map(row => row.id));
    const previousCount = known.size;
    const now = Date.now();
    if (q.folder.get(folderId)?.added !== folder.added) return { folder: folder.path, ok: false, error: 'Folder was removed from the library.' };
    for (const [row] of live) known.delete(row.id);
    let error;
    if (live.length !== rows.length) error = 'Some media files could not be read. Existing titles were kept.';
    else if (previousCount && !live.length) error = 'No media files were found. Existing titles were kept.';
    else if (known.size > Math.max(1, previousCount * maxRemovedShare)) error = 'More than 25% of this folder is missing. Existing titles were kept.';
    let catalogChanged = false;
    tx(db, () => {
      for (const [row, stat] of live) {
        const result = q.upsert.run(row.id, folderId, row.path, row.title, row.groupId, row.groupTitle, row.year,
          row.kind, row.season, row.episode, stat.size, stat.mtime, now, stat.fingerprint, row.editionGroup, row.editionLabel, row.seasonGroup);
        catalogChanged ||= result.changes > 0;
      }
      if (!error) for (const id of known) { q.dropItem.run(id); catalogChanged = true; }
    });
    if (catalogChanged) changed();
    if (autoProbe) probeSoon();
    if (error) return { folder: folder.path, ok: false, error, items: q.existing.all(folderId).length, removed: 0 };
    void refreshScannedMetadata(folderId).catch(() => {});
    return { folder: folder.path, ok: true, items: live.length, removed: known.size };
  }
  function rescan(folderId) {
    const queued = queuedScans.get(folderId);
    if (queued) return queued;
    // Calls can share a scan that has not read the folder yet. A change during
    // an active scan can queue one follow-up to catch changes to its snapshot.
    const task = scanQueue.then(() => {
      queuedScans.delete(folderId);
      scanningFolder = true;
      return scanFolder(folderId);
    }).then(result => {
      if (q.folder.get(folderId)) {
        if (result.ok) scanErrors.delete(folderId);
        else scanErrors.set(folderId, { folder: result.folder, error: result.error });
      }
      state.lastScanAt = Date.now();
      return result;
    }, error => {
      const folder = q.folder.get(folderId);
      if (folder) scanErrors.set(folderId, { folder: folder.path, error: 'Unexpected error while scanning folder.' });
      state.lastScanAt = Date.now();
      throw error;
    }).finally(() => { scanningFolder = false; });
    queuedScans.set(folderId, task);
    scanQueue = task.catch(() => {});
    return task;
  }
  function rescanAll() {
    if (allFoldersScan) return allFoldersScan;
    state.scanning = true;
    allFoldersScan = (async () => {
      const results = [];
      for (const folder of q.folders.all()) results.push(await rescan(folder.id));
      state.lastScan = { at: Date.now(), results };
      state.lastScanAt = state.lastScan.at;
      return state.lastScan;
    })().finally(() => { state.scanning = false; allFoldersScan = null; });
    return allFoldersScan;
  }

  const canonicalRoots = () => Promise.all(q.roots.all().map(async folder => ({
    ...folder, canonical: await fs.realpath(folder.path).catch(() => folder.canonical_path ?? folder.path)
  })));

  async function addFolder(input) {
    const resolved = path.resolve(String(input || ''));
    const added = folderAdds.then(async () => {
      let canonical, stat;
      try { canonical = await fs.realpath(resolved); stat = await fs.stat(canonical); }
      catch { throw new HttpError(400, 'That folder does not exist on the server.'); }
      if (!stat.isDirectory()) throw new HttpError(400, 'That path is not a folder.');
      for (const folder of await canonicalRoots()) {
        if (!q.folder.get(folder.id)) continue;
        if (contains(folder.canonical, canonical) && contains(canonical, folder.canonical)) {
          throw new HttpError(409, 'That folder is already in the library.');
        }
        if (contains(folder.path, resolved) || contains(resolved, folder.path) ||
            contains(folder.canonical, canonical) || contains(canonical, folder.canonical)) {
          throw new HttpError(409, 'That folder overlaps a folder already in the library.');
        }
      }
      // Keep the registered path for file IDs, even when it is a symlink or a junction.
      const previous = q.byPath.get(resolved);
      return q.addFolder.get(resolved, canonical, Math.max(Date.now(), (previous?.added ?? 0) + 1));
    });
    folderAdds = added.catch(() => {});
    const { id } = await added;
    onFoldersChanged?.();
    changed();
    return { id, ...await rescan(id) };
  }

  async function coveringFolder(input) {
    const direct = q.byPath.get(input);
    if (direct?.removed === 0) return direct;
    const canonical = await fs.realpath(input).catch(() => null);
    if (!canonical) return undefined;
    return (await canonicalRoots()).find(folder => contains(folder.canonical, canonical) && q.folder.get(folder.id));
  }

  function removeFolder(id) {
    const removed = tx(db, () => {
      if (!q.dropFolder.run(id).changes) return false;
      const remaining = q.roots.all();
      for (const item of q.existing.all(id)) {
        // Older catalogs could register overlapping roots. Keep items still covered by one.
        const owner = remaining.find(folder => contains(folder.path, item.path));
        if (owner) q.moveItem.run(owner.id, item.id);
        else q.dropItem.run(item.id);
      }
      return true;
    });
    if (removed) { scanErrors.delete(id); onFoldersChanged?.(); changed(); }
  }

  // Durations and codecs come from ffprobe, filled in one file at a time so a big scan does not starve playback.
  async function inspectSource(item) {
    let before, info, failure;
    try { before = await sourceStat(item.path); } catch (error) { failure = error; }
    if (before) {
      if (item.fingerprint && before.fingerprint !== item.fingerprint) throw sourceChanged();
      let after;
      try { info = await probeFile(item.path); } catch (error) { failure = error; }
      try { after = await sourceStat(item.path); } catch (error) { failure = error; }
      if (after && before.fingerprint !== after.fingerprint) throw sourceChanged();
    }
    const now = Date.now();
    if (failure) {
      const failures = item.probe_failures + 1;
      const retryAfter = now + Math.min(60, 2 ** (failures - 1)) * minute;
      if (!q.setProbeFailure.run(failures, String(failure.message || failure).slice(0, 1000), now, retryAfter, item.id, item.fingerprint).changes) throw sourceChanged();
      throw probeUnavailable(failures);
    }
    if (!q.setProbe.run(JSON.stringify(info), info.duration || null, now, item.id, item.fingerprint).changes) throw sourceChanged();
    return info;
  }
  function probeItem(item) {
    const key = `${item.id}:${item.fingerprint}`;
    if (pending.has(key)) return pending.get(key);
    const task = inspectSource(item).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  }
  async function info(item) {
    item = q.item.get(item.id);
    if (!item) throw new HttpError(404, 'That title is not in the library.');
    const cached = item.probe ? JSON.parse(item.probe) : null;
    if (cached && !item.probe_stale && (!cached.video || cached.colorVersion === 2) && cached.trackVersion === 2) return cached;
    // A probe from before HDR/Dolby Vision or track length detection still plays, so it stands in while a refresh is failing or backing off.
    if (item.retry_probe_after > Date.now()) { if (cached) return cached; throw probeUnavailable(item.probe_failures); }
    try { return await probeItem(item); } catch (error) { if (cached) return cached; throw error; }
  }
  function probeSoon() {
    if (state.probing) { probeAgain = true; return; }
    clearTimeout(retryTimer);
    state.probing = true;
    (async () => {
      // An already-due row is tried once per pass. A stale file otherwise
      // keeps its old deadline until the next rescan notices the change.
      const started = Date.now();
      let cursor = 0, probed = false;
      for (let row; (row = q.unprobed.get(cursor, started));) {
        cursor = row.rowid;
        try { await probeItem(row); probed = true; } catch { /* A failed probe can be retried after its backoff. */ }
      }
      if (probed) onProbed?.();
      const { at } = q.nextRetry.get(started);
      if (at !== null) retryTimer = setTimeout(probeSoon, Math.max(0, at - Date.now())).unref();
    })().catch(() => { /* The database can close during a background probe. */ }).finally(() => {
      state.probing = false;
      if (probeAgain) { probeAgain = false; probeSoon(); }
    });
  }
  function preludes() {
    return Object.fromEntries(q.preludes.all().map(row => [row.group_id, row.item_id]));
  }
  function regularShowEpisodes(groupId) {
    const taken = new Set(q.preludes.all().map(row => row.item_id));
    return q.showEpisodes.all(groupId).filter(row => !taken.has(row.id));
  }
  function item(id) {
    const row = q.item.get(id);
    if (!row) return undefined;
    for (const prelude of q.preludesByItem.all(id)) {
      const show = regularShowEpisodes(prelude.group_id);
      if (!show.length) continue;
      return {
        ...row, kind: 'show', group_id: prelude.group_id, group_title: show[0].group_title,
        season: firstSeasonOf(show), episode: 0, edition_group: null, edition_label: null, season_group: null, prelude: true
      };
    }
    return row;
  }
  function episodes(groupId) {
    const regular = regularShowEpisodes(groupId);
    if (!regular.length) return [];
    const list = regular.map(({ id }) => ({ id }));
    const prelude = q.preludeByGroup.get(groupId);
    if (prelude && q.item.get(prelude.item_id)) list.unshift({ id: prelude.item_id });
    return list;
  }
  function setPrelude(groupId, itemId) {
    if (typeof groupId !== 'string' || !groupId) throw new HttpError(400, 'Choose a show.');
    if (typeof itemId !== 'string' || !itemId) throw new HttpError(400, 'Choose a video item for the prelude.');
    const result = tx(db, () => {
      if (!q.showEpisodes.all(groupId).length) throw new HttpError(404, 'That show is not in the library.');
      const target = q.item.get(itemId);
      if (!target) throw new HttpError(404, 'That video is not in the library.');
      const others = q.preludesByItem.all(itemId).filter(row => row.group_id !== groupId);
      if (others.some(row => regularShowEpisodes(row.group_id).length)) throw new HttpError(409, 'That video is already the prelude for another show.');
      if (others.length) q.deletePreludeByItem.run(itemId, groupId);
      const taken = new Set([...q.preludes.all().filter(row => row.group_id !== groupId).map(row => row.item_id), itemId]);
      if (!q.showEpisodes.all(groupId).some(row => !taken.has(row.id))) throw new HttpError(400, 'A show needs at least one other episode besides its prelude.');
      if (target.kind === 'show' && target.group_id !== groupId && !q.showEpisodes.all(target.group_id).some(row => !taken.has(row.id))) {
        throw new HttpError(409, 'That episode is the only remaining episode of its show.');
      }
      q.setPrelude.run(groupId, itemId, Date.now());
      return { groupId, itemId };
    }, 'BEGIN IMMEDIATE');
    changed();
    return result;
  }
  function clearPrelude(groupId) {
    if (typeof groupId !== 'string' || !groupId) throw new HttpError(400, 'Choose a show.');
    const removed = tx(db, () => {
      const changes = q.deletePrelude.run(groupId).changes;
      if (!changes && !q.showEpisodes.all(groupId).length) throw new HttpError(404, 'That show is not in the library.');
      return changes > 0;
    }, 'BEGIN IMMEDIATE');
    if (removed) changed();
    return { groupId, cleared: true };
  }
  async function attachSeasonEditions(groupId, body) {
    if (typeof groupId !== 'string' || !groupId) throw new HttpError(400, 'Choose a show.');
    const label = sanitizeEditionLabel(body?.label);
    if (!label) throw new HttpError(400, 'Enter an edition label.');
    const attachments = body?.attachments;
    if (!Array.isArray(attachments) || !attachments.length || attachments.length > 500) {
      throw new HttpError(400, 'Choose at least one episode to attach.');
    }
    const preludeIds = new Set(q.preludes.all().map(row => row.item_id));
    const seenSources = new Set(), seenDest = new Set(), plans = [];
    const folderCache = new Map();
    const resolveFolder = async folderId => {
      if (folderCache.has(folderId)) return folderCache.get(folderId);
      const folder = q.folder.get(folderId);
      if (!folder) throw new HttpError(404, 'Library folder is no longer available.');
      const canonical = await fs.realpath(folder.path).catch(() => folder.canonical_path ?? folder.path);
      const info = { ...folder, canonical };
      folderCache.set(folderId, info);
      return info;
    };
    for (const pair of attachments) {
      if (!pair || typeof pair.sourceId !== 'string' || typeof pair.targetId !== 'string') {
        throw new HttpError(400, 'Each attachment needs a source and target episode.');
      }
      if (seenSources.has(pair.sourceId)) throw new HttpError(400, 'Each file can only be attached once.');
      seenSources.add(pair.sourceId);
      const source = q.item.get(pair.sourceId), target = q.item.get(pair.targetId);
      if (!source || !target) throw new HttpError(404, 'One of the selected episodes is no longer in the library.');
      if (source.kind !== 'show' || target.kind !== 'show' || source.group_id !== groupId || target.group_id !== groupId) {
        throw new HttpError(400, 'Both files must belong to this show.');
      }
      if (preludeIds.has(source.id) || preludeIds.has(target.id)) {
        throw new HttpError(400, 'A show prelude cannot be attached this way.');
      }
      if (!source.season_group) throw new HttpError(400, 'Only files from a sub-season folder can be attached.');
      if (target.season_group || !Number.isInteger(target.season) || target.season <= 0) {
        throw new HttpError(400, 'Choose a numbered season episode as the target.');
      }
      if (source.id === target.id) throw new HttpError(400, 'A file cannot be attached to itself.');
      const sourceFolder = await resolveFolder(source.folder_id);
      const targetFolder = await resolveFolder(target.folder_id);
      const destDir = path.dirname(target.path);
      const destName = editionFilename(target.path, source.path, label);
      const destPath = path.join(destDir, destName);
      const canonicalDestDir = await fs.realpath(destDir).catch(() => null);
      const canonicalSourceDir = await fs.realpath(path.dirname(source.path)).catch(() => null);
      if (!canonicalDestDir || !contains(targetFolder.canonical, canonicalDestDir) || !contains(targetFolder.path, destPath)
          || !canonicalSourceDir || !contains(sourceFolder.canonical, canonicalSourceDir)) {
        throw new HttpError(400, 'Target path is outside the library folder.');
      }
      if (!verifyEditionMerge({ targetPath: target.path, destPath, groupKey: groupId, season: target.season, episode: target.episode })) {
        throw new HttpError(400, `Episode S${target.season} E${target.episode} does not have an episode number in its filename, so editions cannot attach to it.`);
      }
      const destKey = destPath.toLowerCase();
      if (seenDest.has(destKey)) throw new HttpError(409, 'Two files cannot be attached to the same episode with the same label.');
      seenDest.add(destKey);
      const sourceStatInfo = await fs.lstat(source.path).catch(() => null);
      if (!sourceStatInfo || !sourceStatInfo.isFile()) throw new HttpError(404, 'One of the source files is missing on disk.');
      const destExists = await fs.lstat(destPath).then(() => true, error => error.code !== 'ENOENT');
      if (destExists || q.activeByPath.get(destPath)) {
        throw new HttpError(409, `A file named "${destName}" already exists.`);
      }
      const sidecars = await findMatchingSidecars(source.path, destPath);
      plans.push({ source, target, destPath, newId: idFor(destPath), sidecars });
    }

    try {
      await executeEditionMoves(plans.map(p => ({ sourcePath: p.source.path, destPath: p.destPath, sidecars: p.sidecars })));
    } catch (error) {
      if (error.code === 'EROFS') throw new HttpError(403, 'This library folder is mounted read-only on the server, so Matro cannot rename files in it.');
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new HttpError(403, 'The server does not have permission to rename files in this library folder.');
      throw new HttpError(500, `Could not rename files on disk: ${error.message}`);
    }

    const idMap = new Map(plans.map(p => [p.source.id, p.newId]));
    const now = Date.now();
    tx(db, () => {
      for (const { source, target, destPath, newId } of plans) {
        q.deleteRemovedByIdOrPath.run(newId, destPath);
        q.insertMigratedItem.run(newId, target.folder_id, destPath, source.title, target.group_id, target.group_title,
          target.year, 'show', target.season, target.episode, source.size, source.mtime, source.added, source.duration,
          source.probe, source.fingerprint, source.probe_failures, source.probe_error, source.probed_at,
          source.retry_probe_after, source.probe_stale);
        q.moveSubtitles.run(newId, source.id);
        q.copyMnemoWatches.run(newId, source.id);
        q.deleteMnemoWatches.run(source.id);
        q.dropItem.run(source.id);
      }
      for (const row of q.allUserStates.all()) {
        let parsed;
        try { parsed = JSON.parse(row.data); } catch { continue; }
        if (migrateUserStateIds(parsed, idMap)) {
          q.updateUserState.run(JSON.stringify(parsed), Math.max(now, (row.updated || 0) + 1), row.user_id);
        }
      }
    }, 'BEGIN IMMEDIATE');

    const affectedFolders = [...new Set(plans.flatMap(p => [p.source.folder_id, p.target.folder_id]))];
    for (const folderId of affectedFolders) await rescan(folderId);
    changed();
    return { attached: plans.length, label };
  }
  function scanStatus(admin) {
    return { scanning: state.scanning || scanningFolder || queuedScans.size > 0, lastScanAt: state.lastScanAt || null,
      errors: [...scanErrors.values()].map(row => admin ? row : { folder: path.basename(row.folder || ''), error: 'Folder could not be scanned completely.' }) };
  }
  return { scanStatus, changed, folders: () => q.folders.all(), addFolder, removeFolder, rescan, rescanAll, item, episodes, preludes, setPrelude, clearPrelude, attachSeasonEditions, info, probeSoon, state,
    byPath: p => { const folder = q.byPath.get(p); return folder?.removed === 0 ? folder : undefined; }, coveringFolder };
}
module.exports = { createLibrary, fingerprintOf, sourceStat };
