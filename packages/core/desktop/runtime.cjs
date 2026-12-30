const { app, BrowserWindow, ipcMain, dialog, protocol, net, session, shell, safeStorage } = require('electron');
const fs = require('node:fs/promises');
const { watchFolders } = require('../folder-watcher.cjs');
const { createTorrents } = require('./torrents.cjs');
const { createPathChecker, destinationFile } = require('./download-files.cjs');
const { createMovieUpgrades } = require('./movie-upgrades.cjs');
const { join } = require('./download-layout.cjs');
const { mediaFS } = require('./ssh-media.cjs');
const { createEmbeddedSubtitles } = require('./embedded-subtitles.cjs');
const { remote } = require('./ssh-media.cjs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { mediaArgs } = require('./open-with.cjs');
const { scan, describe, groupFolders, existingShowGroups, applyPreludes, sidecars, keepSidecar, SIDECAR, extensions, probe, probeDurations, probeWithDurationKey, run, ffmpeg, idFor } = require('./media.cjs');
const { containsPath, editionFilename, sanitizeEditionLabel, verifyEditionMerge, findMatchingSidecars, executeEditionMoves, migrateUserStateIds } = require('../attach-editions-fs.cjs');
const { nearEndMinutes, reconcileProgress } = require('../client/watch-progress.js');
const { createStreamServer } = require('./stream.cjs');
const { createPreviews } = require('./previews.cjs');
const { createSegments } = require('./segments.cjs');
const { createSegmentScheduler, mergeMarkers } = require('./segment-scheduler.cjs');
const { HttpError } = require('../server/http');
const { readEnv, credentials, createMetadata, cleanQuery, yearOf, keyFor } = require('./metadata.cjs');
const { findUpdate } = require('./update-check.cjs');
const previews = createPreviews();
protocol.registerSchemesAsPrivileged([{ scheme: 'matro', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
let win, streams, storage, segments, scanner, metadata, torrents, upgrades, embeddedSubtitles;
if (!app.isPackaged && process.env.MATRO_USER_DATA) app.setPath('userData', path.resolve(process.env.MATRO_USER_DATA));
let state = { folders: [], items: [], progress: {}, preferences: { autoplay: true, volume: 0.72 }, checkForUpdates: false };
let writeQueue = Promise.resolve();
let scanQueue = Promise.resolve();
let durationQueue = Promise.resolve();
// Cards compare progress with the file's length, so only titles with progress are read, one at a time.
function refreshDurations() {
  durationQueue = durationQueue.then(async () => {
    if (!await probeDurations(state.items.filter(item => state.progress[item.id]))) return;
    await publishDurations();
  }).catch(() => {});
}
async function publishDurations() {
  state.progress = reconcileProgress(state.progress, state.items);
  await persist().catch(() => {});
  publishDownloads();
}

async function inspectForPlayback(item) {
  const { info, durationKey } = await probeWithDurationKey(item.path);
  const live = state.items.find(entry => entry.id === item.id && entry.path === item.path);
  const duration = info.duration || null;
  if (live && durationKey && (live.durationKey !== durationKey || live.duration !== duration)) {
    Object.assign(live, { duration, durationKey });
    await publishDurations();
  }
  info.subtitles.push(...(await sidecars(item.path)).map(({ path: _path, ...track }) => track));
  return info;
}
let updateRequest;
function persist() { const contents = JSON.stringify(state); writeQueue = writeQueue.catch(() => {}).then(async () => { await fs.writeFile(storage + '.tmp', contents); await fs.rename(storage + '.tmp', storage); }); return writeQueue; }
async function offerUpdate() {
  if (state.checkForUpdates !== true || updateRequest) return;
  const request = new AbortController();
  updateRequest = request;
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const release = await findUpdate(app.getVersion(), (url, options) => net.fetch(url, options), signal);
    if (!release || signal.aborted || win.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(win, {
      type: 'info', title: 'Matro update', message: `Matro ${release.version} is available.`,
      detail: 'Open the GitHub release page to download the installer.',
      buttons: ['Open release page', 'Later'], defaultId: 1, cancelId: 1, signal: request.signal
    });
    if (response === 0 && !request.signal.aborted) await shell.openExternal(release.url);
  } catch {
    // A later launch can retry when GitHub or the browser is unavailable.
  } finally {
    if (updateRequest === request) updateRequest = null;
  }
}
const find = id => { const item = state.items.find(i => i.id === id); if (!item) throw new Error('Media is no longer in the library.'); return item; };
function handle(channel, fn) { ipcMain.handle(channel, (event, ...args) => { if (event.sender !== win.webContents || !event.senderFrame?.url.startsWith('matro://app/')) throw new Error('Untrusted caller'); return fn(...args); }); }
async function downloadArtwork(items) {
  const titles = items.map(item => {
    const title = item.title || cleanQuery(item.name), year = item.year || yearOf(item.name), kind = item.kind === 'show' ? 'show' : 'movie';
    const id = `download:${kind}:${title}:${year || ''}`;
    return { id, groupId: id, group: title + (year ? ` (${year})` : ''), kind, path: '', season: null };
  });
  await metadata.sync(titles);
  const cached = metadata.snapshot();
  return items.map((item, index) => ({ ...item, banner: cached[titles[index].id]?.backdrop || cached[titles[index].id]?.poster || null }));
}
async function refreshMetadata() {
  if (!metadata) return;
  const items = state.items;
  await metadata.syncLocal(items.filter(item => !remote.isRemote(item.path))).catch(() => {});
  await metadata.sync(items);
}
async function importFiles(files) {
  for (const file of files) {
    if (typeof file !== 'string' || !extensions.has(path.extname(file).slice(1).toLowerCase())) continue;
    if (!(await fs.stat(file)).isFile()) continue;
    const item = describe(path.resolve(file));
    if (!state.items.some(i => i.id === item.id)) state.items.push(item);
  }
  await persist(); scanner?.invalidate(); void refreshMetadata(); return state;
}
// "Open with Matro": files named on the command line at launch, or by a second launch while Matro runs.
// The renderer is pinged and takes the file when it is ready; the latest request wins.
const pendingOpen = mediaArgs(process.argv);
async function takeOpen() {
  const files = pendingOpen.splice(0);
  for (const file of files) {
    try {
      if (!(await fs.stat(file)).isFile()) continue;
      const same = item => process.platform === 'win32' ? item.path.toLowerCase() === file.toLowerCase() : item.path === file;
      if (!state.items.some(same)) await importFiles([file]);
      const item = state.items.find(same);
      if (item) return item.id;
    } catch { /* A file that vanished or cannot be read is skipped. */ }
  }
  return null;
}
app.on('second-instance', (_event, argv, cwd) => {
  const files = mediaArgs(argv, { cwd });
  if (files.length) pendingOpen.splice(0, pendingOpen.length, ...files);
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  if (files.length) win.webContents.send('library:open');
});

const languageCode = value => typeof value === 'string' && /^[a-z]{2,3}$/.test(value) ? value : '';
const trackDefaults = value => ({ audio: languageCode(value?.audio), subtitles: ['forced', 'always'].includes(value?.subtitles) ? value.subtitles : 'off', subtitleLanguage: languageCode(value?.subtitleLanguage) });
const subtitleStyle = value => {
  const style = value && typeof value === 'object' ? value : {}, pick = (key, options, fallback) => options.includes(style[key]) ? style[key] : fallback;
  return { size: Math.max(.5, Math.min(2, Number(style.size) || 1)), font: pick('font', ['sans', 'classic', 'serif', 'mono', 'casual'], 'sans'), background: pick('background', ['none', 'light', 'dark', 'solid'], 'light'), bold: !!style.bold, italic: !!style.italic, edge: pick('edge', ['none', 'outline', 'shadow'], 'none') };
};
const regroup = items => upgrades ? upgrades.restore(applyPreludes(groupFolders(items.filter(item => !state.pendingDownloadFiles?.[item.path])), state.preludes)) : applyPreludes(groupFolders(items), state.preludes);
const contains = (root, file) => {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};
const downloadFiles = { remote, connections: () => state.sshConnections || [] };
async function pendingLibraryFiles() {
  const excluded = new Set();
  const jobs = await torrents.pendingVideos();
  const settings = jobs.some(job => job.target === 'server' && job.sshHost === undefined) ? (await torrents.config()).server : null;
  for (const job of jobs) {
    const config = job.sshHost === undefined && settings?.url === job.url ? settings : job;
    for (const file of job.paths) {
      try { excluded.add(destinationFile(downloadFiles, job.target, config, file)); }
      catch { /* A removed SSH source is unavailable to the library scan. */ }
    }
  }
  return excluded;
}
const scanLibraryFolder = (root, knownShows = existingShowGroups(state.items), onDirectoryError) => scan(root, pendingLibraryFiles, knownShows, onDirectoryError);
const folderWatcher = watchFolders(async root => {
  await rescan([root], true);
  publishDownloads();
}, { onError: (_root, _dir, _code, error) => console.warn('[matro] folder watch failed:', error) });
const syncFolderWatcher = () => folderWatcher.sync(state.folders.filter(root => !remote.isRemote(root)));
function rescan(roots = state.folders, fromWatcher = false) {
  scanQueue = scanQueue.catch(() => {}).then(() => scanFolders(roots.filter(root => state.folders.includes(root)), fromWatcher));
  return scanQueue;
}
async function scanFolders(roots, fromWatcher) {
  const knownShows = existingShowGroups(state.items);
  const results = await Promise.all(roots.map(async root => {
    const unavailable = [];
    try { return { root, items: await scanLibraryFolder(root, knownShows, (_error, dir) => unavailable.push(dir)), unavailable }; }
    catch { return { root, error: 'Folder unavailable. Check the drive or network connection.' }; }
  }));
  const previous = new Map(state.items.map(item => [item.id, item]));
  for (const { root, items, unavailable } of results) if (items && state.folders.includes(root)) {
    // A change event that leaves nothing behind is trusted only when the whole folder was read.
    if (fromWatcher && !items.length && unavailable.length) continue;
    for (const item of items) {
      const { added = item.added, duration, durationKey } = previous.get(item.id) || {};
      Object.assign(item, { added }, durationKey ? { duration, durationKey } : {});
    }
    state.items = state.items.filter(i => i.root !== root || unavailable.some(dir => contains(dir, i.path))).concat(items);
  }
  state.items = regroup([...new Map(state.items.map(item => [item.id, item])).values()]);
  state.libraryVersion = 2;
  await persist(); scanner?.invalidate(); void refreshMetadata(); refreshDurations(); return { ...state, warnings: results.filter(r => r.error).map(r => `${r.root}: ${r.error}`) };
}
async function importCompletedShow(job, config) {
  const localPath = file => destinationFile(downloadFiles, job.target, config, file);
  const files = job.plan.files.filter(file => file.type === 'video').map(file => localPath(join(job.plan.root, file.newPath)));
  for (const file of files) {
    const stat = await mediaFS.stat(file);
    if (!stat.isFile() || stat.size <= 0) throw new Error('The completed episode file is unavailable.');
  }
  const roots = state.folders.filter(root => files.some(file => contains(root, file)));
  if (roots.length) await rescan(roots);
  const known = new Set(state.items.map(item => item.path));
  const additions = files.filter(file => !known.has(file)).map(file => {
    const item = describe(file, roots.find(root => contains(root, file)) || '');
    return { ...item, kind: 'show', group: job.release.title, season: item.season ?? job.release.season ?? 1, episode: item.episode ?? (job.release.episode || null) };
  });
  if (additions.length) { state.items = regroup(state.items.concat(additions)); await persist(); }
}
function publishDownloads() {
  if (win && !win.isDestroyed()) win.webContents.send('library:downloads', { items: state.items, movieEditions: state.movieEditions });
}
app.whenReady().then(async () => {
  storage = path.join(app.getPath('userData'), 'library.json');
  embeddedSubtitles = createEmbeddedSubtitles({ dir: path.join(app.getPath('userData'), 'subtitles'), stat: mediaFS.stat, probe, remote,
    extractLocal: (file, index) => run(ffmpeg, ['-v', 'error', '-nostdin', '-i', file, '-map', '0:' + index, '-c:s', 'webvtt', '-f', 'webvtt', 'pipe:1'], { timeout: 180000 }) });
  const env = { ...readEnv([path.join(app.getAppPath(), '.env'), path.join(app.getPath('userData'), '.env')]), ...process.env };
  const prowlarr = env.MATRO_PROWLARR_URL || env.MATRO_PROWLARR_API_KEY ? { url: env.MATRO_PROWLARR_URL, key: env.MATRO_PROWLARR_API_KEY } : undefined;
  upgrades = createMovieUpgrades({ getState: () => state, probe, stat: mediaFS.stat, describe, persist, resolveFile: (target, config, file) => destinationFile(downloadFiles, target, config, file), metadata: item => metadata?.snapshot()?.[item.id] });
  const dev = app.isPackaged ? {} : process.env;
  torrents = createTorrents({
    dir: app.getPath('userData'), secure: safeStorage, catalogFetch: (url, options) => net.fetch(url, options), videos: app.getPath('videos'), prowlarr,
    catalog: dev.MATRO_TORRENT_API || undefined, seriesShowsURL: dev.MATRO_SERIES_METADATA_API || undefined,
    seriesReleasesURL: dev.MATRO_SERIES_RELEASES_API || undefined, animeCatalogURL: dev.MATRO_ANIME_API || undefined,
    rarbgURL: dev.MATRO_RARBG_API || 'https://therarbg.com/',
    imdb: { tvmeterPath: env.MATRO_IMDB_TVMETER_PATH, moviemeterPath: env.MATRO_IMDB_MOVIEMETER_PATH,
      ratingsURL: env.MATRO_IMDB_RATINGS === 'off' ? false : undefined },
    validateUpgrade: (id, release) => upgrades.validate(id, release), onPrepared: (job, config) => upgrades.prepared(job, config),
    onComplete: async (job, config) => {
      if (job.release.kind === 'show') await importCompletedShow(job, config);
      else await upgrades.completed(job, config);
      scanner?.invalidate(); void refreshMetadata(); publishDownloads();
    },
    checkPaths: createPathChecker(downloadFiles)
  });
  segments = createSegments(path.join(app.getPath('userData'), 'fingerprints'));
  // TMDB lookups are opt-in: they run only when a key is configured in .env (project or user-data folder) or the environment.
  metadata = createMetadata({ dir: app.getPath('userData'), fetch: (url, options) => net.fetch(url, options), auth: credentials(env),
    apiBase: dev.MATRO_TMDB_API || undefined, imageBase: dev.MATRO_TMDB_IMAGES || undefined,
    onUpdate: snapshot => { if (win && !win.isDestroyed()) win.webContents.send('library:metadata', snapshot); } });
  try { state = { ...state, ...JSON.parse(await fs.readFile(storage, 'utf8')) }; } catch { /* First launch or damaged state uses a fresh library. */ }
  state.markers = Object.fromEntries(Object.entries(state.markers || {}).filter(([, marks]) => Array.isArray(marks)).map(([id, marks]) => [id, mergeMarkers(marks, [], state.markerDismissals?.[id])]));
  for (const config of state.sshConnections || []) {
    try { remote.register(config); } catch { /* Leave cached titles available if a saved configuration is invalid. */ }
  }
  syncFolderWatcher();
  const catchUp = state.libraryVersion === 2;
  if (!catchUp) await rescan();
  streams = await createStreamServer({ dir: path.join(app.getPath('userData'), 'playback') });
  protocol.handle('matro', request => {
    const url = new URL(request.url);
    const files = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/select.js': 'select.js', '/playback-buffer.js': 'playback-buffer.js', '/recovery.js': 'recovery.js', '/mnemo-ui.js': 'mnemo-ui.js', '/watch-page.js': 'watch-page.js', '/player-status.js': 'player-status.js', '/library-states.js': 'library-states.js', '/search-page.js': 'search-page.js', '/letter-rail.js': 'letter-rail.js', '/settings-page.js': 'settings-page.js', '/settings.css': 'settings.css', '/history.js': 'history.js', '/find-subtitles.js': 'find-subtitles.js', '/core/client/subtitle-find.js': '../core/client/subtitle-find.js', '/window-strip.js': 'window-strip.js', '/overlay-scroll.js': 'overlay-scroll.js', '/core/client/playback-status.js': '../core/client/playback-status.js', '/core/client/watch-progress.js': '../core/client/watch-progress.js', '/core/client/reel-start.js': '../core/client/reel-start.js', '/core/client/scan-status.js': '../core/client/scan-status.js', '/core/client/subtitle-index.js': '../core/client/subtitle-index.js', '/core/client/track-preferences.js': '../core/client/track-preferences.js', '/core/client/playback-info.js': '../core/client/playback-info.js', '/core/client/quality.js': '../core/client/quality.js', '/core/client/library-browse.js': '../core/client/library-browse.js', '/core/client/media-text.js': '../core/client/media-text.js', '/core/client/cover-seed.js': '../core/client/cover-seed.js', '/core/client/download-text.js': '../core/client/download-text.js', '/core/client/download-rules.js': '../core/client/download-rules.js', '/core/client/auto-skip.js': '../core/client/auto-skip.js', '/core/client/title-shelves.js': '../core/client/title-shelves.js', '/core/client/offline-copy.js': '../core/client/offline-copy.js', '/edition-dialog.js': 'edition-dialog.js', '/attach-editions-dialog.js': 'attach-editions-dialog.js', '/core/client/editions.js': '../core/client/editions.js', '/core/client/season-editions.js': '../core/client/season-editions.js', '/core/client/edition-picks.js': '../core/client/edition-picks.js', '/icons.json': 'icons.json', '/styles.css': 'styles.css', '/theme.js': 'theme.js', '/downloads.js': 'downloads.js', '/downloads-view.js': 'downloads-view.js', '/downloads-discovery.js': 'downloads-discovery.js', '/downloads-settings.js': 'downloads-settings.js', '/downloads.css': 'downloads.css', '/assets/logo.svg': 'assets/logo.svg', '/assets/tmdb.svg': 'assets/tmdb.svg', '/assets/imdb.svg': 'assets/imdb.svg', '/assets/fonts/Geist-Variable.woff2': 'assets/fonts/Geist-Variable.woff2', '/assets/fonts/GeistMono-Variable.woff2': 'assets/fonts/GeistMono-Variable.woff2', '/queue-view.js': 'queue-view.js', '/morph.js': 'morph.js', '/title-actions.js': 'title-actions.js', '/history-view.js': 'history-view.js', '/core/client/up-next.js': '../core/client/up-next.js', '/core/client/title-text.js': '../core/client/title-text.js', '/core/client/title-facts.js': '../core/client/title-facts.js', '/core/client/track-groups.js': '../core/client/track-groups.js', '/core/client/language-names.js': '../core/client/language-names.js' };
    const artwork = url.hostname === 'app' && url.pathname.startsWith('/artwork/') && metadata.artworkFile(url.pathname.slice('/artwork/'.length));
    if (artwork) return net.fetch(pathToFileURL(artwork).href);
    const file = url.hostname === 'app' && files[url.pathname];
    return file ? net.fetch(pathToFileURL(path.join(__dirname, file === 'index.html' ? '../../../apps/desktop' : '../../browser-ui', file)).href) : new Response('Not found', { status: 404 });
  });
  let checkOnStartup = state.checkForUpdates === true;
  win = new BrowserWindow({ width: 1440, height: 940, minWidth: 900, minHeight: 640, backgroundColor: '#0a0a0b', title: 'Matro', icon: path.join(__dirname, '../../../assets/icon.png'), frame: false, show: false, webPreferences: { preload: path.join(__dirname, '../../../apps/desktop/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  // Open maximized, shown only once the first frame is ready so the window never flashes at its default size.
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
    if (checkOnStartup) void offerUpdate();
  });
  // The one link the page has: OpenSubtitles asks for it wherever people search.
  win.webContents.setWindowOpenHandler(({ url }) => { if (url === 'https://www.opensubtitles.com/') void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', event => event.preventDefault());
  // Page zoom: Ctrl + / Ctrl = zoom in (the default menu only binds Ctrl+Shift+=), Ctrl - out, Ctrl 0 reset.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return;
    const wc = win.webContents, step = delta => { event.preventDefault(); wc.setZoomLevel(Math.max(-3, Math.min(5, wc.getZoomLevel() + delta))); };
    if (['=', '+'].includes(input.key)) step(.5); else if (['-', '_'].includes(input.key)) step(-.5); else if (input.key === '0') { event.preventDefault(); wc.setZoomLevel(0); }
  });
  // Let the renderer save playback progress before the window goes away; a stuck renderer still closes after a moment.
  let closing = false;
  win.on('close', event => {
    if (closing) return;
    event.preventDefault(); closing = true;
    win.webContents.send('window:closing');
    setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 2000);
  });
  win.on('enter-full-screen', () => win.webContents.send('window:fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullscreen', false));
  win.on('app-command', (_event, command) => {
    const nav = win.webContents.navigationHistory, index = nav.getActiveIndex();
    const target = command === 'browser-backward' ? index - 1 : command === 'browser-forward' ? index + 1 : -1;
    const entry = target >= 0 ? nav.getEntryAtIndex(target) : null;
    if (!entry?.url || !entry.url.startsWith('matro://app/')) return;
    if (command === 'browser-backward' && nav.canGoBack()) nav.goBack();
    else if (command === 'browser-forward' && nav.canGoForward()) nav.goForward();
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  scanner = createSegmentScheduler({ getState: () => state, engine: segments, persist, onUpdate: update => { if (!win.isDestroyed()) win.webContents.send('media:segments-progress', update); } });
  handle('desktop:updates-set', async enabled => {
    if (typeof enabled !== 'boolean') throw new Error('Invalid update setting.');
    const previous = state.checkForUpdates === true;
    if (enabled === previous) return enabled;
    // The renderer can become interactive before ready-to-show fires.
    checkOnStartup = false;
    state.checkForUpdates = enabled;
    if (!enabled) {
      updateRequest?.abort();
      updateRequest = null;
    }
    try {
      await persist();
    } catch (error) {
      state.checkForUpdates = previous;
      throw error;
    }
    if (enabled) void offerUpdate();
    return enabled;
  });
  handle('downloads:series-search', options => torrents.seriesSearch(options));
  handle('downloads:series-releases', options => torrents.seriesReleases(options));
  handle('downloads:series-source', id => shell.openExternal(torrents.seriesSource(id)));
  handle('downloads:upgrade', id => upgrades.context(id));
  handle('downloads:favorite', async options => { const result = await upgrades.favorite(options?.sourceId, options?.id); publishDownloads(); return result; });
  handle('downloads:jobs', async target => downloadArtwork(await torrents.jobs(target)));
  handle('downloads:retry', id => torrents.retry(id));
  handle('downloads:remove', options => torrents.remove(options));
  handle('downloads:config', () => torrents.config());
  handle('downloads:configure', options => torrents.configure(options));
  handle('downloads:search', options => torrents.search(options));
  handle('downloads:discover', options => torrents.discovery(options));
  handle('downloads:preview', options => metadata.preview(options));
  handle('downloads:add', options => torrents.add(options));
  handle('downloads:list', async target => {
    const jobs = await torrents.jobs(target);
    const items = (await torrents.list(target)).map(item => {
      const job = jobs.find(job => job.hash === item.hash);
      return { ...item, ...(job ? { title: job.title, year: job.year, kind: job.kind } : {}) };
    });
    return downloadArtwork(items);
  });
  handle('library:load', async () => { await metadata.loaded; void refreshMetadata(); state.progress = reconcileProgress(state.progress, state.items); refreshDurations(); const { queue: _queue, lists: _lists, ...snapshot } = state; return { ...snapshot, appVersion: app.getVersion(), scanner: scanner.snapshot(), metadata: metadata.snapshot(), metadataEnabled: metadata.enabled }; });
  handle('library:ssh', async options => {
    const root = remote.register(options);
    const wasSaved = state.folders.includes(root);
    try {
      const items = await scanLibraryFolder(root);
      if (!state.folders.includes(root)) state.folders.push(root);
      state.sshConnections ||= [];
      if (!state.sshConnections.some(config => remote.register(config) === root)) state.sshConnections.push({ ...remote.configs.get(root), root });
      state.items = regroup(state.items.filter(item => item.root !== root).concat(items));
      await persist(); scanner.invalidate(); void refreshMetadata();
      return state;
    } catch (error) {
      if (!wasSaved) remote.remove(root);
      throw new Error(`Could not read SSH media: ${error.message}. Check that SSH key login works in your terminal and Python 3 is installed on the server.`);
    }
  });
  handle('library:folder', async () => { const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] }); if (result.canceled) return state; const root = result.filePaths[0]; const items = await scanLibraryFolder(root); if (!state.folders.includes(root)) state.folders.push(root); syncFolderWatcher(); const existing = new Map(state.items.map(i => [i.id, i])); for (const item of items) existing.set(item.id, item); state.items = regroup([...existing.values()]); await persist(); scanner.invalidate(); void refreshMetadata(); return state; });
  handle('library:files', async () => { const result = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Media', extensions: [...extensions] }, { name: 'All files', extensions: ['*'] }] }); return result.canceled ? state : importFiles(result.filePaths); });
  handle('library:take-open', takeOpen);
  handle('library:import', files => { if (!Array.isArray(files) || files.length > 5000) throw new Error('Invalid file selection'); return importFiles(files); });
  handle('library:rescan', rescan);
  // Pick (or clear) a show's prelude. Rescanning restores the regular numbering of a file that stops being the prelude.
  handle('library:prelude', async options => {
    const show = state.items.filter(i => i.kind === 'show' && i.groupId === options?.key && !i.prelude);
    if (!show.length) throw new Error('That show is no longer in the library.');
    state.preludes ||= {};
    if (options.clear) delete state.preludes[options.key];
    else {
      const result = await dialog.showOpenDialog(win, { title: `Choose a prelude for ${show[0].group}`, defaultPath: path.dirname(show[0].path), properties: ['openFile'], filters: [{ name: 'Video', extensions: [...extensions].filter(ext => !/^(mp3|flac|wav|aac|m4a|ogg|opus|wma|aiff|alac)$/.test(ext)) }, { name: 'All files', extensions: ['*'] }] });
      if (result.canceled) return null;
      if (!(await fs.stat(result.filePaths[0])).isFile()) throw new Error('Choose a video file.');
      state.preludes[options.key] = path.resolve(result.filePaths[0]);
    }
    return rescan();
  });
  handle('library:attach-editions', async options => {
    const groupId = options?.key, label = sanitizeEditionLabel(options?.label), attachments = options?.attachments;
    if (typeof groupId !== 'string' || !groupId) throw new Error('Choose a show.');
    if (!label) throw new Error('Enter an edition label.');
    if (!Array.isArray(attachments) || !attachments.length || attachments.length > 500) throw new Error('Choose at least one episode to attach.');
    const byId = new Map(state.items.map(item => [item.id, item]));
    const seenSources = new Set(), seenDest = new Set(), plans = [];
    for (const pair of attachments) {
      if (!pair || typeof pair.sourceId !== 'string' || typeof pair.targetId !== 'string') throw new Error('Each attachment needs a source and target episode.');
      if (seenSources.has(pair.sourceId)) throw new Error('Each file can only be attached once.');
      seenSources.add(pair.sourceId);
      const source = byId.get(pair.sourceId), target = byId.get(pair.targetId);
      if (!source || !target) throw new Error('One of the selected episodes is no longer in the library.');
      if (source.kind !== 'show' || target.kind !== 'show' || source.groupId !== groupId || target.groupId !== groupId) throw new Error('Both files must belong to this show.');
      if (source.prelude || target.prelude) throw new Error('A show prelude cannot be attached this way.');
      if (!source.seasonGroup) throw new Error('Only files from a sub-season folder can be attached.');
      if (target.seasonGroup || !Number.isInteger(target.season) || target.season <= 0) throw new Error('Choose a numbered season episode as the target.');
      if (remote.isRemote(source.path) || remote.isRemote(target.path)) throw new Error('Files on an SSH source cannot be renamed from Matro.');
      const destDir = path.dirname(target.path);
      const destName = editionFilename(target.path, source.path, label);
      const destPath = path.join(destDir, destName);
      if (target.root && !containsPath(path.resolve(target.root), destPath)) throw new Error('Target path is outside the library folder.');
      if (!verifyEditionMerge({ targetPath: target.path, destPath, groupKey: groupId, season: target.season, episode: target.episode })) {
        throw new Error(`Episode S${target.season} E${target.episode} does not have an episode number in its filename, so editions cannot attach to it.`);
      }
      const destKey = destPath.toLowerCase();
      if (seenDest.has(destKey)) throw new Error('Two files cannot be attached to the same episode with the same label.');
      seenDest.add(destKey);
      const sourceStatInfo = await fs.lstat(source.path).catch(() => null);
      if (!sourceStatInfo || !sourceStatInfo.isFile()) throw new Error('One of the source files is missing on disk.');
      const destExists = await fs.lstat(destPath).then(() => true, error => error.code !== 'ENOENT');
      if (destExists) throw new Error(`A file named "${destName}" already exists.`);
      const matchingSidecars = await findMatchingSidecars(source.path, destPath);
      plans.push({ source, target, destPath, newId: idFor(destPath), sidecars: matchingSidecars });
    }
    await executeEditionMoves(plans.map(p => ({ sourcePath: p.source.path, destPath: p.destPath, sidecars: p.sidecars })));
    const idMap = new Map(plans.map(p => [p.source.id, p.newId]));
    migrateUserStateIds(state, idMap);
    await persist();
    return rescan();
  });
  // The page only names a title; the address is built here so nothing but TMDB and IMDb title pages can ever be opened.
  handle('metadata:open', options => {
    const id = Number(options?.tmdbId), imdb = String(options?.imdbId || '');
    const url = options?.site === 'imdb' && /^tt\d{5,12}$/.test(imdb) ? `https://www.imdb.com/title/${imdb}/`
      : options?.site === 'tmdb' && Number.isInteger(id) && id > 0 ? `https://www.themoviedb.org/${options.type === 'tv' ? 'tv' : 'movie'}/${id}` : null;
    if (url) void shell.openExternal(url);
  });
  handle('metadata:search',options => metadata.search(options?.kind, options?.query, /^\d{4}$/.test(String(options?.year || '')) ? options.year : null));
  handle('metadata:assign', async options => {
    const items = state.items.filter(i => keyFor(i) === options?.key);
    if (!items.length) throw new Error('That title is no longer in the library.');
    const snapshot = await metadata.assign(items, options.tmdbId ?? null);
    if (!win.isDestroyed()) win.webContents.send('library:metadata', snapshot);
    return snapshot;
  });
  handle('metadata:language', async options => {
    const items = state.items.filter(item => keyFor(item) === options?.key);
    const snapshot = await metadata.setLanguage(items, options?.language);
    if (!win.isDestroyed()) win.webContents.send('library:metadata', snapshot);
    return snapshot;
  });
  handle('library:remove-folder', async root => { state.folders = state.folders.filter(f => f !== root); syncFolderWatcher(); state.items = state.items.filter(i => i.root !== root); state.sshConnections = (state.sshConnections || []).filter(config => remote.register(config) !== root); remote.remove(root); await persist(); scanner.invalidate(); void refreshMetadata(); return state; });
  handle('library:save', async data => {
    const ids = new Set(state.items.map(i => i.id));
    if (data.progress && typeof data.progress === 'object') for (const [id, value] of Object.entries(data.progress)) if (ids.has(id) && value && Number.isFinite(value.position) && Number.isFinite(value.duration) && !(Number.isFinite(value.updated) && value.updated < (state.progress[id]?.updated || 0))) state.progress[id] = { position: Math.max(0, value.position), duration: Math.max(0, value.duration), updated: Number.isFinite(value.updated) ? value.updated : Date.now(), completed: !!value.completed, hidden: !!value.hidden, manual: typeof value.manual === 'boolean' ? value.manual : undefined };
    if (data.markers && typeof data.markers === 'object') {
      state.markers ||= {};
      // The scanner owns automatic markers. A renderer's older library snapshot
      // must not overwrite matches saved while it was on the library screen.
      for (const [id, markers] of Object.entries(data.markers)) if (ids.has(id) && Array.isArray(markers)) {
        const manual = markers.filter(s => s.source !== 'automatic' && ['intro', 'outro', 'recap'].includes(s.type) && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start).map(s => ({ type: s.type, start: s.start, end: s.end, source: 'manual' }));
        state.markers[id] = mergeMarkers(manual, (state.markers[id] || []).filter(s => s.source === 'automatic'), state.markerDismissals?.[id]);
      }
    }
    if (data.preferences) state.preferences = { autoplay: !!data.preferences.autoplay, autoSkip: data.preferences.autoSkip === true, volume: Math.max(0, Math.min(1.5, Number(data.preferences.volume) || 0)), tracks: data.preferences.tracks && typeof data.preferences.tracks === 'object' ? data.preferences.tracks : {}, editions: data.preferences.editions && typeof data.preferences.editions === 'object' && !Array.isArray(data.preferences.editions) ? data.preferences.editions : {}, motion: ['on', 'off'].includes(data.preferences.motion) ? data.preferences.motion : 'system', subtitles: subtitleStyle(data.preferences.subtitles), trackDefaults: trackDefaults(data.preferences.trackDefaults), spoilerSafe: data.preferences.spoilerSafe === true, nearEndMinutes: nearEndMinutes(data.preferences) };
    await persist(); scanner.refresh();
  });
  handle('media:inspect', async id => { const item = find(id); scanner.setPlayback(true); scanner.setCurrent(id); try { return await inspectForPlayback(item); } catch (error) { scanner.setPlayback(false); throw error; } });
  handle('media:playback-state', value => {
    const playing = typeof value === 'boolean' ? value : value?.playing, buffering = typeof value === 'object' && value?.buffering === true;
    if (typeof playing !== 'boolean') throw new Error('Invalid playback state');
    scanner.setPlayback(playing, buffering);
  });
  handle('media:scanner', () => scanner.snapshot());
  handle('media:segments', options => scanner.request(typeof options === 'string' ? options : options.id, !!options?.force));
  handle('media:remove-marker', async ({ id, marker }) => {
    find(id); state.markers ||= {};
    if ((state.markers[id] || []).some(s => s.source === 'automatic' && s.type === marker.type && s.start === marker.start && s.end === marker.end)) {
      state.markerDismissals ||= {}; state.markerDismissals[id] ||= [];
      state.markerDismissals[id].push({ type: marker.type, start: marker.start, end: marker.end });
    }
    state.markers[id] = (state.markers[id] || []).filter(s => !(s.type === marker.type && s.start === marker.start && s.end === marker.end));
    await persist(); return state.markers[id];
  });
  // Track list and sidecar subtitles for the next queue item, without moving the background scanner's attention.
  handle('media:prepare', id => inspectForPlayback(find(id)));
  handle('media:stream', async options => {
    const item = find(options.id); const info = await probe(item.path);
    const offset = Math.max(0, Math.min(info.duration || 864000, Number(options.offset) || 0));
    const audio = info.audio.find(a => a.index === options.audio)?.index ?? info.audio.find(a => a.default)?.index ?? info.audio[0]?.index ?? null;
    const bitmapSubtitle = info.video ? info.subtitles.find(s => s.index === options.bitmapSubtitle && s.bitmap)?.index ?? null : null;
    const subtitleDelay = Math.max(-60, Math.min(60, Number(options.subtitleDelay) || 0));
    const audioDelay = Math.max(-10, Math.min(10, Number(options.audioDelay) || 0));
    const remoteSource = remote.isRemote(item.path);
    const direct = !options.forceTranscode && !remoteSource && require('../playback/direct.cjs').canDirectPlay(item.path, info, { hdr: options.hdr === true }) && bitmapSubtitle === null && !audioDelay && (audio === null || audio === info.audio[0]?.index);
    const channels = options.channels === 6 ? 6 : 2;
    const toneMap = !direct && !!info.video?.hdr && await require('../playback/encoding.cjs').supportsToneMap(ffmpeg);
    const diagnostics = require('../client/playback-info.js').describePlayback(info, { direct, audio, offset, burn: bitmapSubtitle, force: options.forceTranscode, remote: remoteSource, channels, audioDelay, toneMap });
    return { url: streams.create({ file: item.path, offset, audio, info, direct, bitmapSubtitle, subtitleDelay, audioDelay, channels }, { preload: !!options.preload }) + (direct && offset ? `#t=${offset}` : ''), offset: direct ? 0 : offset, progressive: direct, diagnostics };
  });
  handle('media:preview', async ({ id, time, hover }) => { const item = find(id); if (!Number.isFinite(time) || time < 0) throw new Error('Invalid preview time'); return previews.frame(item.path, time, { hover: !!hover }); });
  handle('media:subtitles', async ({ id, index }) => {
    const item = find(id);
    if (index >= SIDECAR) { const file = (await sidecars(item.path)).find(s => s.index === index); if (!file) throw new Error('That subtitle file is no longer next to the video.'); return run(ffmpeg, ['-v', 'error', '-nostdin', '-i', file.path, '-f', 'webvtt', 'pipe:1']); }
    return embeddedSubtitles.load(item.path, index); });
  // A loaded subtitle file is copied next to the video (never overwriting) so it shows up as a track from then on.
  // Read-only folders still load it for this session.
  handle('media:subtitle-file', async id => {
    const item = find(id);
    const result = await dialog.showOpenDialog(win, { defaultPath: path.dirname(item.path), properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: ['srt', 'vtt', 'ass', 'ssa'] }] }); if (result.canceled) return null;
    const picked = result.filePaths[0], text = await run(ffmpeg, ['-v', 'error', '-nostdin', '-i', picked, '-f', 'webvtt', 'pipe:1']);
    const language = path.basename(picked, path.extname(picked)).split('.').pop();
    let kept = null, warning = null;
    try { kept = await keepSidecar(item.path, picked, language); } catch (error) { warning = `Loaded for now, but couldn't save it next to the video: ${error.message}`; }
    const track = kept ? (await sidecars(item.path)).find(s => path.resolve(s.path) === path.resolve(kept)) : null;
    if (track) delete track.path;
    return { text, track, warning };
  });
  handle('media:stop', keepUrl => { streams.stop(typeof keepUrl === 'string' ? keepUrl : null); scanner.setPlayback(false); scanner.setCurrent(null); });
  const subtitleSearch = require('../server/subtitle-search').createSubtitleSearch({ dir: app.getPath('userData'), secure: safeStorage, metadata: item => metadata.snapshot()[keyFor(item)] });
  // Electron drops everything but the message of a thrown error, so a failure travels as a value with its reason.
  const outcome = fn => async options => {
    try { return await fn(options); }
    catch (error) { return { failure: { message: error.message, reason: error instanceof HttpError && error.code || null, resetAt: error.resetAt ?? null } }; }
  };
  handle('subtitle-search:status', () => subtitleSearch.status());
  // The one person using this computer is the owner of the login.
  const me = { id: 'local', owner: true };
  handle('subtitle-search:settings', outcome(() => subtitleSearch.settings()));
  handle('subtitle-search:sign-in', outcome(login => subtitleSearch.signIn(login)));
  handle('subtitle-search:sign-out', outcome(() => subtitleSearch.signOut()));
  handle('subtitle-search:find', outcome(({ id, language, title }) => subtitleSearch.search(find(id), language, me, title)));
  handle('subtitle-search:download', outcome(async ({ id, token }) => {
    const item = find(id);
    if (remote.isRemote(item.path)) throw new Error('OpenSubtitles downloads need a locally mounted media folder.');
    const { language, body, quota } = await subtitleSearch.download(item, token, me);
    const text = await require('../server/subtitles').toVtt(body, { filename: 'download.srt', language, charset: 'utf-8' });
    const temporary = await fs.mkdtemp(path.join(app.getPath('temp'), 'matro-subtitle-'));
    try {
      const file = path.join(temporary, 'download.vtt');
      await fs.writeFile(file, text);
      const kept = await keepSidecar(item.path, file, language);
      const track = (await sidecars(item.path)).find(entry => entry.path === kept);
      if (track) delete track.path;
      return { text, track, refreshTracks: true, quota };
    } finally { await fs.rm(temporary, { recursive: true, force: true }); }
  }));
  handle('window:action', action => { if (action === 'minimize') win.minimize(); if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize(); if (action === 'close') win.close(); if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen()); });
  await win.loadURL('matro://app/');
  torrents.start();
  scanner.refresh();
  void refreshMetadata();
  if (catchUp) {
    const localRoots = state.folders.filter(root => !remote.isRemote(root));
    if (localRoots.length) void rescan(localRoots, true).then(publishDownloads).catch(() => {});
  }
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { updateRequest?.abort(); folderWatcher.close(); torrents?.close(); streams?.close(); previews.close(); scanner?.close(); remote.close(); });
