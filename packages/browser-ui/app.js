import './select.js';
import { createQueueView } from './queue-view.js';
import { patchInner } from './morph.js';
import { createTitleActions } from './title-actions.js';
import { createFindSubtitles } from './find-subtitles.js';
import { createHistoryView } from './history-view.js';
import { nextEpisode, previousEpisode } from '../core/client/up-next.js';
import { episodeState, markLabel, markSeasonLabel, markShowLabel, resumeLabel } from '../core/client/title-text.js';
import { FILE_NOTE, productionFacts, starring } from '../core/client/title-facts.js';
import { savedPlayback as savedDiagnostics } from '../core/client/playback-info.js';
import { scanMessage } from '../core/client/scan-status.js';
import { browseTitles, searchText } from '../core/client/library-browse.js';
import { formatBytes, runtimeText } from '../core/client/media-text.js';
import { readyTitle, savingMany, savingOne } from '../core/client/offline-copy.js';
import { coverSeed } from '../core/client/cover-seed.js';
import { collectionShelves, packCollections } from '../core/client/title-shelves.js';
import icons from './icons.json' with { type: 'json' };
import { createDownloadBrowser } from './downloads.js';
import { bufferPlayback, releaseBuffer } from './playback-buffer.js';
import { createRecovery } from './recovery.js';
import { randomReelStart } from '../core/client/reel-start.js';
import { compareEditions, compareEpisodes, continueWatching, dismissedProgress, episodeCompleted, episodeKey, episodeWatcher, groupEpisodes, groupTitles, includeEpisodeEditions, isCompleted, isContinueDismissed, markedProgress, NEAR_END_CHOICES, nearEndMinutes, nearEndSeconds, normalizeProgress, playedLength, reconcileProgress, savedDuration, reachedCompletion, reachedOutro, reachedPlaybackEnd, resumeTarget, seasonKey, seasonKeys, seasonLabel } from '../core/client/watch-progress.js';
import { addedPatch, choiceFor, initialTracks, LANGUAGES, mergePreferences, pickedPatch, savedServes, SUBTITLE_MODES, trackDefaults } from '../core/client/track-preferences.js';
import { chosenEdition, collapseEpisodes, editionDetail, editionKey, editionNames, editionServer, episodeEditionServer, editionsOf, rememberEdition, titleWithoutEdition } from '../core/client/editions.js';
import { askEdition } from './edition-dialog.js';
import { askAttachEditions } from './attach-editions-dialog.js';
import { createEditionPicks } from '../core/client/edition-picks.js';
import { createAutoSkip } from '../core/client/auto-skip.js';
import { channelLabel, flagLabels, groupTracks, matchesTrack, trackFlags } from '../core/client/track-groups.js';
import { resolutionLabel, titleQualities } from '../core/client/quality.js';
import { createMnemoUi } from './mnemo-ui.js';
import { createWatchPage } from './watch-page.js';
import { createPlayerStatus } from './player-status.js';
import { failure, plainNotice } from '../core/client/playback-status.js';
import { confirmDialog, emptyShelfMarkup, loadingMarkup, showLoadError, welcomeMarkup } from './library-states.js';
import { createSearch } from './search-page.js';
import { letterRail, wireLetterRail } from './letter-rail.js';
import { createHistory } from './history.js';
import { wireWindowStrip } from './window-strip.js';
import { wireOverlayScroll } from './overlay-scroll.js';
import { el, note, openSettingsPage, panelRow, pill, row, syncLayers } from './settings-page.js';
const api = window.matro;
if (api?.chooseSource && !document.querySelector('.desktop-source-button')) {
  const button = document.createElement('button'); button.className = 'pill desktop-source-button'; button.textContent = 'Server'; button.setAttribute('aria-label', 'Change server');
  button.addEventListener('click', () => { void api.chooseSource(); });
  document.querySelector('.window-zone .brand')?.before(button);
}
const recovery = createRecovery(() => localStorage, api?.recoveryScope || 'desktop', message => toast(message));
const downloads = createDownloadBrowser(api, { play: id => { void attempt(() => play(id, true)); } });
const $ = selector => document.querySelector(selector);
const root = $('#app');
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.file}</svg>`;
const skipIcon = (back, seconds) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${back ? 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v4h4' : 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4'}"/><text x="12" y="15.4" text-anchor="middle">${seconds}</text></svg>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wholeSeconds = seconds => Math.max(0, Math.floor((Number(seconds) || 0) + .000001));
const fmt = seconds => { const s = wholeSeconds(seconds); return `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`; };
const base = file => file.split(/[\\/]/).filter(Boolean).pop() || file;
const titleKey = item => item.groupId || item.group;
const sameTitle = (left, right) => titleKey(left) === titleKey(right);
const SKIP = 5;
// Nothing is written back until the saved state has been read once: a reload that interrupts startup would otherwise save these empty defaults over the real progress.
let stateLoaded = false;
let library = { items: [], folders: [], progress: {}, preferences: { autoplay: true, volume: .72 } };
let metadata = {}, metadataEnabled = false;
const sshSource = file => (library.sshConnections || []).find(config => config.root && (file === config.root || file.startsWith(config.root + '\\') || file.startsWith(config.root + '/')));
function sourcePath(file) {
  const config = sshSource(file);
  if (!config) return file;
  const suffix = file.slice(config.root.length).replace(/\\/g, '/');
  return `${config.user}@${config.host}:${config.directory.replace(/\/$/, '')}${suffix}`;
}
function openSSH() {
  const saved = library.sshConnections?.at(-1);
  if (saved) for (const name of ['host', 'user', 'port', 'directory', 'identity']) $('#ssh-form').elements.namedItem(name).value = saved[name] ?? '';
  $('#ssh-status').textContent = ''; $('#ssh-dialog').showModal();
}
$('#ssh-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('#ssh-connect'), status = $('#ssh-status');
  button.disabled = true; status.textContent = 'Connecting and scanning the media folder…';
  try {
    library = await api.connectSSH(Object.fromEntries(new FormData(event.target)));
    const prevScroll = $('.shell')?.scrollTop || 0;
    $('#ssh-dialog').close(); tab = 'folders'; folderFilter = null; openCollection = null; renderLibrary(); navHistory.push(prevScroll); toast('SSH media folder added.');
  } catch (error) { status.textContent = failure(error); }
  finally { button.disabled = false; }
});
// Per tab: status, kind (search only), genre, sort and short films. History saves and restores it, so Back returns to the same filtered view.
const browseOptions = new Map();
const filtersOf = key => ({ status: 'all', sort: 'title', genre: '', short: false, kind: 'all', ...browseOptions.get(key) });
const search = createSearch({ esc, icon });
let refreshing = false;
let tab = 'home', query = '', view = 'library', selected = null, folderFilter = null, openCollection = null;
let current = null, info = null, video = null, offset = 0, audio = null, subtitle = null, lastSubtitle = null, lastExternalText = null, subtitleText = null, subtitleUrl = null, delay = 0, audioDelay = 0;
let savedAsset = null; // the saved copy chosen for this title, if any
// A saved copy can hold several audio tracks. Only browsers with media audioTracks (Safari, Firefox with the flag) can switch between them; Chrome and Electron play the first.
const canSwitchSavedAudio = () => 'audioTracks' in HTMLMediaElement.prototype;
let savedAudioHidden = 0;
let queueOpen = false, sidePanel = null, generation = 0, lastSave = 0, idleTimer, toastTimer, subtitleGeneration = 0;
let loading = false, playbackError = '', trackCues = [];
const playerStatus = createPlayerStatus({ esc, fmt });
let audioDelayTimer, playIntent = true, streamId = null, pendingStream = null, diagnostics = null, playerEvents;
let sleepMode = 'off', sleepTimer, sleepDeadline = 0;
let playbackAdvanced = false, rewatchingShow = false, dismissedShow = false;
let segmentStatus = '', markerDraft = null;
let scannerSummary = null;
function renderScannerStatus() {
  const message = scannerSummary?.message || 'Preparing background scan…';
  const { ready = 0, total = 0 } = scannerSummary || {};
  const footerStatus = $('#scanner-status');
  if (footerStatus) footerStatus.textContent = total ? `${message} · ${ready}/${total} episodes ready` : message;
  const scan = $('#shows-scan'); if (!scan) return;
  scan.hidden = scannerSummary?.complete ?? (message === 'Background scan complete');
  if (scan.hidden) return;
  const activity = scan.querySelector('.scan-activity'), count = scan.querySelector('.scan-count'), bar = scan.querySelector('progress');
  if (activity.textContent !== message) activity.textContent = message;
  count.textContent = total ? `${ready} of ${total} episodes checked` : '';
  bar.hidden = !total; bar.max = total || 1; bar.value = ready;
}
const isScanning = id => scanningSegments.has(id) || (scannerSummary?.running && scannerSummary.id === id);
let fullscreenActive = false, fullscreenQueueOpen = false;
let previewTimer, previewVersion = 0, previewShown = 0, previewHovered = false;
const hoverFrames = new Map();
const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
function languageName(code) {
  if (!code || ['und', 'unk'].includes(code.toLowerCase())) return 'Unknown language';
  try { return languageNames.of(code) || code.toUpperCase(); } catch { return code.toUpperCase(); }
}
const bitmapTrack = () => info?.subtitles.find(track => track.index === subtitle && track.bitmap);
function trackHeading(track) {
  // A track with no language is numbered by its place in its list instead of reading "Unknown language".
  const known = languageName(track.language), list = info.audio.includes(track) ? info.audio : info.subtitles;
  const name = known === 'Unknown language' ? `Track ${list.indexOf(track) + 1}` : known;
  const title = track.title && ![track.language, known, name].some(value => value.toLowerCase() === track.title.toLowerCase()) ? track.title : '';
  return `<span class="track-heading"><strong>${esc(name)}</strong>${title ? `<span class="track-title">${esc(title)}</span>` : ''}</span>`;
}
function hidePreview() { clearTimeout(previewTimer); previewVersion++; previewHovered = false; if ($('#seek-preview')) $('#seek-preview').hidden = true; }
function hoverSeek(event) {
  if (!info.duration || !current) return;
  previewHovered = true;
  const input = $('#seek'), bounds = input.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left - 8) / Math.max(1, bounds.width - 16)));
  const time = Math.min(info.duration - .1, fraction * info.duration);
  const tooltip = $('#seek-preview'), image = $('#seek-preview-image'), status = $('#seek-preview-status');
  const fresh = tooltip.hidden;
  tooltip.hidden = false; tooltip.style.left = `${Math.max(90, Math.min(bounds.width - 90, event.clientX - bounds.left))}px`;
  $('#seek-preview-time').textContent = `${fmt(time)}.${Math.floor(time % 1 * 10)}`;
  const section = $('#seek-preview-section'); section.textContent = sectionAt(time); section.hidden = !section.textContent;
  clearTimeout(previewTimer); const version = ++previewVersion; const id = current.id;
  if (fresh) { previewShown = version - 1; image.hidden = true; image.removeAttribute('src'); }
  if (!info.video) { image.hidden = true; status.hidden = false; status.textContent = 'Audio'; return; }
  // Hover frames are keyframes, so nearby times share one: snap to a step and remember what came back.
  const step = Math.max(2, info.duration / 600), at = Math.floor(time / step) * step, key = `${id}:${at}`;
  const show = frame => {
    previewShown = version;
    if (frame) { image.src = frame; image.hidden = false; status.hidden = true; }
    else { image.hidden = true; status.hidden = false; status.textContent = 'Preview unavailable'; }
  };
  if (hoverFrames.has(key)) { show(hoverFrames.get(key)); return; }
  // Keep the last frame up while the next one decodes rather than flashing back to the loading text.
  if (image.hidden) { status.hidden = false; status.textContent = 'Loading preview…'; }
  previewTimer = setTimeout(async () => {
    let frame; try { frame = await api.preview({ id, time: at, hover: true }); } catch { frame = null; }
    if (frame === undefined) return; // replaced by a newer hover before it started
    if (frame) { if (hoverFrames.size >= 600) hoverFrames.delete(hoverFrames.keys().next().value); hoverFrames.set(key, frame); }
    // An older frame still lands while the pointer keeps moving, unless something newer is already showing.
    if (version > previewShown && previewHovered && current?.id === id) show(frame);
  }, 50);
}
function toast(message, action) {
  const box = $('#toast');
  box.textContent = plainNotice(message);
  if (action) {
    const button = document.createElement('button');
    button.className = 'text-button'; button.textContent = action.label;
    button.addEventListener('click', () => { box.hidden = true; action.run(); });
    box.append(' ', button);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 8000 : 5000);
}
async function attempt(fn) { try { return await fn(); } catch (error) { toast(error.message || String(error)); return null; } }
const pendingProgress = new Map();
async function save(options) {
  if (!stateLoaded) return;
  if (api.savePreferences) {
    if (!pendingProgress.size) return;
    const progress = Object.fromEntries(pendingProgress);
    recovery.persist(progress);
    const result = await api.save({ progress }, options);
    for (const [id, entry] of Object.entries(progress)) {
      if (pendingProgress.get(id) === entry) pendingProgress.delete(id);
      const confirmed = result?.progress?.[id];
      if (!confirmed) continue;
      recovery.confirm(id, entry, confirmed);
      if (library.progress[id] === entry) library.progress[id] = normalizeProgress({ [id]: confirmed })[id];
    }
    return;
  }
  for (const [id, entry] of Object.entries(library.progress)) recovery.write(id, entry);
  recovery.persist(library.progress);
  return api.save({ progress: library.progress, preferences: library.preferences, markers: library.markers || {} }, options);
}
const savePreferences = patch => api.savePreferences ? api.savePreferences(patch) : save();
let itemIndex = { items: null, byId: new Map() };
const itemById = id => { if (itemIndex.items !== library.items) itemIndex = { items: library.items, byId: new Map(library.items.map(i => [i.id, i])) }; return itemIndex.byId.get(id); };
// An episode counts as watched when any of its editions was; resume offsets stay per file (isCompleted).
const completed = id => { const item = itemById(id); return item ? episodeCompleted(item, library.items, library.progress) : isCompleted(library.progress[id]); };
// Films and episodes have their own edition support: an older server that groups films sends no episode editions.
const editionsOn = () => api.localEditions || editionServer(library);
const episodeEditionsOn = () => api.localEditions || episodeEditionServer(library);
const withEditions = items => episodeEditionsOn() ? includeEpisodeEditions(items, library.items) : items;
const runOptions = () => ({ preferences: library.preferences, progress: library.progress });
const oneEpisodeEach = episodes => episodeEditionsOn() ? collapseEpisodes(episodes, library.preferences, library.progress) : episodes;
const titleGroups = items => groupTitles(items).map(group => group[0].kind === 'show' ? oneEpisodeEach(group) : group);
const orderedEpisodes = item => oneEpisodeEach(library.items.filter(i => i.kind === 'show' && sameTitle(i, item)).sort(compareEpisodes));
function trackChoice(t) { return t ? { language: t.language, title: t.title, codec: t.codec, channels: t.channels } : null; }
function rememberTracks(changed) {
  library.preferences.tracks ||= {};
  const key = titleKey(current), fields = { audio: trackChoice(info.audio.find(t => t.index === audio)), subtitle: trackChoice(info.subtitles.find(t => t.index === subtitle)), off: subtitle === null, delay, audioDelay };
  const picked = changed.includes('subtitle') ? pickedPatch(current.id, info.subtitles.find(t => t.index === subtitle)) : null;
  rememberChoice(key, { ...Object.fromEntries(changed.map(field => [field, fields[field]])), ...picked });
}
// An added subtitle is on whenever that film or episode plays, until another is picked there.
function rememberAdded(id, track) {
  const item = library.items.find(other => other.id === id);
  if (item && track) rememberChoice(titleKey(item), addedPatch(id, track));
  return item && track ? 'Added. It will be on when you play it.' : null;
}
function rememberChoice(key, patch) {
  library.preferences.tracks ||= {};
  library.preferences.tracks[key] = mergePreferences(library.preferences, { tracks: { [key]: patch } }).tracks[key];
  // A preloaded next episode used the old choice; prepare it again with this one.
  discardPrepared();
  void attempt(() => savePreferences({ tracks: { [key]: patch } }));
}
// Title metadata comes from TMDB when configured; everything falls back to file names.
const metaKey = item => item.kind === 'show' ? titleKey(item) : item.editionGroup || item.id;
const meta = item => metadata[metaKey(item)] || null;
const displayName = item => meta(item)?.title || item.group;
// File names carry the show name and an S01E02 code; the row already shows both, so only the episode's own name is left.
const plainEpisodeName = item => {
  if (item.kind !== 'show' || item.prelude) return item.title;
  const rest = titleWithoutEdition(item).replace(item.group ?? '', '').replace(/\bS\d{1,2}\s?E\d{1,3}\b/i, '').replace(/[._]+/g, ' ').replace(/^[\s\-–·:]+|[\s\-–·:]+$/g, '');
  return rest || item.title;
};
// Folder groups ("Director's Cut", files numbered by name) and preludes do not match the show's listed episodes.
const listedEpisode = item => item.seasonGroup || item.prelude ? null : meta(item)?.episodes?.[item.season]?.[item.episode] || null;
const episodeName = item => listedEpisode(item)?.name || plainEpisodeName(item);
const artForKey = key => {
  const { hue, variant } = coverSeed(key);
  return `art v${variant}" data-hue="${hue}`;
};
const artFor = item => artForKey(metaKey(item));
function applyStyles(scope = document) {
  scope.querySelectorAll('[data-hue]').forEach(el => el.style.setProperty('--h', el.dataset.hue));
  scope.querySelectorAll('[data-progress]').forEach(el => { el.style.width = `${el.dataset.progress}%`; });
}
async function markComplete(id) {
  const item = library.items.find(i => i.id === id);
  if (!item) return;
  const old = library.progress[id] || { position: 0, duration: 0 };
  const done = !completed(id);
  if (!done && item.episodeEditionGroup) { await markMany([item], false); if (view === 'player') { renderQueue(); renderSegments(); } return; }
  if (api.setCompleted) {
    const patch = normalizeProgress(await api.setCompleted(id, done, old));
    if (!library.progress[id] || library.progress[id] === old) applyProgress(patch);
  } else {
    const hidden = item.kind === 'show' && (!!old.hidden || isContinueDismissed(withEditions(orderedEpisodes(item)), library.progress));
    applyProgress({ [id]: { ...old, duration: playedLength(item, old), completed: done, hidden, manual: true, updated: Date.now() } }, true);
    await save();
  }
  if (view === 'player') { renderQueue(); renderSegments(); }
  else { const selectedId = selected?.id; detailKeep = readDetail(); renderLibrary(); if (selectedId) detail(selectedId); }
}
// Marks several episodes watched or unwatched. A server takes one batch request; standalone builds the same change and saves it once.
async function markMany(list, done) {
  // Unmarking clears every edition of an episode; marking is complete as soon as one edition is.
  const watched = episodeWatcher(library.items, library.progress);
  const todo = (done ? list : includeEpisodeEditions(list, library.items)).filter(i => done ? !watched(i) : isCompleted(library.progress[i.id]));
  if (!todo.length) return;
  const result = await api.setCompletedMany?.(todo.map(i => i.id), done);
  if (result) {
    const patch = normalizeProgress(result);
    applyProgress(Object.fromEntries(Object.entries(patch).filter(([id, entry]) => entry.updated >= (library.progress[id]?.updated || 0))));
  } else {
    applyProgress(markedProgress(todo, library.progress, done, { episodesOf: item => withEditions(orderedEpisodes(item)) }), true);
    await save();
  }
  const episodeCount = new Set(todo.map(episodeKey)).size;
  toast(episodeCount === 1 ? (done ? 'Marked as watched.' : 'Marked as unwatched.') : `Marked ${episodeCount} episodes ${done ? 'watched' : 'unwatched'}.`);
  const selectedId = selected?.id; detailKeep = readDetail(); renderLibrary(); if (selectedId) detail(selectedId);
}
// The buttons beside a season, the whole show, or an episode: what they mark follows what the page shows.
function markTargets(button) {
  const items = selected ? orderedEpisodes(selected) : [];
  if (button.dataset.markSeason) return items.filter(i => String(seasonKey(i)) === button.dataset.markSeason);
  if (button.dataset.markShow !== undefined) return items;
  return [];
}
function applyProgress(patch, local = false) {
  Object.assign(library.progress, patch);
  for (const [id, entry] of Object.entries(patch)) {
    recovery.write(id, entry);
    if (local && api.savePreferences) pendingProgress.set(id, entry);
  }
  recovery.persist(patch);
}
async function removeContinue(id) {
  const item = library.items.find(i => i.id === id); if (!item) return;
  const siblings = item.kind === 'show' ? withEditions(orderedEpisodes(item)) : [item];
  const previous = { ...library.progress };
  const resolved = api.dismissContinue ? normalizeProgress(await api.dismissContinue(id, previous)) : {};
  const patch = dismissedProgress(siblings, previous, library.progress, resolved);
  applyProgress(patch, !api.dismissContinue);
  if (!api.dismissContinue) await save();
  if (view === 'library') rerender();
}
// Progress is offset + currentTime of the stream that belongs to `current`. While a new stream is being requested (a seek,
// an audio change, a resume) the target position counts instead, so exiting mid-load or mid-buffer still saves where you were.
function remember(leaving = false) {
  if (!current || !video || !info?.duration) return;
  settlePending?.();
  const pending = pendingStream?.id === current.id ? pendingStream.position : null;
  if (pending === null && streamId !== current.id) return;
  const old = library.progress[current.id] || {};
  const position = Math.min(info.duration || Infinity, pending ?? offset + video.currentTime);
  if (!playbackAdvanced) {
    // Played ranges include actual media playback, even if the user has already paused between samples.
    const played = video.played;
    for (let i = 0; i < played.length; i++) {
      if (played.end(i) - played.start(i) > .03) { playbackAdvanced = true; break; }
    }
  }
  if (!position && !old.position) return;
  const waitingForPlayback = current.kind === 'show' && !playbackAdvanced;
  if (waitingForPlayback && (rewatchingShow || position === old.position)) return;
  // Paused seeks can save a new position without overriding a dismissal on the server.
  const hidden = waitingForPlayback ? (old.hidden || dismissedShow || undefined) : false;
  const nearEnd = leaving && playbackAdvanced ? nearEndSeconds(library.preferences) : 0;
  const reachedEnd = !waitingForPlayback && reachedCompletion(position, info.duration, library.markers?.[current.id], nearEnd);
  const entry = { ...old, position, duration: info.duration, completed: (!rewatchingShow && !!old.completed) || (!hidden && reachedEnd), hidden, manual: false, updated: Date.now() };
  rewatchingShow = false;
  const sameVisibility = current.kind === 'show' ? old.hidden === hidden : !!old.hidden === hidden;
  if (old.position === position && old.duration === info.duration && old.completed === entry.completed && sameVisibility) return true;
  library.progress[current.id] = entry;
  if (api.savePreferences) pendingProgress.set(current.id, entry);
  recovery.write(current.id, library.progress[current.id]);
  return true;
}
// Saves the place at most once a second, but never drops the last change: a seek while paused fires one timeupdate and then
// nothing, so a save skipped by the throttle is retried when the second is up.
let saveTimer = null, settlePending = null;
// A separate clock persists playback even when media events or control rendering stall.
setInterval(() => { if (view === 'player' && video && !video.paused) checkpoint(); }, 1000);
if (api.playbackHeartbeat) setInterval(() => {
  if (view !== 'player' || !video) return;
  const active = playIntent && !video.ended && !playbackError && (!video.paused || loading);
  // A paused player still holds its prepared stream: renew it without counting as scanner activity.
  void api.playbackHeartbeat(active ? { playing: true, buffering: loading } : { playing: false });
}, 20000);
function checkpoint(now = false) {
  if (!remember()) return;
  const wait = 1000 - (Date.now() - lastSave);
  if (!now && wait > 0) { saveTimer ||= setTimeout(() => { saveTimer = null; checkpoint(true); }, wait); return; }
  clearTimeout(saveTimer); saveTimer = null; void attempt(save); lastSave = Date.now();
}
function groups(kind, ignoreQuery = false) {
  const words = tab === 'search' && !ignoreQuery ? query.trim().toLowerCase() : '';
  return titleGroups(library.items.filter(i => i.kind === kind && (!folderFilter || i.root === folderFilter)))
    .map(items => items[0].editionGroup && items[0].kind !== 'show' ? items.sort(compareEditions) : items)
    .filter(items => !words || searchText(items, meta(items[0])).includes(words));
}
const groupStatus = items => (items[0].editionGroup && items[0].kind !== 'show' ? items.some(i => completed(i.id)) : items.every(i => completed(i.id))) ? 'done' : items.some(i => completed(i.id) || library.progress[i.id]?.position > 0) ? 'progress' : 'new';
// A prelude is stored as episode 0 of the first season but is always labelled as the prelude.
const code = item => item.prelude ? 'Prelude' : `S${item.season} E${item.episode}`;
const itemMeta = item => item.kind === 'show' ? (item.prelude ? `${seasonLabel(item.season)} · Prelude` : `${seasonLabel(seasonKey(item))} · Episode ${item.episode}`) : item.kind === 'audio' ? `${item.format} · Audio` : `${item.format} · Movie`;
// Counts read "1 show", not "1 shows". Every list noun here ends in "s".
const count = (n, noun) => `${n} ${n === 1 ? noun.slice(0, -1) : noun}`;
// A movie's card says its year (the format is on the title page); a card for a movie with no year falls back to the format.
const groupMeta = items => { const item = items[0], seasons = new Set(items.map(i => i.season)).size; return item.kind === 'show' ? `${seasons} ${seasons === 1 ? 'season' : 'seasons'} · ${items.length} ${items.length === 1 ? 'episode' : 'episodes'}` : item.kind === 'movie' ? String(meta(item)?.year || item.format) : `${meta(item)?.year ? `${meta(item).year} · ` : ''}${itemMeta(item)}`; };
function cover(item, extra = '') {
  const m = meta(item);
  return `<span class="cover ${artFor(item)}">${m?.poster ? `<img src="${esc(m.poster)}" alt="" loading="lazy">` : `<span class="cover-title">${esc(displayName(item))}</span>`}${extra}</span>`;
}
function poster(items, pack = '') {
  const item = items[0], status = groupStatus(items);
  // A show's bar is the episode that would resume, not a share of the whole show.
  const at = item.kind === 'show' ? resumeTarget(withEditions(items), library.progress, undefined, library.preferences) : item, saved = library.progress[at.id], p = saved && !saved.completed ? saved : null;
  const length = playedLength(at, p), bar = status === 'progress' && length && p?.position ? `<span class="progress-track"><span class="progress-fill" data-progress="${Math.min(100, p.position / length * 100)}"></span></span>` : '';
  return `<button class="card" data-detail="${item.id}"${pack ? ` data-pack="${esc(pack)}"` : ''} aria-label="Open ${esc(displayName(item))}">${cover(item, bar)}<span class="card-name">${esc(displayName(item))}</span><span class="card-meta">${esc(groupMeta(items))}</span></button>`;
}
const hideEpisodeSpoilers = item => library.preferences.spoilerSafe === true && item.kind === 'show' && !completed(item.id);
function continueCard(i) {
  const p = library.progress[i.id] || { position: 0, duration: 0 }, length = playedLength(i, p), backdrop = meta(i)?.backdrop;
  return `<div class="continue-card"><button class="cw" data-play="${i.id}" data-exact><span class="cw-art ${artFor(i)}" data-frame="${i.kind === 'audio' || hideEpisodeSpoilers(i) ? '' : i.id}" data-time="${Math.max(0, (p.position || 0) - 1)}">${backdrop ? `<img src="${esc(backdrop)}" alt="">` : ''}<span class="cw-play">${icon('play')}</span><span class="cw-text"><span class="cw-line"><span class="card-name">${esc(displayName(i))}${i.kind === 'show' ? ` · ${code(i)}` : ''}</span><span class="card-meta">${length ? `${fmt(Math.max(0, length - p.position))} left` : 'Up next'}</span></span>${length ? `<span class="progress-track"><span class="progress-fill" data-progress="${Math.min(100, p.position / length * 100)}"></span></span>` : ''}</span></span></button><button class="remove-continue" data-remove-continue="${i.id}" aria-label="Remove ${esc(i.group)} from Continue watching">×</button></div>`;
}
// Real frames from one second before where you stopped (the moment you left, not a frame mid-cut), fetched one at a time (the preview decoder cancels overlapping requests).
const frames = new Map();
let frameRun = 0;
async function loadFrames() {
  const run = ++frameRun;
  for (const el of document.querySelectorAll('[data-frame]')) {
    if (!el.dataset.frame) continue;
    const key = `${el.dataset.frame}:${Math.floor(el.dataset.time)}`;
    let frame = frames.get(key);
    if (frame === undefined) { try { frame = await api.preview({ id: el.dataset.frame, time: Number(el.dataset.time) || 0 }); } catch { frame = null; } frames.set(key, frame); }
    if (run !== frameRun || view !== 'library') return;
    if (frame && el.isConnected) { el.querySelector('img')?.remove(); el.insertAdjacentHTML('afterbegin', '<img alt="">'); el.querySelector('img').src = frame; }
  }
}
function dock() {
  const items = [['movie', 'Movies', 'movies'], ['show', 'Shows', 'shows'], ...(library.items.some(i => i.kind === 'audio') ? [['audio', 'Music', 'music']] : []), ['search', 'Search', 'search'], ...(api.settings ? [] : [['folders', 'Folders', 'folder']]), ['downloads', 'Downloads', 'download']];
  if (api.movieRequests || api.openMovieRequests) items.push(['movie-requests', api.movieRequests?.label || 'Movie requests', 'requests']);
  return `<div class="dock-wrap"><button class="dock-back" data-action="close-detail" aria-label="Close details" title="Back (Esc)">${icon('back')}</button><nav class="dock" aria-label="Library">${items.filter(([id]) => !api.hiddenTabs?.includes(id)).map(([id, label, glyph]) => `<button class="dock-item" data-tab="${id}" ${['downloads', 'movie-requests'].includes(id) ? `aria-label="${esc(label)}"` : ''} ${tab === id && !folderFilter ? `aria-current="page" title="Back to the landing page"` : ''}>${icon(glyph)}<span class="dock-label">${esc(label)}</span>${['movie', 'show', 'audio'].includes(id) ? `<span class="sr-only"> ${groups(id).length}</span>` : ''}</button>`).join('')}</nav></div>`;
}
let savingUpdateChecks = false, appVersion = api?.version || '';
let settingsPage = null, foldersPanel = null, hostDownloadsOpen = false, savedPage = null;
const SUBTITLE_MODE_LABELS = { off: 'Off', forced: 'Forced only', always: 'Always' };
const languageLabel = code => { try { return new Intl.DisplayNames(undefined, { type: 'language' }).of(code) || code; } catch { return code; } };
const languageOptions = (value, blank) => `<option value="">${blank}</option>${LANGUAGES.map(code => `<option value="${code}"${code === value ? ' selected' : ''}>${esc(languageLabel(code))}</option>`).join('')}`;
// Where a title nothing was chosen for starts: the account's audio language and subtitle mode. Choices made per show still win.
function trackDefaultsControl() {
  const d = trackDefaults(library.preferences);
  return `<div class="set-stack" role="group" aria-label="Dub and subtitles for new titles"><label class="set-field"><span>Audio</span><select data-track-default="audio" aria-label="Preferred audio language">${languageOptions(d.audio, 'Original audio')}</select></label><div class="set-field"><span>Subtitles</span><span class="chip-row">${SUBTITLE_MODES.map(mode => `<button class="chip" data-subtitle-mode="${mode}" aria-pressed="${d.subtitles === mode}">${SUBTITLE_MODE_LABELS[mode]}</button>`).join('')}</span></div><select id="subtitle-language" data-track-default="subtitleLanguage" aria-label="Preferred subtitle language" ${d.subtitles === 'always' ? '' : 'hidden'}>${languageOptions(d.subtitleLanguage, 'Choose…')}</select></div>`;
}
function setTrackDefaults(change) {
  library.preferences.trackDefaults = { ...trackDefaults(library.preferences), ...change };
  discardPrepared(); void attempt(() => savePreferences({ trackDefaults: library.preferences.trackDefaults }));
}

// Settings: one page for every setting there is. This file owns the shared ones (playback, theme, library, about); on a
// server the web layer adds the account (`api.settings.you`), the person's own subtitles and, for the head account, the host.
const GEAR = icon('settings');
const NEAR_END_OPTIONS = NEAR_END_CHOICES.map(minutes => [String(minutes), minutes ? `Last ${minutes} min` : 'Off']);
const switchControl = (on, label, attrs) => `<button type="button" class="switch ${on ? 'on' : ''}" role="switch" aria-label="${label}" aria-checked="${on}" ${attrs}></button>`;
const chips = (items, attr, pressed, label, extraClass = '') => `<span class="chip-row${extraClass ? ` ${extraClass}` : ''}"${label ? ` role="group" aria-label="${esc(label)}"` : ''}>${items.map(([id, text]) => `<button type="button" class="chip" ${attr}="${id}" aria-pressed="${pressed(id)}">${text}</button>`).join('')}</span>`;
const canFolders = () => !api.isOffline && (api.settings ? api.settings.admin : true);
function playbackRows(ctx) {
  const remembered = Object.keys(library.preferences.tracks || {}).length;
  const forget = pill('Forget them', async () => {
    if (!await confirmDialog({ title: 'Forget remembered dub and subtitles?', body: 'Matro remembers the dub and subtitle choices you make for each show and film. They are picked up again as you watch.', action: 'Forget them' })) return;
    await savePreferences({ tracks: null }); delete library.preferences.tracks; forget.disabled = true; toast('Forgot remembered tracks.');
  });
  forget.disabled = !remembered;
  return [
    row({ label: 'Poster motion', hint: 'Posters lift and tilt as you move over them.', control: chips([['system', `Match system${reduceMotion.matches ? ' (off)' : ' (on)'}`], ['on', 'On'], ['off', 'Off']], 'data-motion', id => (library.preferences.motion || 'system') === id) }),
    row({ label: 'Dub and subtitles for new titles', hint: 'Where a show or film you have not chosen for starts. Choices made per title still win.', control: trackDefaultsControl(), block: true }),
    row({ label: 'Hide episode spoilers', hint: 'Keeps the names and stills of episodes you have not watched out of sight.', control: switchControl(library.preferences.spoilerSafe === true, 'Hide episode spoilers', 'data-action="spoiler-safe"') }),
    row({ label: 'Count as watched near the end', hint: 'Stopping in the last few minutes marks it watched.', terms: NEAR_END_OPTIONS.map(([, text]) => text), control: chips(NEAR_END_OPTIONS, 'data-near-end', id => String(nearEndMinutes(library.preferences)) === id, 'Count as watched near the end', 'near-end-choices') }),
    row({ label: 'Remembered dub and subtitles', hint: remembered ? `Remembered for ${count(remembered, 'titles')}.` : 'Nothing remembered yet.', control: forget }),
    api.settings?.playback?.(ctx),
    api.remote && row({ label: 'Connected devices', hint: 'Play on another screen, or pick up where it left off.', control: pill('Connected devices', () => { ctx.close(); openDevices(); }) }),
    !api.settings && api.subtitleSearchSettings && subtitleFinder.settingsRow()
  ];
}
const historyRow = () => el('button', { type: 'button', class: 'set-row set-link', onclick: () => document.dispatchEvent(new CustomEvent('matro:history')) }, el('div', { class: 'set-text' }, el('b', { class: 'set-label' }, 'Watch history'), el('span', { class: 'set-hint' }, 'What you played, and when')), el('span', { class: 'set-chevron', 'aria-hidden': 'true', html: icon('chevron') }));
function libraryRows(ctx) {
  const status = library.scanStatus;
  return [
    row({ label: 'Scan status', block: true, control: `<p class="set-status" ${status ? 'data-library-scan-status' : ''} role="status">${esc(status ? scanMessage(status) : 'Media library')}</p>${status ? `<ul class="scan-errors" data-library-scan-errors>${scanErrorsMarkup(status)}</ul>` : ''}<p id="scanner-status" class="set-status" role="status"></p>` }),
    row({ label: 'Refresh library', hint: api.settings ? 'Read the library from the server again.' : 'Look for new and removed files in your folders.', control: el('button', { class: 'pill small', type: 'button', 'data-action': 'refresh' }, api.isOffline ? 'Reconnect' : 'Refresh library') }),
    historyRow(),
    canFolders() && panelRow({ label: 'Folders', hint: `${count(library.folders.length, 'sources')} · ${count(library.items.length, 'items')}`, push: ctx.push, wide: false, terms: ['Add folder', 'Open files', 'Rescan folders', ...library.folders.map(base)],
      build: () => { foldersPanel = el('div', { class: 'set-folders', html: foldersPage(true) }); applyStyles(foldersPanel); return foldersPanel; }, onLeave: () => { foldersPanel = null; } })
  ];
}
function settingsSections() {
  const server = api.settings, offline = !!api.isOffline;
  return [
    server?.you && { id: 'you', label: 'You', build: ctx => server.you(ctx) },
    !offline && { id: 'playback', label: 'Playback', build: playbackRows },
    { id: 'appearance', label: 'Appearance', build: () => row({ label: 'Theme', hint: 'Follows your system unless you pick one here.', control: chips([['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], 'data-theme-mode', id => window.matroTheme?.get() === id) }) },
    // Offline there is no library to scan, but watch history still opens.
    { id: 'library', label: 'Library', build: offline ? historyRow : libraryRows },
    server?.host && { id: 'host', label: 'People and host', build: ctx => server.host({ ...ctx, subtitlesRow: () => canFindSubtitles() && subtitleFinder.settingsRow(), downloadsRow: () => panelRow({ label: 'Download to the server', hint: 'Find films and series, add magnet links and watch transfers.', push: ctx.push, wide: true, terms: ['Download settings', 'qBittorrent', 'Add a magnet', 'Movies', 'Series', 'Anime'], build: mountHostDownloads, onLeave: leaveHostDownloads }) }) },
    { id: 'about', label: 'About', build: () => [
      api.setUpdateChecks && row({ label: 'Check for updates', hint: 'Look for a newer version of Matro.', control: switchControl(library.checkForUpdates === true, 'Check for updates', 'data-update-checks') }),
      row({ label: 'Keyboard shortcuts', hint: 'Every key Matro listens for.', control: el('button', { class: 'pill small', type: 'button', 'data-action': 'shortcuts', 'aria-label': 'Keyboard shortcuts' }, 'Shortcuts') }),
      appVersion && row({ label: 'Version', control: `<span class="mono">Matro ${esc(appVersion)}</span>` }),
      metadataEnabled && note('Metadata and artwork from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.'),
      !api.settings && !api.downloadHostOnly && note('Local files and SSH media. No account, no uploads.')
    ] }
  ];
}
function mountHostDownloads() {
  hostDownloadsOpen = true;
  const node = el('div', { id: 'download-browser', 'aria-label': 'Movie, series, and anime downloads' });
  queueMicrotask(() => { if (node.isConnected) void downloads.mount(node, { embedded: true }); });
  return node;
}
function leaveHostDownloads() { hostDownloadsOpen = false; downloads.unmount(); }
function openSettings(start) {
  if (settingsPage?.layer.isConnected) return settingsPage;
  const gear = $('.help-button');
  gear?.setAttribute('aria-expanded', 'true'); gear?.classList.add('turned');
  settingsPage = openSettingsPage({ sections: settingsSections(), start, label: api.settings ? 'Profile and settings' : 'Settings',
    sub: api.settings ? library.user?.username || '' : '',
    onClose: () => {
      settingsPage = null; foldersPanel = null;
      const trigger = $('.help-button') || $('.web-profile');
      $('.help-button')?.classList.remove('turned'); $('.help-button')?.setAttribute('aria-expanded', 'false'); trigger?.focus({ preventScroll: true });
      // Closing steps back over the entry Settings opened with. Pushing a new entry would leave that one behind, and Back from the page underneath would reopen Settings.
      if (!navHistory.backIf(state => state.settings)) navHistory.push();
    } });
  applyStyles(settingsPage.layer); renderScannerStatus(); navHistory.push();
  return settingsPage;
}
function openHostDownloads(returnTo) {
  if (!api.settings) return goTab('downloads');
  if (!api.settings.admin) return;
  openSettings('host').push('Download to the server', mountHostDownloads, { wide: true, onLeave: leaveHostDownloads, returnTo });
}
// Leaving settings for somewhere else: the caller records the next history step, so closing adds none of its own.
function closeSettingsQuietly() {
  const open = historyView.isOpen() || watchPage.isOpen() || !!settingsPage?.layer.isConnected;
  navHistory.withoutPush(() => { historyView.close(true); watchPage.close(true); if (settingsPage?.layer.isConnected) settingsPage.close(); });
  return open;
}
// The avatar is there before the library is. Settings built that early show an empty account, and restoring the step before a reload closes them,
// so they wait for it. Not for long: a server that never answers can still be changed from there.
let libraryLoad = null;
window.matroSettings = { open: async start => { await Promise.race([libraryLoad, new Promise(resolve => setTimeout(resolve, 2000))]); openSettings(start); } };
// A server has no gear: the profile avatar opens the same page. Without one, the gear sits where the old footer button did.
const settingsButton = () => api.settings ? '' : `<button class="help-button ${settingsPage ? 'turned' : ''}" data-action="settings" aria-label="Settings" aria-haspopup="dialog" aria-expanded="${!!settingsPage}">${GEAR}</button>`;
// The heading is the link to the full list; the count is small type beside it, not a "See all" button.
const sectionGrid = (title, entries, total, noun, more) => entries.length ? `<section class="section"><div class="section-heading"><h2>${more ? `<button class="heading-link" data-tab="${more}">${esc(title)}${icon('chevron')}</button>` : esc(title)}</h2><span class="section-count mono"><span aria-hidden="true">${total}</span><span class="sr-only">${count(total, noun)}</span></span></div><div class="grid">${entries.map(entry => gridEntry(entry)).join('')}</div></section>` : '';
const kinds = [['show', 'Shows', 'shows'], ['movie', 'Movies', 'titles'], ['audio', 'Music & audio', 'files']];
const watchEntry = () => api.mnemo && library.whatToWatchEnabled ? `<button class="reel-spin" data-action="what-to-watch">${icon('dice')}What to watch</button>` : '';
function landingPage() {
  if (!library.items.length) return api.isOffline ? emptyShelfMarkup(false, library.user, true) : welcomeMarkup(library.user, icon);
  const continues = continueWatching(titleGroups(library.items).map(withEditions), library.progress, library.preferences).filter(item => !folderFilter || item.root === folderFilter);
  const featured = !folderFilter ? featuredTitles() : [];
  return `${folderFilter ? `<div class="page-head"><div><h1 class="page-title">${esc(base(folderFilter))}</h1><p class="page-sub">${esc(folderFilter)}</p></div><button class="text-button" data-action="all-folders">Show all folders</button></div>` : ''}
    ${featured.length ? reelMarkup(featured) : watchEntry()}
    ${continues.length ? `<section class="section"><div class="section-heading"><h2>Continue watching</h2><button class="text-button" data-action="history">Watch history</button></div><div class="cw-row">${continues.map(continueCard).join('')}</div></section>` : ''}
    ${kinds.map(([kind, title, noun]) => { const items = groups(kind); return sectionGrid(title, kind === 'movie' ? packEntries(items) : items, items.length, noun, folderFilter ? '' : kind); }).join('')}`;
}
const collectionCard = shelf => `<button class="card collection-card" data-collection="${esc(shelf.id)}" aria-expanded="false" aria-label="Open ${esc(shelf.name)}, ${shelf.groups.length} films"><span class="stack-edges" aria-hidden="true">${shelf.groups.slice(1, 4).map((group, at) => `<span class="stack-edge e${at + 1}">${cover(group[0])}</span>`).join('')}</span>${cover(shelf.groups[0][0])}<span class="card-name">${esc(shelf.name)}</span><span class="card-meta">${shelf.groups.length} films</span></button>`;
// The open collection's films stand where its stack was, then a dashed card folds them back.
const foldCard = shelf => `<button class="card fold-card" data-fold="${esc(shelf.id)}" aria-expanded="true" aria-label="Fold back ${esc(shelf.name)}"><span class="cover fold-cover">${icon('back')}<span>Fold back</span></span><span class="card-name">${esc(shelf.name)}</span><span class="card-meta">${shelf.groups.length} films</span></button>`;
const gridEntry = entry => Array.isArray(entry) ? poster(entry) : entry.id === openCollection ? foldCard(entry) + entry.groups.map(group => poster(group, entry.id)).join('') : collectionCard(entry);
// Movies with each TMDB collection packed into one entry. An open collection that no longer has two visible films folds itself.
function packEntries(items) {
  const entries = packCollections(items, meta);
  if (openCollection && !entries.some(entry => entry.id === openCollection)) { openCollection = null; queueMicrotask(() => navHistory.replace()); }
  return entries;
}
// The status chips, short-film toggle and kind/genre/sort selects shared by browse and search; `kind` only words the chips.
function browseToolbar({ kind, genres, options, short, kinds: kindChoices }) {
  const sorts = [['title', 'Title'], ['added', 'Date added'], ['year', 'Year'], ['rating', 'Rating']];
  const option = (value, label, current) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
  const select = (key, label, name, choices) => `<label class="select-pill"><span class="select-label">${label}</span><select data-browse-option="${key}" aria-label="${name}">${choices}</select>${icon('chevron')}</label>`;
  const chips = [['all', 'All'], ['new', kind === 'audio' ? 'Not played' : 'Unwatched'], ['progress', 'In progress'], ['done', kind === 'audio' ? 'Played' : 'Watched']];
  return `<div class="browse-bar">
    <div class="segmented" role="group" aria-label="Filter by status">${chips.map(([id, label]) => `<button class="segment" data-status-filter="${id}" aria-pressed="${options.status === id}">${label}</button>`).join('')}</div>
    ${short ? `<label class="toggle-pill"><input type="checkbox" data-browse-option="short"${options.short ? ' checked' : ''}>${icon('check')}Under 40 minutes</label>` : ''}
    <div class="browse-selects">
      ${kindChoices ? select('kind', 'Kind', 'Kind', kindChoices.map(([value, label]) => option(value, label, options.kind)).join('')) : ''}
      ${genres.length ? select('genre', 'Genre', 'Genre', option('', 'All', options.genre) + genres.map(name => option(name, name, options.genre)).join('')) : ''}
      ${select('sort', 'Sort', 'Sort by', sorts.map(([value, label]) => option(value, label, options.sort)).join(''))}
    </div>
  </div>`;
}
function browsePage(kind) {
  const [, title, noun] = kinds.find(([k]) => k === kind), all = groups(kind);
  const options = filtersOf(kind);
  const genres = [...new Set(all.flatMap(([item]) => meta(item)?.genres || []))].sort((a, b) => a.localeCompare(b));
  const items = browseTitles(all.filter(group => options.status === 'all' || groupStatus(group) === options.status), options, meta, displayName, library.progress);
  const entries = kind === 'movie' ? packEntries(items) : items;
  const toolbar = browseToolbar({ kind, genres, options, short: kind === 'movie' });
  const sub = count(all.length, noun);
  // One name per grid cell, so the rail's letters land on the right card while a collection is open.
  const rail = options.sort === 'title' ? letterRail(entries.flatMap(entry => Array.isArray(entry) ? [displayName(entry[0])] : Array(entry.id === openCollection ? entry.groups.length + 1 : 1).fill(displayName(entry.lead[0])))) : '';
  return `<div class="page-head"><div><h1 class="page-title">${title}</h1><p class="page-sub">${sub}${items.length !== all.length ? ` · ${items.length} shown` : ''}</p></div><div class="head-actions"><button class="icon-button" data-action="refresh" aria-label="Refresh library" title="Refresh library">${icon('refresh')}</button></div></div>
    ${toolbar}
    ${kind === 'show' ? '<section class="shows-scan" id="shows-scan" aria-labelledby="shows-scan-title"><div class="scan-heading"><h2 id="shows-scan-title">Intro &amp; outro scanning</h2><span class="scan-count"></span></div><progress aria-label="Episodes checked for intros and outros" hidden></progress><p class="scan-activity"></p></section>' : ''}
    ${items.length ? `<div class="grid">${entries.map(entry => gridEntry(entry)).join('')}</div>${rail}` : emptyShelfMarkup(all.length > 0, library.user, api.isOffline)}`;
}
// Search shows the same filters as browse, in one row under the field, and one grid of titles like a browse page.
function searchPage() {
  const words = query.trim().toLowerCase(), options = filtersOf('search');
  const present = kinds.filter(([k]) => library.items.some(i => i.kind === k)), kind = present.some(([k]) => k === options.kind) ? options.kind : 'all';
  // Genres come from the kind-filtered library before the typed text, so typing never drops the chosen genre.
  const pool = present.filter(([k]) => kind === 'all' || k === kind).flatMap(([k]) => groups(k, true));
  const genres = [...new Set(pool.flatMap(([item]) => meta(item)?.genres || []))].sort((a, b) => a.localeCompare(b));
  const genre = genres.includes(options.genre) ? options.genre : '', short = options.short && kind === 'movie', status = options.status;
  const passes = group => status === 'all' || groupStatus(group) === status;
  const wanted = { ...options, genre, short };
  const items = browseTitles(pool.filter(group => passes(group) && (!words || searchText(group, meta(group[0])).includes(words))), wanted, meta, displayName, library.progress);
  // A file follows its own title's kind, status, genre and length.
  const candidates = words ? library.items.filter(i => i.path.toLowerCase().includes(words) && (kind === 'all' || i.kind === kind) && passes([i])) : [];
  const fits = new Set((genre || short ? browseTitles(candidates.map(i => [i]), wanted, meta, displayName, library.progress) : candidates.map(i => [i])).map(([i]) => i.id));
  const files = candidates.filter(i => fits.has(i.id)).slice(0, 12);
  const toolbar = browseToolbar({ kind: kind === 'audio' ? 'audio' : 'movie', genres, options: { ...options, kind, genre, short: options.short }, short: kind === 'movie', kinds: [['all', 'All'], ...present.map(([k, title]) => [k, title])] });
  const results = items.length ? `<section class="section"><div class="grid">${items.map(group => poster(group)).join('')}</div></section>` : '';
  const fileSection = files.length ? `<section class="section"><div class="section-heading"><h2>Files</h2><span>${files.length}</span></div>${files.map(i => `<button class="file-row" data-play-file="${i.id}">${icon('file')}<span class="mono">${esc(sourcePath(i.path))}</span><small>${esc(i.format)}</small></button>`).join('')}</section>` : '';
  return search.markup({ query, toolbar, results, files: fileSection, total: items.length + files.length, fileCount: library.items.length, filtered: !!words || status !== 'all' || kind !== 'all' || !!genre || short });
}
const scanErrorsMarkup = status => status.errors.map(row => `<li>${esc(row.folder)}: ${esc(row.error)}</li>`).join('');
function renderLibraryScanStatus(status) {
  if (!status) return;
  document.querySelectorAll('[data-library-scan-status]').forEach(node => { node.textContent = scanMessage(status); });
  document.querySelectorAll('[data-library-scan-errors]').forEach(node => { node.innerHTML = scanErrorsMarkup(status); });
}
function foldersPage(inPanel = false) {
  const loose = library.items.filter(i => !library.folders.includes(i.root)).length;
  return `<div class="page-head"><div>${inPanel ? '' : '<h1 class="page-title">Folders</h1>'}<p class="page-sub">${count(library.folders.length, 'sources')} · ${count(library.items.length, 'items')}</p></div><div class="show-actions"><button class="pill" data-action="files">${icon('plus')}Open files</button><button class="pill" data-action="rescan" aria-label="Rescan folders">${icon('refresh')}Rescan</button><button class="pill" data-action="ssh">${icon('network')}Connect SSH</button><button class="pill primary" data-action="folder">${icon('plus')}Add folder</button></div></div>
    ${library.scanStatus ? `<div class="section"><p class="muted" data-library-scan-status role="status">${esc(scanMessage(library.scanStatus))}</p><ul class="scan-errors" data-library-scan-errors>${scanErrorsMarkup(library.scanStatus)}</ul></div>` : ''}
    <ul class="sources">${library.folders.map((f, index) => `<li class="source-row"><span class="source-icon">${icon(/^\\\\|^\/\//.test(f) ? 'network' : 'folder')}</span><span class="min"><span class="source-name">${esc(base(f))}</span><span class="source-path mono" title="${esc(sourcePath(f))}">${esc(sourcePath(f))}</span></span><span class="source-count">${count(library.items.filter(i => i.root === f).length, 'items')}</span><span class="source-actions"><button class="pill small" data-folder="${index}" aria-label="Browse ${esc(base(f))}">Browse</button><button class="icon-button" data-remove-folder="${index}" aria-label="Remove ${esc(base(f))} from library">${icon('trash')}</button></span></li>`).join('')}
    ${loose ? `<li class="source-row"><span class="source-icon">${icon('file')}</span><span><span class="source-name">Opened files</span><span class="source-path">Added one by one or dropped into the window</span></span><span class="source-count">${count(loose, 'items')}</span><span></span></li>` : ''}</ul>
    ${!library.folders.length && !loose ? '<p class="page-sub">No folders yet. Add one to build your library — mounted network drives work too.</p>' : ''}
    <div class="drop-hint">${icon('upload')}Drop folders or files anywhere to import · scanning is recursive</div>
    <p class="note">Removing a folder never deletes files on disk. ${library.user ? 'Progress, skip markers and uploaded subtitles' : 'Progress and skip markers'} are kept; add the same path to bring them back.</p>`;
}
let requestsPage = null;
function renderLibrary() {
  if (!stateLoaded) return;
  if (!hostDownloadsOpen) downloads.unmount();
  savedPage?.(); savedPage = null;
  view = 'library'; document.body.classList.remove('in-player');
  const movieRequests = api.movieRequests;
  if (tab === 'movie-requests' && !movieRequests) tab = 'home';
  // The head account manages requests and the server's downloads side by side.
  const split = tab === 'movie-requests' && movieRequests?.withDownloads;
  requestsPage = null;
  const page = split ? `<div class="requests-split"><div class="split-pane" id="movie-requests"></div><div class="split-pane">${downloads.markup()}</div></div>` : tab === 'movie-requests' ? '<div id="movie-requests"></div>' : tab === 'downloads' ? (api.savedDownloads ? '<div id="saved-downloads"></div>' : downloads.markup()) : tab === 'search' ? searchPage() : tab === 'folders' ? foldersPage() : ['movie', 'show', 'audio'].includes(tab) ? browsePage(tab) : landingPage();
  // Background polls re-render the page; an unchanged dock stays mounted so its backdrop blur and view transition do not flash.
  const oldDock = $('.dock-wrap'), focused = oldDock?.contains(document.activeElement) ? document.activeElement : null, focusVisible = focused?.matches(':focus-visible');
  root.innerHTML = `<div class="shell">${dock()}<main class="page">${page}</main>${settingsButton()}</div>`;
  const newDock = $('.dock-wrap'); syncLayers();
  if (oldDock && oldDock.outerHTML === newDock.outerHTML) { newDock.replaceWith(oldDock); focused?.focus({ preventScroll: true, focusVisible }); }
  else if (focused?.dataset.tab) newDock.querySelector(`[data-tab="${focused.dataset.tab}"]`)?.focus({ preventScroll: true, focusVisible });
  applyStyles(root);
  if (tab === 'search') search.wire($('.page'), { search: updateSearch });
  wireLetterRail($('.page'));
  if (tab === 'downloads') { if (api.savedDownloads) savedPage = api.savedDownloads.mount($('#saved-downloads')); else void downloads.mount($('#download-browser')); }
  if (foldersPanel?.isConnected) { foldersPanel.innerHTML = foldersPage(true); applyStyles(foldersPanel); }
  if (split) void downloads.mount($('#download-browser'), { pane: true });
  // Starting a movie download settles the movie request it was searched for.
  if (tab === 'movie-requests') requestsPage = movieRequests.mount($('#movie-requests'), request => {
    if (request.kind === 'series' || request.kind === 'season') downloads.openTitleSearch(request.title, request.year, true, request.season);
    else downloads.openMovieSearch(request.title, request.year, () => requestsPage?.handled?.(request.id));
    if (!split) openHostDownloads();
    else if (!matchMedia('(min-width:1000px)').matches) $('#download-browser')?.scrollIntoView({ block: 'start' });
  });
  setupReel(); renderScannerStatus(); void loadFrames();
}
// Delegated: search redraws its toolbar on every keystroke, so a listener per control would be lost.
root.addEventListener('change', event => {
  const control = event.target.closest?.('[data-browse-option]');
  if (!control) return;
  const key = control.dataset.browseOption;
  browseOptions.set(tab, { ...browseOptions.get(tab), [key]: key === 'short' ? control.checked : control.value });
  renderLibrary(); navHistory.replace();
  root.querySelector('[data-browse-option="' + key + '"]')?.focus();
});
// Typing re-draws everything under the field and leaves the field itself alone, so focus and caret stay.
function updateSearch(value) {
  query = value;
  const page = $('.page'), hero = page.querySelector('.search-hero'), field = hero.querySelector('.search-field'), next = document.createElement('div');
  next.innerHTML = searchPage();
  const fresh = next.querySelector('.search-hero'), after = [...fresh.children].slice([...fresh.children].findIndex(node => node.matches('.search-field')) + 1);
  while (field.nextSibling) field.nextSibling.remove();
  field.after(...after);
  while (hero.nextSibling) hero.nextSibling.remove();
  page.append(...[...next.children].filter(node => node !== fresh));
  applyStyles(page); search.wire(page, { search: updateSearch });
  navHistory.replace();
}
function rerender() {
  if (!stateLoaded || view !== 'library' || tab === 'downloads' || tab === 'movie-requests') return;
  const active = document.activeElement;
  const caret = active?.id === 'search' ? active.selectionStart : null;
  const title = active?.matches('.card[data-detail]') ? active.dataset.detail : null, pack = active?.matches('[data-collection]') ? active.dataset.collection : active?.matches('[data-fold]') ? active.dataset.fold : null;
  const focusVisible = active?.matches(':focus-visible');
  const scroll = $('.shell')?.scrollTop || 0, open = selected?.id;
  renderLibrary(); if ($('.shell')) $('.shell').scrollTop = scroll;
  if (caret !== null && $('#search')) { $('#search').focus(); $('#search').setSelectionRange(caret, caret); }
  if (open) detail(open, false);
  else if (title) root.querySelector('.card[data-detail="' + CSS.escape(title) + '"]')?.focus({ preventScroll: true, focusVisible });
  else if (pack) root.querySelector('[data-collection="' + CSS.escape(pack) + '"],[data-fold="' + CSS.escape(pack) + '"]')?.focus({ preventScroll: true, focusVisible });
}
// Landing poster reel: an endless strip moved by sideways scroll, drag or arrow keys.
const LINES = [
  ['M 92 52 C 220 14, 388 18, 438 128 C 468 206, 458 336, 432 426', 'M 452 96 C 464 118, 470 146, 466 176', 'M 38 258 C 24 290, 24 330, 40 362', 'M 18 280 C 10 310, 12 338, 24 362'],
  ['M 30 300 C 12 420, 40 566, 152 618 C 224 646, 306 640, 368 624', 'M 384 34 C 404 38, 424 48, 436 64', 'M 400 16 C 422 22, 442 36, 454 54'],
  ['M 126 30 C 266 2, 428 34, 446 204', 'M 454 236 C 468 336, 446 476, 386 566', 'M 32 118 C 20 150, 18 182, 26 212']
];
// Motion follows Windows' animation setting unless the user overrides it (preferences.motion: 'system' | 'on' | 'off').
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motionReduced = () => library.preferences.motion === 'off' || (library.preferences.motion !== 'on' && reduceMotion.matches);
// Theme changes (footer chips, OS setting) keep the chips and the poster reel in step.
window.addEventListener('matro-theme', event => {
  document.querySelectorAll('[data-theme-mode]').forEach(chip => chip.setAttribute('aria-pressed', String(chip.dataset.themeMode === window.matroTheme.get())));
  if (document.querySelector('.reel')) updateReel();
});
function applyMotion() { document.body.classList.toggle('reduce-motion', motionReduced()); watchPage.motion(); }
wireWindowStrip(); wireOverlayScroll();
reduceMotion.addEventListener('change', () => { applyMotion(); if (view === 'library') renderLibrary(); });
// The reel is driven frame by frame: mode is 'idle', 'drag' (follows the pointer), 'wheel' (follows trackpad deltas),
// 'free' (coasting on release velocity with friction) or 'spring' (easing into a poster with a soft, slightly bouncy spring).
// pos counts posters; slots repeats the titles until there are at least eight, so the loop's wrap always happens off-screen.
let reel = { pos: 0, vel: 0, target: 0, mode: 'idle', raf: 0, last: 0, list: [], slots: [], variant: 0, drag: null, hover: null, justDragged: false, samples: [], wheelTimer: null, shown: -1 };
const FRICTION = 2.4, STIFFNESS = 80, DAMPING = 2 * .8 * Math.sqrt(80), MAX_SPEED = 26;
const mod = (a, n) => ((a % n) + n) % n;
function featuredTitles() {
  const recency = items => Math.max(0, ...items.map(i => library.progress[i.id]?.hidden ? 0 : library.progress[i.id]?.updated || 0));
  // Every movie and show, most recently watched first, then newest additions.
  return [...groups('show'), ...groups('movie')].sort((a, b) => recency(b) - recency(a) || (b[0].added || 0) - (a[0].added || 0));
}
function reelMarkup(list) {
  if (!$('#reel')) {
    const key = `matro.reelStart:${api.recoveryScope || 'desktop'}`;
    const titles = list.map(([item]) => item.kind === 'show' ? titleKey(item) : item.id);
    try { reel.previousStart = localStorage.getItem(key) ?? reel.previousStart; } catch {}
    stopReel();
    clearTimeout(reel.wheelTimer);
    reel.pos = reel.target = randomReelStart(titles, reel.previousStart ?? null);
    reel.mode = 'idle';
    reel.previousStart = titles[reel.pos];
    try { localStorage.setItem(key, reel.previousStart); } catch {}
  }
  reel.list = list;
  // Enough repeats to fill both sides of a wide window, so the loop's wrap still happens beyond the faded edges.
  const copies = list.length > 1 ? Math.ceil(18 / list.length) : 1;
  reel.slots = Array.from({ length: list.length * copies }, (_, slot) => slot % list.length);
  return `<section class="showcase" id="showcase" aria-label="Featured from your library"><div class="show-meta" id="show-meta"></div><div class="reel" id="reel" tabindex="0" role="region" aria-roledescription="carousel" aria-label="Featured titles. Scroll sideways, drag, or use the arrow keys."><div class="reel-glow" id="reel-glow" aria-hidden="true"><span></span><span></span></div>${reel.slots.map((index, slot) => { const item = list[index][0], m = meta(item); return `<button class="reel-poster ${artFor(item)}" data-reel="${index}" data-slot="${slot}" tabindex="-1" ${slot >= list.length ? 'aria-hidden="true"' : ''} aria-label="${esc(displayName(item))}, featured">${m?.poster ? `<img src="${esc(m.poster)}" alt="" loading="lazy" draggable="false">` : `<span class="cover-title">${esc(displayName(item))}</span>`}<span class="glare"></span></button>`; }).join('')}<div class="reel-ratings" id="reel-ratings"></div></div><div class="reel-top" aria-hidden="true"><svg class="reel-lines" id="reel-lines" viewBox="0 0 470 650"></svg></div><div class="reel-dots" id="reel-dots" aria-hidden="true">${list.length > 12 ? '<span class="reel-count"></span>' : list.map(() => '<span></span>').join('')}</div></section>`;
}
const reelCentre = () => mod(Math.round(reel.pos), reel.list.length || 1);
const centreSlot = () => mod(Math.round(reel.pos), reel.slots.length || 1);
const slotOffset = slot => { const n = reel.slots.length; return n > 1 ? mod(slot - reel.pos + n / 2, n) - n / 2 : 0; };
// The strip runs the full window width. Posters shrink with distance from the centre and spacing follows their size,
// so the strip tapers toward both edges; each side stretches to reach its edge, where posters fade to nothing.
const POSTER_SIZE = 1.08, GAP = .8;
const posterScale = a => 1 / (1 + .15 * a + .022 * a * a);
const REACH = [0];
for (let i = 1; i <= 64; i++) { const t = i / 4; REACH.push(REACH[i - 1] + 340 * GAP * .25 * (posterScale(t - .25) + posterScale(t)) / 2); }
const reachAt = a => { const i = Math.min(63.999, a * 4), lo = Math.floor(i); return REACH[lo] + (REACH[lo + 1] - REACH[lo]) * (i - lo); };
function reelFrame() {
  const el = $('#reel'), show = $('#showcase'); if (!el || !show) return null;
  const box = el.getBoundingClientRect(), area = show.getBoundingClientRect(), start = parseFloat(getComputedStyle(show).getPropertyValue('--reel-start')) || 400;
  // A short reel (phones) caps the 510px poster so it fits whole, clear of the top bar's fade.
  const k = Math.min(Math.max(.62, Math.min(1.1, (area.width - start) / 1040)) * POSTER_SIZE, (box.height - 64) / 510), cx = area.left - box.left + start + (area.width - start) / 2;
  return { k, cx, width: box.width, stretchL: Math.max(1, (cx - 60) / (reachAt(6) * k)), stretchR: Math.max(1, (box.width - cx - 60) / (reachAt(6) * k)) };
}
function placeAt(off, f) {
  const a = Math.abs(off), dir = Math.sign(off), stretch = 1 + ((dir < 0 ? f.stretchL : f.stretchR) - 1) * Math.min(1, a / 4);
  const x = dir * reachAt(a) * f.k * stretch, y = (dir < 0 ? 46 : -26) * a * Math.max(0, 1 - a / 14) * f.k;
  const edge = Math.min(f.cx + x, f.width - f.cx - x), half = reel.slots.length > 1 ? reel.slots.length / 2 : 99;
  const o = Math.max(0, Math.min(1, (edge - 10) / (f.width * .14))) * Math.max(0, Math.min(1, (half - a) / .6));
  return { x, y, r: -2 + dir * Math.min(15, 4.6 * a), s: posterScale(a), b: 1 / (1 + .55 * a), o };
}
function updateReel() {
  const el = $('#reel'), f = reelFrame(); if (!el || !f) return;
  const centre = reelCentre(), moving = reel.mode !== 'idle';
  $('#showcase').style.setProperty('--cx', `${f.cx.toFixed(1)}px`);
  el.classList.toggle('animating', moving); el.classList.toggle('dragging', reel.mode === 'drag');
  el.querySelectorAll('.reel-poster').forEach((poster, i) => {
    const off = slotOffset(i), p = placeAt(off, f);
    // Off-screen and fully faded posters leave rendering entirely (their lazy images don't load until they come into view).
    if (p.o < .01) { if (poster.style.display !== 'none') { poster.style.display = 'none'; poster.classList.remove('tilting'); } return; }
    if (poster.style.display === 'none') poster.style.display = '';
    const tilt = reel.hover && reel.hover.index === i && !moving ? reel.hover : null;
    poster.classList.toggle('tilting', !!tilt);
    poster.style.transform = `translate(-50%, -50%) translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) perspective(900px) rotateX(${tilt ? tilt.rx.toFixed(2) : 0}deg) rotateY(${tilt ? tilt.ry.toFixed(2) : 0}deg) rotate(${p.r.toFixed(2)}deg) scale(${(p.s * (tilt ? 1.05 : 1) * f.k).toFixed(3)})`;
    // Nearer posters stack above farther ones; the whole reel stays below the rest of the page.
    poster.style.zIndex = String(100 - Math.round(Math.abs(off) * 10));
    // Distant posters sink into the page: toward black on dark, washed toward paper on light (a page-coloured veil, so dark artwork fades too).
    const light = document.documentElement.dataset.theme === 'light';
    poster.style.filter = `brightness(${(light ? 1 : p.b).toFixed(3)}) saturate(${Math.min(1, .55 + .45 * p.b).toFixed(3)})`;
    poster.style.setProperty('--wash', light ? Math.min(.8, (1 - p.b) * 1.15).toFixed(3) : '0');
    poster.style.opacity = p.o.toFixed(3); poster.style.visibility = p.o < .01 ? 'hidden' : 'visible'; poster.style.pointerEvents = p.o < .5 ? 'none' : 'auto';
    if (tilt) { poster.style.setProperty('--gx', `${tilt.gx}%`); poster.style.setProperty('--gy', `${tilt.gy}%`); }
  });
  // Hand-drawn lines appear only around the hovered poster, following it.
  const lines = $('#reel-lines'), h = reel.hover && !moving ? reel.hover : null;
  if (h) { const p = placeAt(slotOffset(h.index), f); lines.style.transform = `translate(-50%, -50%) translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) rotate(${p.r.toFixed(2)}deg) scale(${(p.s * 1.035 * f.k).toFixed(3)})`; }
  lines.style.opacity = h ? '1' : '0';
  const glow = $('#reel-glow'); glow.style.transform = `translate(-50%, -50%) scale(${f.k.toFixed(3)})`; glow.classList.toggle('hot', !!h);
  const count = $('#reel-dots .reel-count');
  if (count) count.textContent = `${centre + 1} / ${reel.list.length}`; else $('#reel-dots').querySelectorAll('span').forEach((dot, i) => dot.classList.toggle('on', i === centre));
}
function drawLines() {
  const lines = $('#reel-lines'); if (!lines) return;
  lines.innerHTML = LINES[reel.variant].map(d => `<path d="${d}"/>`).join('');
  lines.classList.remove('draw'); void lines.getBoundingClientRect(); if (!motionReduced()) lines.classList.add('draw');
}
function renderShowMeta() {
  const panel = $('#show-meta'); if (!panel || !reel.list.length) return;
  const items = reel.list[reelCentre()], item = items[0], m = meta(item), name = displayName(item);
  const target = resumeTarget(withEditions(items), library.progress, undefined, library.preferences);
  const resume = library.progress[target.id]?.position > 0 && !isCompleted(library.progress[target.id]);
  const rows = m ? [[m.peopleLabel, m.people?.slice(0, 2).join(', ')], ['Year', m.year], ['Genre', m.genres?.slice(0, 2).join(', ')]] : [];
  if (!rows.some(([, value]) => value)) rows.splice(0, rows.length, ['Type', item.kind === 'show' ? 'Series' : 'Movie'], ...(item.kind === 'show' ? [['Seasons', String(new Set(items.map(i => i.season)).size)], ['Episodes', String(items.length)]] : [['Format', item.format]]), ['Folder', item.root ? base(item.root) : 'Opened file']);
  panel.innerHTML = `<p class="show-kicker">${resume ? 'Pick up where you left off' : 'Featured from your library'}</p><h2 class="show-title ${name.length > 22 ? 'longer' : name.length > 12 ? 'long' : name.length > 7 ? 'mid' : ''}">${esc(name)}</h2><dl class="meta-list">${rows.filter(([, value]) => value).map(([label, value]) => `<div><dt>${esc(label)}</dt><dd title="${esc(value)}">${esc(value)}</dd></div>`).join('')}</dl><div class="show-actions"><button class="pill primary" data-play="${target.id}"${resume ? ' data-exact' : ''}>${icon('play')}${resume ? 'Resume watching' : 'Play'}</button><button class="pill" data-detail="${item.id}">Details</button></div>${watchEntry()}`;
  // TMDB's score, then your own Mnemo overall when you have rated it; a missing one is left out, not shown as N/A.
  const mine = mnemoUi.ratingFor(m, item.kind);
  $('#reel-ratings').innerHTML = (m?.rating ? `<div><strong>${m.rating.toFixed(1)}</strong><img class="tmdb-logo" src="assets/tmdb.svg" alt="TMDB rating" draggable="false"></div>` : '') + (mine ? `<div aria-label="Your Mnemo rating, ${mine.toFixed(1)} out of 5"><strong>${mine.toFixed(1)}<small> / 5</small></strong><span>Mnemo</span></div>` : '');
}
// Ambient glow: the centre poster is shrunk once to 24×36 pixels and eight edge regions (corners and edge midpoints) are averaged.
// Each colour then glows from the matching side of the poster. Results are cached per image, so browsing costs nothing extra.
// Spots sit on the poster's corners and edge midpoints inside a glow box much larger than the poster, so every colour fades out before the box edge.
const GLOW_SPOTS = ['39% 35%', '50% 33%', '61% 35%', '38% 50%', '62% 50%', '39% 65%', '50% 67%', '61% 65%'];
const palettes = new Map();
function vivid(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = !d ? 0 : max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  // Lift dull, dark regions just enough to read as light on the near-black page.
  return `hsl(${Math.round((h + 360) % 360)} ${Math.round(Math.min(1, s * 1.3 + .08) * 100)}% ${Math.round(Math.min(.6, Math.max(.32, l)) * 100)}%)`;
}
async function posterPalette(poster) {
  const img = poster.querySelector('img'), key = img?.src || `hue:${poster.dataset.hue}`;
  if (palettes.has(key)) return palettes.get(key);
  let colours;
  if (img) {
    try {
      if (!img.complete) await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = 24; canvas.height = 36;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, 24, 36);
      const data = ctx.getImageData(0, 0, 24, 36).data;
      // Average each 8×12 cell of a 3×3 grid, skipping the centre cell.
      colours = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2]].map(([cx, cy]) => {
        let r = 0, g = 0, b = 0;
        for (let y = cy * 12; y < cy * 12 + 12; y++) for (let x = cx * 8; x < cx * 8 + 8; x++) { const p = (y * 24 + x) * 4; r += data[p]; g += data[p + 1]; b += data[p + 2]; }
        return vivid(r / 96, g / 96, b / 96);
      });
    } catch { colours = null; }
  }
  if (!colours) { const h = Number(poster.dataset.hue) || 210; colours = GLOW_SPOTS.map((_, i) => `hsl(${(h + i * 12) % 360} 55% ${i < 3 ? 52 : 38}%)`); }
  palettes.set(key, colours);
  return colours;
}
let glowRun = 0;
async function updateGlow() {
  const glow = $('#reel-glow'), poster = document.querySelector(`.reel-poster[data-slot="${centreSlot()}"]`); if (!glow || !poster) return;
  const run = ++glowRun, colours = await posterPalette(poster);
  if (run !== glowRun || !glow.isConnected) return;
  // Cross-fade: paint the hidden layer, then swap which layer is visible.
  const [a, b] = glow.children, next = a.classList.contains('on') ? b : a;
  next.style.background = colours.map((colour, i) => `radial-gradient(circle 320px at ${GLOW_SPOTS[i]}, ${colour}, transparent)`).join(', ');
  a.classList.toggle('on', next === a); b.classList.toggle('on', next === b);
}
// One animation frame: coast with friction, hand over to the spring once slow, then render.
function stepReel(now) {
  reel.raf = 0;
  const dt = Math.min(1 / 30, Math.max(0, (now - reel.last) / 1000)); reel.last = now;
  if (reel.mode === 'free') {
    reel.pos += reel.vel * dt; reel.vel *= Math.exp(-FRICTION * dt);
    // Aim for where the coast would naturally end, so the spring keeps the throw's direction and energy.
    if (Math.abs(reel.vel) < 3.5) { reel.mode = 'spring'; reel.target = Math.round(reel.pos + reel.vel / FRICTION); }
  } else if (reel.mode === 'spring') {
    reel.vel += (-STIFFNESS * (reel.pos - reel.target) - DAMPING * reel.vel) * dt; reel.pos += reel.vel * dt;
    if (Math.abs(reel.pos - reel.target) < .0006 && Math.abs(reel.vel) < .01) { reel.pos = reel.target; reel.vel = 0; reel.mode = 'idle'; }
  }
  frameReel();
  if (reel.mode === 'free' || reel.mode === 'spring') reel.raf = requestAnimationFrame(stepReel);
}
function runReel() { if (!reel.raf) { reel.last = performance.now(); reel.raf = requestAnimationFrame(stepReel); } }
// Render the current position; the title, rating and glow follow the centre poster live as it changes.
function frameReel() {
  updateReel();
  const centre = reelCentre(); if (centre !== reel.shown) { reel.shown = centre; renderShowMeta(); void updateGlow(); }
}
function springTo(target) {
  if (motionReduced()) { cancelAnimationFrame(reel.raf); reel.raf = 0; reel.pos = target; reel.vel = 0; reel.mode = 'idle'; frameReel(); return; }
  reel.target = target; reel.mode = 'spring'; reel.hover = null; runReel();
}
function fling(velocity) {
  if (motionReduced()) return springTo(Math.round(reel.pos));
  reel.vel = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, velocity)); reel.mode = 'free'; reel.hover = null; runReel();
}
// Release speed from the last ~100 ms of movement, in posters per second.
function sample() { const now = performance.now(); reel.samples.push({ t: now, pos: reel.pos }); while (reel.samples.length > 2 && now - reel.samples[0].t > 100) reel.samples.shift(); }
// A least-squares slope over the last 100 ms before release, so one stray sample cannot flip the throw, and pausing before letting go means no throw.
function releaseSpeed() {
  const now = performance.now(), s = reel.samples.filter(p => now - p.t <= 100); reel.samples = [];
  if (s.length < 2 || s[s.length - 1].t - s[0].t < 8) return 0;
  const mt = s.reduce((sum, p) => sum + p.t, 0) / s.length, mp = s.reduce((sum, p) => sum + p.pos, 0) / s.length;
  const num = s.reduce((sum, p) => sum + (p.t - mt) * (p.pos - mp), 0), den = s.reduce((sum, p) => sum + (p.t - mt) ** 2, 0);
  return den ? num / den * 1000 : 0;
}
function stopReel() { cancelAnimationFrame(reel.raf); reel.raf = 0; reel.vel = 0; }
function reelPick(slot) {
  if (reel.justDragged) return;
  const n = reel.slots.length, base = reel.mode === 'spring' ? reel.target : Math.round(reel.pos), delta = mod(slot - mod(base, n) + Math.floor(n / 2), n) - Math.floor(n / 2);
  if (delta === 0 && reel.mode === 'idle') return openDetail(reel.list[reel.slots[slot]][0].id, document.querySelector(`.reel-poster[data-slot="${slot}"]`));
  springTo(base + delta);
}
function setupReel() {
  const el = $('#reel'); if (!el) return;
  if (!Number.isFinite(reel.pos)) reel.pos = 0;
  // A re-render mid-gesture loses the old element's listeners; ease into the nearest poster instead.
  if (reel.mode === 'drag' || reel.mode === 'wheel') { reel.mode = 'spring'; reel.target = Math.round(reel.pos); }
  reel.hover = null; reel.drag = null; reel.shown = reelCentre();
  // Place posters without animating in from their untransformed spot.
  el.classList.add('instant'); updateReel(); renderShowMeta(); void updateGlow(); void el.offsetWidth; requestAnimationFrame(() => el.classList.remove('instant'));
  if (reel.mode !== 'idle') runReel();
  // Dragging one poster-gap moves one poster.
  const posterWidth = () => reachAt(1) * (reelFrame()?.k || 1);
  el.addEventListener('wheel', event => {
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY), d = horizontal ? event.deltaX : event.shiftKey ? event.deltaY : 0;
    if (!d || reel.list.length < 2) return;
    event.preventDefault();
    // A mouse-wheel notch steps one poster; trackpad deltas move the reel directly and ride the OS's own inertia.
    if (event.deltaMode === 1 || (Math.abs(d) >= 50 && Number.isInteger(d))) return springTo((reel.mode === 'spring' ? reel.target : Math.round(reel.pos)) + Math.sign(d));
    stopReel(); reel.mode = 'wheel'; reel.hover = null; reel.pos += d / posterWidth(); sample(); frameReel();
    clearTimeout(reel.wheelTimer); reel.wheelTimer = setTimeout(() => { if (reel.mode === 'wheel') fling(releaseSpeed()); }, 90);
  }, { passive: false });
  el.addEventListener('keydown', event => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); springTo((reel.mode === 'spring' ? reel.target : Math.round(reel.pos)) + (event.key === 'ArrowRight' ? 1 : -1)); }
    else if (event.key === 'Enter' && event.target === el) { event.preventDefault(); openDetail(reel.list[reelCentre()][0].id, document.querySelector(`.reel-poster[data-slot="${centreSlot()}"]`)); }
  });
  // Posters are artwork, not files: never start the browser's image drag-and-drop.
  el.addEventListener('dragstart', event => event.preventDefault());
  el.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // Grabbing a moving reel catches it where it is.
    const caught = reel.mode !== 'idle'; stopReel(); if (caught) { reel.mode = 'drag'; updateReel(); }
    reel.drag = { x: event.clientX, pos: reel.pos, moved: false, caught }; reel.samples = []; sample();
  });
  el.addEventListener('pointermove', event => {
    const d = reel.drag;
    if (d) {
      const dx = event.clientX - d.x;
      if (d.moved || Math.abs(dx) >= 6) {
        if (!d.moved) { d.moved = true; try { el.setPointerCapture(event.pointerId); } catch { /* Capture is optional. */ } }
        reel.mode = 'drag'; reel.hover = null; reel.pos = d.pos - dx / posterWidth() * (reel.list.length > 1 ? 1 : 0); sample(); frameReel();
        return;
      }
    }
    // Hover effects belong to the centre poster only.
    const poster = event.target.closest('.reel-poster'), index = poster ? Number(poster.dataset.slot) : -1;
    if (reel.mode !== 'idle' || !poster || index !== centreSlot()) { if (reel.hover) { reel.hover = null; updateReel(); } return; }
    // Entering gives a fresh, randomly chosen set of lines; the poster's resting box is kept so tilting doesn't feed back into the cursor maths.
    const fresh = !reel.hover;
    if (fresh) { reel.variant = (reel.variant + 1 + Math.floor(Math.random() * 2)) % 3; reel.hoverBox = poster.getBoundingClientRect(); }
    const r = reel.hoverBox, px = Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)), py = Math.min(1, Math.max(0, (event.clientY - r.top) / r.height));
    // The edge under the cursor tips toward the viewer: up to 9° vertically and 13° horizontally.
    reel.hover = motionReduced() ? { index, rx: 0, ry: 0, gx: 50, gy: 30 } : { index, rx: (.5 - py) * 18, ry: (px - .5) * 26, gx: Math.round(px * 100), gy: Math.round(py * 100) };
    updateReel(); if (fresh) drawLines();
  });
  const end = () => {
    const d = reel.drag; reel.drag = null; if (!d) return;
    if (!d.moved) { if (d.caught) springTo(Math.round(reel.pos)); return; }
    reel.justDragged = true; setTimeout(() => { reel.justDragged = false; }, 0); fling(releaseSpeed());
  };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  el.addEventListener('pointerleave', () => { if (reel.hover && !reel.drag) { reel.hover = null; updateReel(); } });
}
window.addEventListener('resize', () => { if (view === 'library') updateReel(); });
const mnemoUi = createMnemoUi({ api, getLibrary: () => library, esc, toast });
// Seasons you can rate for a show, as Mnemo lists them: up to the last of TMDB's season count, the seasons you own and any season
// that already has a synced rating, with every gap filled.
function showSeasons(items, m) {
  if (selected?.kind !== 'show') return [];
  const base = mnemoUi.keyFor(m, 'show'), rated = base ? Object.keys(library.ratings || {}).filter(key => key.startsWith(`${base}:s`)).map(key => Number(key.slice(base.length + 2))) : [];
  const last = Math.max(0, Number(m?.seasonCount) || 0, ...rated.filter(Number.isInteger), ...seasonKeys(items).filter(s => typeof s === 'number'));
  return Array.from({ length: last }, (_, i) => i + 1);
}
const textCover = (key, title) => `<span class="cover ${artForKey(key)}"><span class="cover-title">${esc(title)}</span></span>`;
// A pick opens the file that was picked, so an edition or episode is not swapped for another.
const watchPage = createWatchPage({ api, el, esc, icon, textCover, applyStyles, palette: posterPalette, pickCover: id => { const item = library.items.find(entry => entry.id === id); return item ? cover(item) : ''; }, reduced: motionReduced,
  // Reels spin through the library's own covers, posters first.
  reelCovers: () => groupTitles(library.items).filter(items => items[0].kind !== 'audio').sort((a, b) => !!meta(b[0])?.poster - !!meta(a[0])?.poster).slice(0, 40).map(items => cover(items[0])),
  homeEntry: () => tab === 'home' ? $('[data-action=what-to-watch]') : null,
  onOpen: id => void attempt(async () => openDetail(id)),
  onSearch: pick => { downloads.openTitleSearch(pick.title, pick.year ? String(pick.year) : '', pick.key.startsWith('tv:')); openHostDownloads('What to watch'); },
  onRequest: pick => { api.movieRequests.prefill?.({ title: pick.title, year: pick.year ? String(pick.year) : '', kind: pick.key.startsWith('tv:') ? 'series' : 'movie', tmdbId: Number(pick.key.split(':')[1]) });
    // Already on Requests, goTab would read this as a second click on the dock and go Home; render the tab again so the form takes the prefill.
    if (tab === 'movie-requests' && !api.openMovieRequests) goTabNow('movie-requests'); else goTab('movie-requests'); },
  nav: () => navHistory, layers: syncLayers });
const openTitlePage = site => { const m = selected && meta(selected); if (m) void api.openTitlePage({ site, type: m.type || (selected.kind === 'show' ? 'tv' : 'movie'), tmdbId: m.tmdbId, imdbId: m.imdbId }); };
// Opening and closing a title hands focus to the Back button or the card so the keyboard keeps its place, without the
// focus ring: nobody pointed at it, so it only looks like a stray selection. Tab still shows the ring as usual.
function restoreFocus(element) { element?.focus({ preventScroll: true, focusVisible: false }); }
// One compact line: TMDB's score and yours (when Mnemo is linked), which opens in place to the full controls.
const ratingsLine = (m, kind, name, seasons) => {
  const tmdb = m?.rating ? `<span class="rating-tmdb" ${m.votes ? ` title="${m.votes.toLocaleString()} votes"` : ''}><span class="rating-name">TMDB</span><strong class="mono">${m.rating.toFixed(1)}</strong><small class="mono">/ 10</small></span>` : '';
  return mnemoUi.panel(m, kind, name, seasons, tmdb) || (tmdb ? `<div class="ratings">${tmdb}</div>` : '');
};
// The description shows as many lines as keep the heading section compact; "More" grows it to the full text. Measured, so no toggle when it fits.
const OVERVIEW_LINES = 4;
let overviewOpen = false, detailId = null, detailContext = null, detailKeep = null;
// The open page's scroll and focused toggle; read before renderLibrary() wipes the page when it is about to be redrawn.
const readDetail = () => { const open = $('#detail-overlay'); return open && { top: open.scrollTop, focus: document.activeElement?.dataset?.complete }; };
function fitOverview(scope) {
  const text = scope.querySelector('.detail-overview'), toggle = scope.querySelector('[data-more-toggle]'); if (!text || !toggle) return;
  const open = toggle.getAttribute('aria-expanded') === 'true', line = parseFloat(getComputedStyle(text).lineHeight) || 24, collapsed = line * OVERVIEW_LINES;
  const long = text.scrollHeight > collapsed + line / 2;
  toggle.hidden = !long; text.classList.toggle('clamped', long && !open);
  text.style.maxHeight = long ? `${open ? text.scrollHeight : collapsed}px` : '';
}
addEventListener('resize', () => { const scope = $('#detail-overlay'); if (scope) fitOverview(scope); });
function detail(id, focus = true) {
  selected = library.items.find(i => i.id === id); if (!selected) return;
  // Redrawing the page that is already open (a watched toggle, an offline change) keeps its scroll, its expanded description and the focused control.
  const keep = detailId === id && (detailKeep || readDetail()); detailKeep = null;
  if (!keep) overviewOpen = false;
  detailId = id;
  const items = selected.kind === 'show' ? orderedEpisodes(selected)
    : selected.editionGroup ? library.items.filter(item => item.editionGroup === selected.editionGroup).sort(compareEditions) : [selected];
  const m = meta(selected), name = displayName(selected), seasons = new Set(items.map(i => i.season)).size;
  // A film with several editions plays the remembered one; until one is picked, Play asks.
  const editionFilm = editionsOn() && selected.kind === 'movie' && selected.editionGroup && items.length > 1, choice = editionFilm ? chosenEdition(items, library.preferences, library.progress) : null;
  const target = choice?.item ?? resumeTarget(withEditions(items), library.progress, selected.kind !== 'show' && selected.editionGroup ? items[0] : selected, library.preferences), p = library.progress[target.id];
  const resume = p?.position > 0 && !isCompleted(p) ? target : null;
  const facts = [[m?.year, m?.genres?.slice(0, 3).join(' · ')], [selected.kind === 'show' ? `${seasons} ${seasons === 1 ? 'season' : 'seasons'} · ${items.length} ${items.length === 1 ? 'episode' : 'episodes'}` : runtimeText(m?.runtime)]].flat().filter(Boolean);
  const openSeason = selected.kind === 'show' ? shownSeason(items, target) : null;
  detailContext = { items, target };
  // A film with editions folds the choice into Play: "Play · Director's Cut" and a chevron that opens the edition list.
  const splitOpen = editionFilm ? '<span class="split-play" data-dd-anchor>' : '', splitClose = editionFilm ? editionPick(items, choice, 'edition-split') + '</span>' : '';
  const playText = editionFilm ? `<span class="split-label">Play${choice.ask ? '' : ' · ' + esc(editionNames(items).get(choice.item.id))}</span>` : 'Play now';
  const overlay = document.createElement('div'); overlay.className = 'detail'; overlay.id = 'detail-overlay'; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-labelledby', 'detail-title');
  overlay.innerHTML = `<div class="detail-hero"><span class="detail-hero-art ${artFor(selected)}">${m?.backdrop ? `<img src="${esc(m.backdrop)}" alt="" draggable="false">` : `<span class="cover-title">${esc(name)}</span>`}</span><span class="detail-hero-fade"></span></div>
    <div class="detail-body"><div class="detail-head">${m?.poster && !m.backdrop ? `<span class="detail-poster"><img src="${esc(m.poster)}" alt=""></span>` : ''}<div class="detail-title-row"><h2 id="detail-title">${esc(name)}</h2>${metadataEnabled && api.canEditMetadata !== false && selected.kind !== 'audio' ? `<button class="fix-match" data-action="fix-match">Fix metadata${icon('wrench')}</button>` : ''}</div>
      ${m?.tagline ? `<p class="detail-tagline">${esc(m.tagline)}</p>` : ''}
      ${m?.people?.length ? `<p class="detail-sub">${esc(m.peopleLabel)} <strong>${esc(m.people.slice(0, 3).join(', '))}</strong></p>` : ''}
      <p class="detail-sub">${[...facts, selected.kind === 'show' ? 'Series' : selected.kind === 'audio' ? 'Audio' : 'Movie', selected.format].map(esc).join(' <span aria-hidden="true">·</span> ')}</p>
      ${m?.overview ? `<div class="detail-about"><p class="detail-overview" id="detail-overview">${esc(m.overview)}</p><button class="text-button more-toggle" data-more-toggle aria-expanded="${overviewOpen}" aria-controls="detail-overview" hidden>${overviewOpen ? 'Less' : 'More'}</button></div>` : ''}
      <div class="detail-actions">${splitOpen}<button class="pill primary${editionFilm ? ' split-main' : ''}" data-play="${target.id}"${resume ? ' data-exact' : ''}>${icon('play')}${resume ? `${resumeLabel(target.kind === 'show' ? code(target) : '', fmt(p.position))}${playedLength(target, p) ? `<span class="resume-bar" aria-hidden="true"><span data-progress="${Math.min(100, p.position / playedLength(target, p) * 100)}"></span></span>` : ''}` : playText}</button>${splitClose}
      ${resume ? `<button class="pill" data-restart="${resume.id}">${icon('restart')}Play from start</button>` : ''}${selected.kind === 'show' ? '' : titleActions.save(items, target)}${selected.kind === 'movie' ? titleActions.subtitleButton(target) : ''}${selected.kind === 'movie' ? titleActions.mark(target) : ''}${api.offlineRemove ? `<button class="pill" data-offline-remove="${esc(includeEpisodeEditions(items, library.items).map(item => item.id).join(','))}" hidden>Remove from this device</button>` : ''}</div>
      ${ratingsLine(m, selected.kind, name, showSeasons(items, m))}</div>
    <div class="detail-panels">${selected.kind === 'show' ? episodesPanel(selected, items, resume, openSeason, target) : ''}
      ${selected.kind !== 'show' && selected.editionGroup && items.length > 1 ? editionsPanel(items) : ''}
      ${castPanel(m)}${productionPanel(m)}${filePanel(selected, m)}</div></div>`;
  $('#title-links').hidden = !m?.tmdbId; $('#imdb-link').hidden = !m?.imdbId;
  document.querySelectorAll('.detail').forEach(old => old.remove()); root.append(overlay); syncLayers(); applyStyles(overlay); titleActions.paint(overlay);
  fitOverview(overlay); mnemoUi.paint(overlay); mnemoUi.syncLink(m, selected.kind); void mnemoUi.refresh(m, selected.kind, showSeasons(items, m));
  if (keep) { overlay.scrollTop = keep.top; restoreFocus(keep.focus && overlay.querySelector(`[data-complete="${CSS.escape(keep.focus)}"]`)); }
  else if (focus) restoreFocus($('.dock-back'));
}
const menuToggle = (cls, label, content) => `<button class="${cls} menu-toggle" data-menu aria-haspopup="true" aria-expanded="false" aria-label="${esc(label)}">${content}</button>`;
const titleActions = createTitleActions({ api, $, esc, icon, code, completed, menuToggle, toast, canFind: canFindSubtitles, rememberAdded });
const subtitleFinder = createFindSubtitles({ api, toast, dialogStep: close => navHistory.dialogStep(close), offline: () => !!api.isOffline || !navigator.onLine });
api.onOfflineChange?.(() => titleActions.paint());
// Cast and production come from TMDB; a missing portrait gets the generated cover, like missing posters do.
const castPanel = m => m?.cast?.length ? `<section class="panel flat cast-panel" aria-labelledby="cast-h"><div class="panel-head"><h3 id="cast-h">Cast</h3></div><div class="cast-grid">${m.cast.map(c => `<div class="cast-member"><span class="cast-photo art" data-hue="${coverSeed(c.name).hue}">${c.photo ? `<img src="${esc(c.photo)}" alt="" loading="lazy" draggable="false">` : icon('person')}</span><strong>${esc(c.name)}</strong>${c.role ? `<small>${esc(c.role)}</small>` : ''}</div>`).join('')}</div></section>` : '';
// Where the file lives and what it is; it sits flat on the page like the other sections.
const filePanel = (item, m) => {
  const cast = starring(m);
  return `<section class="panel flat file" aria-labelledby="file-h"><div class="panel-head"><h3 id="file-h">File</h3></div><div class="facts"><div><p>Format</p><strong>${esc(item.format)}</strong><small>${item.kind === 'show' ? 'Series' : item.kind === 'audio' ? 'Audio' : 'Movie'}</small></div><div><p>Source</p><strong>${esc(item.root ? base(item.root) : 'Opened file')}</strong><small>${sshSource(item.path) ? 'SSH media' : 'Local file'}</small></div>${cast ? `<div><p>Starring</p><strong>${esc(cast.value)}</strong>${cast.sub ? `<small>${esc(cast.sub)}</small>` : ''}</div>` : ''}</div><div class="path-box">${icon('folder')}<span class="mono">${esc(sourcePath(item.path))}</span></div><p class="note">${FILE_NOTE}</p></section>`;
};
function productionPanel(m) {
  const facts = productionFacts(m);
  return facts.length ? `<section class="panel flat" aria-labelledby="production-h"><div class="panel-head"><h3 id="production-h">Production</h3></div><div class="facts">${facts.map(([label, value, sub]) => `<div><p>${esc(label)}</p><strong>${esc(value)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`).join('')}</div></section>` : '';
}
// Which edition Play opens lives in the shared dropdown. Closed it stays quiet: a chevron beside Play, or "2 editions" on an episode.
// Picking changes the default; it does not start playback. Each row carries its runtime and size.
function editionPick(editions, choice, variant) {
  const names = editionNames(editions);
  const ask = choice.ask ? `<option value="" selected data-trigger="${editions.length} editions">Ask each time</option>` : '';
  const options = editions.map(e => `<option value="${esc(e.id)}" data-detail="${esc(editionDetail(e))}"${!choice.ask && e.id === choice.item.id ? ' selected' : ''}>${esc(names.get(e.id))}</option>`).join('');
  return `<span class="edition-pick ${variant}"><select data-edition-pick="${esc(editionKey(editions[0]))}" aria-label="Edition">${ask}${options}</select></span>`;
}
function editionsPanel(items) {
  return `<section class="panel flat" aria-labelledby="editions-title"><div class="panel-head"><h3 id="editions-title">Editions</h3></div>
    ${items.map(item => {
      const size = formatBytes(item.size || undefined);
      const p = library.progress[item.id], label = editionNames(items).get(item.id);
      return `<button class="match-row edition-row" data-play="${item.id}" data-play-edition="${item.id}">
        ${icon('play')}<span class="min"><strong>${esc(label)}</strong><small>${esc([size, p?.position > 0 && !completed(item.id) ? 'Resume at ' + fmt(p.position) : ''].filter(Boolean).join(' · '))}</small></span>
      </button>`;
    }).join('')}</section>`;
}

// Episodes: one season at a time behind season tabs, each episode a card with its TMDB still, summary and progress.
let detailSeason = null;
const episodeInfo = item => hideEpisodeSpoilers(item) ? null : listedEpisode(item);
function episodeCard(i, resume) {
  const e = episodeInfo(i), p = library.progress[i.id], done = completed(i.id), now = resume?.id === i.id, pct = playedLength(i, p) ? Math.min(100, p.position / playedLength(i, p) * 100) : 0;
  const facts = [runtimeText(e?.runtime), episodeState(p, fmt, done)].filter(Boolean);
  return `<div class="episode-entry ${now ? 'current' : ''}"><button class="episode-row" data-play="${i.id}"><span class="episode-still ${artFor(i)}">${e?.still ? `<img src="${esc(e.still)}" alt="" loading="lazy" draggable="false">` : ''}<span class="episode-code">${code(i)}</span>${pct && !done ? `<span class="progress-track"><span class="progress-fill" data-progress="${pct}"></span></span>` : ''}<span class="episode-play">${icon('play')}</span></span><span class="episode-text min"><strong>${esc(episodeName(i))}</strong><small>${facts.map(esc).join(' · ')}</small>${e?.overview ? `<span class="episode-overview">${esc(e.overview)}</span>` : ''}</span></button>${canFindSubtitles() ? `<button class="icon-button episode-find" data-find-subtitles="${i.id}" aria-label="Find subtitles for ${esc(code(i))}" title="Find subtitles">${icon('subtitles')}</button>` : ''}${episodeEditionsOn() && i.episodeEditionGroup ? episodeEditions(i) : ''}</div>`;
}
function episodeEditions(item) {
  const all = editionsOf(library.items.filter(other => other.kind === 'show' && sameTitle(other, item)), item);
  return all.length > 1 ? `<div class="episode-edition">${editionPick(all, chosenEdition(all, library.preferences, library.progress), 'edition-quiet')}</div>` : '';
}
function shownSeason(items, target) {
  return seasonKeys(items).find(s => detailSeason?.key === titleKey(target) && String(s) === detailSeason.season) ?? seasonKey(target);
}
// What the Save control saves follows the season on show: the episode Play would start in it, or its first episode.
const saveTarget = (items, target, season) => String(seasonKey(target)) === String(season) ? target : items.find(i => String(seasonKey(i)) === String(season)) || target;
const canAttachSeason = items => typeof api.attachSeasonEditions === 'function' && api.canAttachSeasonEditions !== false && items.some(i => !i.seasonGroup && !i.prelude && (i.season ?? 1) > 0);
// Three flat areas, no panel behind them: season pills (left), show actions (right), then the episodes, each its own bordered row.
function episodesPanel(selected, items, resume, open, target) {
  const seasons = seasonKeys(items), attachable = canAttachSeason(items);
  const stats = s => { const eps = items.filter(i => seasonKey(i) === s); return { eps, watched: eps.filter(i => completed(i.id)).length }; };
  return `<section class="episodes" aria-labelledby="episodes-h"><h3 id="episodes-h" class="sr-only">Episodes</h3><div class="episodes-bar">${seasons.length > 1 ? `<div class="chip-row season-tabs" role="tablist" aria-label="Seasons">${seasons.map(s => { const { eps, watched } = stats(s); return `<button class="chip" role="tab" data-season-tab="${esc(s)}" aria-selected="${s === open}" aria-pressed="${s === open}">${esc(seasonLabel(s))}<span class="season-count">${watched}/${eps.length}</span></button>`; }).join('')}</div>` : ''}<div class="episodes-actions"><span class="save-slot">${titleActions.save(items, saveTarget(items, target, open))}</span><button class="text-button" data-mark-show>${markShowLabel(items.every(i => completed(i.id)))}</button>${preludeActions(items)}</div></div>${seasons.map(s => { const { eps, watched } = stats(s); return `<section class="season" data-season-panel="${esc(s)}" ${s === open ? '' : 'hidden'}><div class="season-bar"><h3 class="season-heading">${esc(seasonLabel(s))} · ${eps.length} ${eps.length === 1 ? 'episode' : 'episodes'} · ${watched} watched</h3><div class="season-bar-actions">${attachable && typeof s === 'string' ? `<button class="text-button" data-attach-season="${esc(s)}">Attach as editions…</button>` : ''}<button class="text-button" data-mark-season="${esc(s)}">${markSeasonLabel(watched === eps.length)}</button></div></div><div class="episode-grid">${eps.map(i => episodeCard(i, resume)).join('')}</div></section>`; }).join('')}</section>`;
}
// Any file can be the prelude, whatever it is called: the picker opens in the show's folder.
const preludeActions = items => api.canEditPrelude === false ? '' : items.some(i => i.prelude) ? `<button class="text-button" data-action="pick-prelude">Change prelude…</button><button class="text-button" data-action="clear-prelude">Remove prelude</button>` : '<button class="text-button" data-action="pick-prelude">Add prelude…</button>';
async function attachSeasonEditions(seasonGroup) {
  const key = selected?.groupId; if (!key) return;
  const all = library.items.filter(i => i.kind === 'show' && i.groupId === key && !i.prelude);
  const sources = all.filter(i => i.seasonGroup === seasonGroup).sort(compareEpisodes);
  const targets = groupEpisodes(all.filter(i => !i.seasonGroup && (i.season ?? 1) > 0))
    .map(group => [...group].sort(compareEditions)[0])
    .sort(compareEpisodes);
  if (!sources.length || !targets.length) return;
  const outcome = await askAttachEditions({
    seasonGroup,
    sources,
    targets,
    episodeLabel: item => `${code(item)} · ${episodeName(item)}`,
    esc,
    failure,
    submit: ({ label, attachments }) => api.attachSeasonEditions({ key, label, attachments }),
  });
  if (!outcome) return;
  library = outcome.result;
  if (outcome.result.metadata) metadata = outcome.result.metadata;
  const reopen = library.items.find(i => i.id === outcome.firstTargetId)
    || library.items.find(i => i.groupId === key && i.kind === 'show' && !i.prelude)
    || library.items.find(i => i.groupId === key);
  selected = reopen || null;
  if (reopen && !library.items.some(i => i.groupId === key && i.seasonGroup === seasonGroup)) {
    detailSeason = { key: titleKey(reopen), season: String(seasonKey(reopen)) };
  }
  toast(`Attached ${outcome.count} ${outcome.count === 1 ? 'edition' : 'editions'} as ${outcome.label}.`);
  rerender();
  navHistory.replace();
}
async function setPrelude(clear) {
  const key = selected?.groupId; if (!key) return;
  const updated = await api.setPrelude({ key, clear }); if (!updated) return;
  library = updated; if (updated.metadata) metadata = updated.metadata; toast(clear ? 'Prelude removed.' : 'Prelude set. It plays before episode 1.');
  const reopen = library.items.find(i => i.groupId === key && i.kind === 'show' && !i.prelude) || library.items.find(i => i.groupId === key);
  selected = reopen || null; rerender();
}
function toggleOverview(button) {
  const open = button.getAttribute('aria-expanded') !== 'true', text = $('#detail-overview'); if (!text) return;
  overviewOpen = open; button.setAttribute('aria-expanded', String(open)); button.textContent = open ? 'Less' : 'More';
  text.classList.toggle('clamped', !open);
  text.style.maxHeight = `${open ? text.scrollHeight : (parseFloat(getComputedStyle(text).lineHeight) || 24) * OVERVIEW_LINES}px`;
}
function showSeason(season) {
  if (!selected) return;
  detailSeason = { key: titleKey(selected), season };
  document.querySelectorAll('[data-season-panel]').forEach(panel => { panel.hidden = panel.dataset.seasonPanel !== season; });
  document.querySelectorAll('[data-season-tab]').forEach(tab => { const on = tab.dataset.seasonTab === season; tab.setAttribute('aria-selected', String(on)); tab.setAttribute('aria-pressed', String(on)); });
  const slot = document.querySelector('.save-slot');
  if (slot && detailContext) { slot.innerHTML = titleActions.save(detailContext.items, saveTarget(detailContext.items, detailContext.target, season)); titleActions.paint($('#detail-overlay')); }
  navHistory.replace();
}
// A show's still, then the title's backdrop, then its poster; none while spoilers are hidden, so the generated cover shows.
const historyView = createHistoryView({ el, getLibrary: () => library, displayName, episodeName, code, fmt, artKey: metaKey, hidden: hideEpisodeSpoilers, year: item => meta(item)?.year,
  image: item => hideEpisodeSpoilers(item) ? '' : listedEpisode(item)?.still || meta(item)?.backdrop || meta(item)?.poster || '',
  openTitle: id => { closeSettingsQuietly(); if (library.items.some(item => item.id === id)) openDetail(id); else navHistory.replace(); }, nav: () => navHistory, layers: syncLayers });
// Manual TMDB matching: search, then pin a result (or none) to the title.
let matchItem = null, matchTimer, matchRun = 0;
const cleanName = text => String(text).replace(/[._]+/g, ' ').replace(/\s*[[(]?\b(?:19|20)\d{2}\b[\])]?.*$/, '').trim() || String(text);
const movieLanguages = [
  ['', 'Default'], ['original', 'Original language'], ['pl-PL', 'Polski'], ['en-US', 'English'],
  ['de-DE', 'Deutsch'], ['es-ES', 'Español'], ['fr-FR', 'Français'], ['it-IT', 'Italiano'],
  ['ja-JP', '日本語'], ['ko-KR', '한국어'], ['pt-BR', 'Português (Brasil)'], ['uk-UA', 'Українська'], ['zh-CN', '简体中文'],
];
function matchLanguage(preference = '') {
  return `<form id="match-language-form" class="match-language"><label for="match-language">Metadata language</label>
    <div><select id="match-language">${movieLanguages.map(([value, label]) =>
      `<option value="${value}"${value === preference ? ' selected' : ''}>${label}</option>`).join('')}</select>
      <button class="pill small" type="submit" disabled>Apply</button></div><p class="scan-note" aria-live="polite"></p></form>`;
}
function openMatch(item) {
  if (!item) return;
  matchItem = item; let dialog = $('#match-dialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'match-dialog'; dialog.className = 'match-dialog'; dialog.setAttribute('aria-labelledby', 'match-title'); document.body.append(dialog); }
  const m = meta(item);
  dialog.innerHTML = `<div class="section-heading"><h2 id="match-title">${m ? 'Fix metadata' : 'Match with TMDB'}</h2><button class="icon-button" data-action="close-match" aria-label="Close">×</button></div>
    ${m && api.setMetadataLanguage ? matchLanguage(m.language) : ''}
    <p class="match-note">Pick the right ${item.kind === 'show' ? 'series' : 'movie'} for <span class="mono">${esc(item.kind === 'show' ? item.group : base(item.path))}</span>.</p>
    <div class="search-field small">${icon('search')}<input id="match-query" type="search" aria-label="Search TMDB" autocomplete="off" value="${esc(m?.title || cleanName(item.group))}"></div><div id="match-results" class="match-results" aria-live="polite"></div><div class="match-footer"><button class="text-button" data-match-none>${m ? '<strong>Remove the match</strong><small>Use the file name and the cover Matro generates</small>' : 'Keep using the file name'}</button><button class="pill small" data-action="close-match">Cancel</button></div>`;
  dialog.showModal();
  const form = $('#match-language-form');
  const input = $('#match-query');
  input.addEventListener('input', () => { clearTimeout(matchTimer); matchTimer = setTimeout(() => void runMatchSearch(), 300); });
  input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(matchTimer); void runMatchSearch(); } });
  if (form) {
    const select = form.querySelector('select'), button = form.querySelector('button'), status = form.querySelector('p');
    const current = select.value;
    select.addEventListener('change', () => { button.disabled = select.value === current; status.textContent = ''; });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = select.disabled = true;
      status.textContent = 'Updating title and artwork…';
      try {
        metadata = await api.setMetadataLanguage({ key: metaKey(item), language: select.value || null });
        if (form.isConnected && dialog.open) { dialog.close(); matchItem = null; }
        toast(`Metadata language set to ${select.selectedOptions[0].textContent}.`);
        rerender();
      } catch (error) {
        status.textContent = failure(error);
        button.disabled = select.disabled = false;
      }
    });
    select.focus();
  } else { input.focus(); input.select(); }
  void runMatchSearch();
}
async function runMatchSearch() {
  const run = ++matchRun, list = $('#match-results'); if (!list || !matchItem) return;
  list.innerHTML = '<p class="scan-note">Searching TMDB…</p>';
  let results;
  try { results = await api.searchMetadata({ kind: matchItem.kind, query: $('#match-query').value }); } catch (error) { if (run === matchRun) list.innerHTML = `<p class="scan-note">${esc(failure(error))}</p>`; return; }
  if (run !== matchRun) return;
  const currentId = meta(matchItem)?.tmdbId;
  list.innerHTML = results.length ? results.map(r => `<button class="match-row" data-match-pick="${r.id}">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : `<span class="match-thumb art" data-hue="${coverSeed(r.title).hue}"></span>`}<span class="min"><strong>${esc(r.title)}</strong>${r.year ? ` <small>${esc(r.year)}</small>` : ''}<span class="match-overview">${esc(r.overview || 'No description on TMDB.')}</span></span>${r.id === currentId ? '<span class="match-current">Current</span>' : ''}</button>`).join('') : '<p class="scan-note">No results. Try a shorter title or the original-language name.</p>';
  applyStyles(list);
}
async function assignMatch(tmdbId) {
  const item = matchItem; if (!item) return;
  const list = $('#match-results'); if (list) list.innerHTML = '<p class="scan-note">Loading details…</p>';
  metadata = await api.assignMetadata({ key: metaKey(item), tmdbId });
  $('#match-dialog')?.close(); matchItem = null;
  toast(tmdbId === null ? 'Using the file name for this title.' : `Matched with ${displayName(item)}.`); rerender();
}
function closeDetail(internal = false) {
  if (!internal && selected && navHistory.backIf(s => s.detail === selected.id)) return;
  closeMenus();
  const id = selected?.id, card = document.querySelector(`.card[data-detail="${id}"]`), centre = document.querySelector(`.reel-poster[data-slot="${centreSlot()}"]`);
  // Shrink back into the card (or the centre reel poster) the title came from, when it is on screen.
  const back = card?.querySelector('.cover') || (reel.list[reelCentre()]?.some(i => i.id === id) ? centre : null);
  const overlay = $('#detail-overlay'); selected = null;
  if ($('#reel')) renderShowMeta(); // a rating changed in Details shows on the reel
  if (!internal) { if (id && navHistory.stateMatches(s => s.detail === id)) navHistory.replace(); else navHistory.push(); }
  if (overlay && canAnimate()) {
    // Drop the id at once so the page underneath (and the dock's Back button) behave as closed while this plays out.
    overlay.removeAttribute('id'); overlay.style.pointerEvents = 'none';
    const hero = overlay.querySelector('.detail-hero'), to = back?.getBoundingClientRect();
    const runs = [overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 340, easing: 'ease-in', fill: 'forwards' })];
    if (to) runs.push(hero.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: insetFrom(to, hero.getBoundingClientRect()) }], { duration: 380, easing: EASE, fill: 'forwards' }));
    Promise.all(runs.map(run => run.finished)).finally(() => overlay.remove());
  } else overlay?.remove();
  restoreFocus(card || document.querySelector(`[data-detail="${id}"]`));
}
function ib(name, label, action, extra = '') { return `<button class="icon-button ${extra}" data-action="${action}" aria-label="${label}" title="${label}">${icon(name)}</button>`; }
let stopping = Promise.resolve();
function stopPlayback(token, keepUrl, options) {
  stopping = stopping.catch(() => {}).then(() => { if (token === generation) return api.stop(keepUrl, options); });
  return stopping;
}
// The edition picked on purpose becomes the default for its title.
const editionPicks = createEditionPicks();
function setEdition(item) {
  const key = editionKey(item), token = editionPicks.start(key, library.preferences.editions?.[key]);
  library.preferences.editions = { ...library.preferences.editions, ...rememberEdition(item).editions };
  void attempt(async () => {
    try { await savePreferences(rememberEdition(item)); editionPicks.settle(key, token, item.id); }
    catch (error) {
      const { rollback, to } = editionPicks.settle(key, token, undefined);
      if (rollback) {
        const editions = { ...library.preferences.editions };
        if (to === undefined) delete editions[key]; else editions[key] = to;
        library.preferences.editions = editions;
        if (detailId && $('#detail-overlay')) detail(detailId, false);
        renderShowMeta();
      }
      throw error;
    }
  });
}
async function pickEdition(id) {
  const item = library.items.find(i => i.id === id); if (!item) return;
  if (editionKey(item) && (item.kind === 'show' ? episodeEditionsOn() : editionsOn())) setEdition(item);
  return play(id, true);
}
// Play on a title with several editions and none chosen yet asks which one.
async function playOrAsk(id) {
  const item = library.items.find(i => i.id === id), on = item?.kind === 'show' ? episodeEditionsOn() : editionsOn();
  const editions = on && item && editionKey(item) ? editionsOf(library.items, item) : [];
  if (editions.length < 2) return play(id);
  const choice = chosenEdition(editions, library.preferences, library.progress);
  // Title-level Play opens the edition the title plays, whichever file the button carried; the exact file is explicit.
  // A remembered pick is explicit; a file chosen only by progress still yields to a download-upgrade favourite.
  if (!choice.ask) return play(choice.item.id, library.preferences.editions?.[editionKey(item)] === choice.item.id);
  // A fresh Play with a saved download-upgrade favourite plays it without asking.
  if (Object.values(library.movieEditions || {}).some(group => group.editions.includes(id) && group.favorite && library.items.some(other => other.id === group.favorite))) return play(id);
  const pick = await askEdition({ editions, title: displayName(item), esc, icon, resumeAt: edition => library.progress[edition.id]?.position > 0 && !completed(edition.id) ? 'Resume at ' + fmt(library.progress[edition.id].position) : '' });
  if (pick) return pickEdition(pick.id);
}
async function play(id, compareEdition = false, remotePosition, fromHistory = false) {
  const editions = !compareEdition && remotePosition === undefined && Object.values(library.movieEditions || {}).find(group => group.editions.includes(id));
  const favorite = !fromHistory && editions?.favorite && library.items.some(item => item.id === editions.favorite);
  if (favorite) id = editions.favorite;
  const item = library.items.find(i => i.id === id); if (!item) return;
  const token = ++generation; subtitleGeneration++;
  if (sleepMode === 'episode' && current?.id !== id) setSleepTimer('off');
  // Starting playback from the library always opens with Up next closed; next, previous and autoplay keep it as it was.
  const fromLibrary = view !== 'player';
  const prevScroll = fromLibrary ? $('.shell')?.scrollTop || 0 : undefined;
  if (fromLibrary) queueOpen = false;
  hidePreview(); remember(true);
  // The web checkpoint is already durable locally. Playback can switch while it syncs.
  if (api.savedPlayback) void attempt(save);
  else await save();
  if (token !== generation) return;
  let saved = await api.savedPlayback?.(id);
  if (token !== generation) return;
  // Online, a saved copy plays only when it holds the tracks this title opens with; otherwise the title streams.
  if (saved && api.inspectOnline) {
    const full = await api.inspectOnline(id).catch(() => null);
    if (token !== generation) return;
    // Asking the server also drops what it no longer has from the saved copy, so that is read again.
    if (full) saved = await api.savedPlayback(id);
    if (token !== generation) return;
    if (saved && full && !savedServes(saved.info, full, choiceFor(library.preferences, titleKey(item), item.id), library.preferences, canSwitchSavedAudio())) saved = null;
  }
  loading = true; frameRun++; selected = null;
  // A preloaded stream is used only if its track choice still matches what this title would pick now.
  const fresh = remotePosition === undefined && prepared?.id === id && (!saved || prepared.url.split('#')[0] === saved.url)
    && (({ audio: a, subtitle: s, delay: d, audioDelay: x }) => a === prepared.audio && s === prepared.subtitle && d === prepared.delay && x === prepared.audioDelay)(chooseTracks(item, prepared.info));
  const ready = fresh ? prepared : null; if (ready) prepared = null; discardPrepared();
  closeSettingsQuietly(); savedPage?.(); savedPage = null;
  resetPlayer(); playIntent = true;
  await stopPlayback(token, saved?.url || ready?.url, saved ? { background: true } : undefined);
  if (token !== generation) { if (ready) releaseBuffer(ready.element); return; }
  current = item; savedAsset = saved || null; view = 'player'; sidePanel = null; subtitle = null; lastSubtitle = null; lastExternalText = null; subtitleText = null; delay = 0; audioDelay = 0; playbackError = ''; markerDraft = null; segmentStatus = '';
  if (item.kind === 'show') {
    rewatchingShow = completed(id);
    dismissedShow = isContinueDismissed(withEditions(orderedEpisodes(item)), library.progress);
  }
  info = { duration: 0, audio: [], subtitles: [], chapters: [] }; renderPlayer(ready?.element);
  if (!fromHistory) { if (fromLibrary) pushPlayerEntry(id, prevScroll); else navHistory.replace(); playerIdx = history.state?.idx ?? 0; }
  try {
    if (ready) {
      // Preloaded: tracks were chosen and the stream has been buffering; the inspect call only tells the scanner what plays.
      ({ info, audio, subtitle, delay, audioDelay, subtitleText } = ready); if (!saved) void api.inspect(id).catch(() => {});
    } else {
      const metadata = saved ? { ...saved.info, qualities: [] } : await api.inspect(id); if (token !== generation) return; info = metadata;
      // Without audioTracks only the first saved track can play, so the others are not offered.
      savedAudioHidden = saved && !canSwitchSavedAudio() ? Math.max(0, info.audio.length - 1) : 0;
      if (savedAudioHidden) info = { ...info, audio: info.audio.slice(0, 1) };
      ({ audio, subtitle, delay, audioDelay } = chooseTracks(item, info));
      if (info.subtitles.find(t => t.index === subtitle)?.text) {
        const text = saved ? saved.subtitles[subtitle] ?? null : await api.subtitles({ id, index: subtitle }).catch(() => null);
        if (token !== generation) return;
        subtitleText = text;
        if (text === null) subtitle = null;
      }
    }
    if (saved) info = { ...info, duration: savedDuration(item, saved) };
    updateMetadata();
    const start = remotePosition === undefined ? startAt(item, info.duration) : Math.min(remotePosition, Math.max(0, info.duration - .1));
    // Starting an already watched title begins a new viewing session with a resumable position.
    if (item.kind !== 'show' && library.progress[id] && (library.progress[id].hidden || completed(id) && !start)) {
      const entry = library.progress[id];
      applyProgress({ [id]: { ...entry, ...(completed(id) && !start ? { position: 0, completed: false } : {}), hidden: false, updated: Date.now() } }, true);
    }
    if (ready) await adoptStream(ready, token); else await loadStream(start, playIntent, token, saved?.url);
    if (token !== generation) return;
    if (saved) void attempt(save);
    else await save();
    if (token === generation && !saved) void detectMarkers(id);
  } catch (error) { if (token === generation) playbackFailed(error); }
}
// Where the player's history entry sits, and the title page still owed after a Back that jumped past it.
let playerIdx = 0, returnPage = null;
const titlePageId = id => groupTitles(library.items).find(group => group.some(item => item.id === id))?.[0].id;
// The title's details entry always lies under the player's, so every way out is the same step back.
function pushPlayerEntry(id, prevScroll) {
  const page = titlePageId(id);
  if (!navHistory.stateMatches(s => !s.settings && !s.history && !s.watch && s.detail && titlePageId(s.detail) === page)) {
    navHistory.push(prevScroll, { detail: page, season: null, player: null, settings: false, history: false, watch: false });
  }
  navHistory.push(prevScroll);
}
function chooseTracks(item, details) {
  const choice = choiceFor(library.preferences, titleKey(item), item.id);
  return { ...initialTracks(details, choice, library.preferences), delay: choice?.delay || 0, audioDelay: choice?.audioDelay || 0 };
}
function startAt(item, duration) {
  const progress = library.progress[item.id];
  if (!progress || isCompleted(progress)) return 0;
  if (item.kind === 'show') return Math.min(progress.position, Math.max(0, duration - .1));
  return reachedPlaybackEnd(progress.position, duration) ? 0 : progress.position;
}
// Near the end of an episode (the last 45 seconds, or once its outro starts) the next queue item is prepared: tracks are
// chosen as play() would and its stream opens in a detached video element, so the first seconds are already buffered
// when this one ends and the next starts without waiting. The shared service prepares the stream ahead on disk.
const PRELOAD_LEAD = 45;
let prepared = null, preparing = null;
function discardPrepared() { preparing = null; if (!prepared) return; releaseBuffer(prepared.element); prepared.element.removeAttribute('src'); prepared.element.load(); prepared = null; }
async function prepareNext(position) {
  if (!current || !info?.duration || preparing || loading) return;
  const id = adjacentEpisode(1); if (!id || prepared?.id === id) return;
  const inOutro = reachedOutro(position, info.duration, library.markers?.[current.id] || []);
  if (info.duration - position > PRELOAD_LEAD && !inOutro) return;
  discardPrepared();
  const run = preparing = { id }, from = current.id, stale = () => preparing !== run || current?.id !== from;
  try {
    const item = library.items.find(i => i.id === id); if (!item) return;
    const details = await api.prepare(id), tracks = chooseTracks(item, details);
    let text = null;
    if (details.subtitles.find(t => t.index === tracks.subtitle)?.text) { try { text = await api.subtitles({ id, index: tracks.subtitle }); } catch { tracks.subtitle = null; } }
    if (stale()) return;
    const bitmapSubtitle = details.video ? details.subtitles.find(t => t.index === tracks.subtitle && t.bitmap)?.index ?? null : null;
    const result = await api.stream({ id, offset: startAt(item, details.duration), audio: tracks.audio, bitmapSubtitle, subtitleDelay: tracks.delay, audioDelay: tracks.audioDelay, preload: true, ...playbackOptions(details, tracks.audio) });
    if (stale()) return;
    const element = document.createElement('video'); element.playsInline = true; element.crossOrigin = 'anonymous'; element.preload = 'auto'; element.src = result.progressive ? result.url : bufferPlayback(element, result.url, details.duration - result.offset, !!details.video); element.load();
    prepared = { id, info: details, ...tracks, subtitleText: text, offset: result.offset, url: result.url, diagnostics: result.diagnostics, element };
  } catch { /* Preloading only saves time; the next item still starts the regular way. */ }
  finally { if (preparing === run) preparing = null; }
}
// A saved copy of a file the library no longer has runs as long as it measures.
function measureSaved() {
  if (!savedAsset || video?.getAttribute('src')?.split('#')[0] !== savedAsset.url) return;
  const duration = savedDuration(current, savedAsset, video.duration);
  if (duration !== info.duration) { info = { ...info, duration }; updateMetadata(); }
}
async function adoptStream(ready, token) {
  diagnostics = ready.diagnostics; renderTracks();
  offset = ready.offset; streamId = current.id; pendingStream = null; measureSaved(); applySubtitle(); updateTime(); showMessage(); updateToggle();
  if (playIntent) try { await video.play(); } catch (error) { if (token === generation && error.name !== 'AbortError') playbackFailed(error); }
}
const inPictureInPicture = player => !!player && document.pictureInPictureElement === player;
const canPictureInPicture = player => !!(document.pictureInPictureEnabled && player?.videoWidth && !player.disablePictureInPicture && typeof player.requestPictureInPicture === 'function');
function updateFullscreenButton() {
  const button = $('#fullscreen-button'); if (!button) return;
  const label = fullscreenActive ? 'Exit fullscreen (F)' : 'Fullscreen (F)';
  button.innerHTML = icon(fullscreenActive ? 'exitFullscreen' : 'fullscreen'); button.setAttribute('aria-label', label); button.title = label;
}
// The picture's size as it plays (after any quality tier), not the file's codec or container.
function updateQualityBadge() {
  const badge = $('#quality-badge'); if (!badge) return;
  badge.textContent = info?.video && video?.videoWidth ? resolutionLabel(video.videoWidth, video.videoHeight) : '';
  badge.parentElement.classList.toggle('has-badge', !!badge.textContent);
}
function updatePictureInPicture() {
  const button = $('[data-action="picture-in-picture"]');
  if (!button) return;
  const entered = inPictureInPicture(video);
  button.hidden = !entered && !canPictureInPicture(video);
  button.classList.toggle('active', entered);
  button.setAttribute('aria-pressed', String(entered));
  button.title = entered ? 'Exit picture-in-picture' : 'Picture-in-picture';
}
async function togglePictureInPicture() {
  if (inPictureInPicture(video)) await document.exitPictureInPicture();
  else if (canPictureInPicture(video)) await video.requestPictureInPicture();
}

let autoSkip;
function renderPlayer(adopt = null) {
  autoSkip = createAutoSkip();
  document.body.classList.add('in-player');
  const heading = current.kind === 'show' ? `${displayName(current)} · ${code(current)}` : current.kind === 'movie' ? [meta(current)?.year, runtimeText(meta(current)?.runtime)].filter(Boolean).join(' · ') : itemMeta(current);
  const isShow = current.kind === 'show';
  root.innerHTML = `<div class="player-layout"><main class="stage" tabindex="-1"><video id="video" playsinline crossorigin="anonymous"></video><div id="subtitle-overlay" class="subtitle-overlay"><div id="subtitle-caption" class="subtitle-caption"></div></div><div class="player-top">${ib('back', 'Back (Esc)', 'library')}<div class="player-heading"><h1><span>${esc(isShow ? episodeName(current) : displayName(current))}</span></h1><p>${esc(heading)}</p></div><div class="player-actions" id="player-actions"></div></div><div class="stage-message" id="stage-message"></div><div class="player-controls"><div class="timeline"><span class="time time-pair"><span id="position">0:00</span><span class="time-sep" aria-hidden="true">/</span><span id="duration">0:00</span></span><div class="seek-area"><div class="seek-marks" id="seek-marks" aria-hidden="true"></div><input class="seek" id="seek" type="range" min="0" max="1" step=".1" value="0" aria-label="Seek"><div id="seek-preview" class="seek-preview" role="tooltip" aria-label="Seek preview" hidden><img id="seek-preview-image" alt="Frame preview" hidden><span id="seek-preview-status">Loading preview…</span><strong id="seek-preview-section" hidden></strong><output id="seek-preview-time"></output></div></div><span class="time" id="remaining" title="Time left">-0:00</span></div><div class="control-row"><div class="control-group">${ib('prev', 'Previous episode', 'previous')}<button class="icon-button skip-button" data-action="backward" aria-label="Back ${SKIP} seconds" title="Back ${SKIP} seconds (←)">${skipIcon(true, SKIP)}</button><button class="icon-button play-toggle" id="play-toggle" data-action="toggle" aria-label="Play">${icon('play')}</button><button class="icon-button skip-button" data-action="forward" aria-label="Forward ${SKIP} seconds" title="Forward ${SKIP} seconds (→)">${skipIcon(false, SKIP)}</button>${ib('next', 'Next episode', 'next')}${ib('volume', 'Mute (M)', 'mute')}<input id="volume" class="volume" type="range" min="0" max="${MAX_VOLUME}" step=".01" value="${library.preferences.volume}" aria-label="Volume"><output class="volume-value" id="volume-value"></output></div><div class="control-group"><button class="icon-button" id="tracks-button" data-action="tracks" aria-label="Audio and subtitles" title="Audio and subtitles" aria-expanded="false">${icon('tracks')}</button><button class="icon-button settings-button" id="settings-button" data-action="player-settings" aria-label="Playback settings" title="Playback settings" aria-expanded="false">${icon('settings')}<span class="quality-badge" id="quality-badge"></span></button>${isShow ? ib('queue', 'Up next', 'queue', queueOpen ? 'active' : '') : ''}<button class="icon-button" data-action="picture-in-picture" aria-label="Picture-in-picture" aria-pressed="false" title="Picture-in-picture" hidden>${icon('pictureInPicture')}</button><button class="icon-button" id="fullscreen-button" data-action="fullscreen"></button></div></div></div><div id="segment-tools" class="segment-tools"></div><div id="tracks"></div></main><aside id="queue" class="queue-panel" aria-label="Up next" tabindex="-1" ${isShow && queueOpen ? '' : 'hidden'}></aside></div>`;
  if (adopt) { $('#video').replaceWith(adopt); adopt.id = 'video'; adopt.dataset.preloaded = String(adopt.readyState); }
  video = $('#video'); applyVolume(library.preferences.volume); updateVolume(); applySubStyle(); updateFullscreenButton();
  trackFilter = ''; unfolded = new Set(); panelView = null;
  $('#tracks').addEventListener('keydown', panelKeys); $('#tracks').addEventListener('input', panelInput);
  const player = video, events = playerEvents = new AbortController();
  setupSubtitleOverlay(events.signal);
  // The stage narrows when Up next docks beside it (and with the window): an open panel follows its button and stays inside.
  const stageSize = new ResizeObserver(() => { if (sidePanel) anchorPanel($('#tracks .tracks-panel')); }); stageSize.observe($('.stage')); events.signal.addEventListener('abort', () => stageSize.disconnect());
  startMediaSession();
  let skipping = false;
  let recoveryTimer, recoveryAttempts = 0;
  const recover = () => {
    clearTimeout(recoveryTimer);
    if (video !== player || view !== 'player' || !playIntent) return;
    if (recoveryAttempts++ >= 2) {
      playbackFailed(new Error('The media service stopped responding. Check the connection, then try again.')); return;
    }
    if (player.error) player.dataset.forceTranscode = 'true';
    const at = pendingStream?.id === current?.id ? pendingStream.position : offset + (player.currentTime || 0), token = ++generation;
    void loadStream(at, true, token).catch(error => { if (token === generation) playbackFailed(error); });
  };
  events.signal.addEventListener('abort', () => { clearTimeout(recoveryTimer); playerStatus.stop(); });
  const watchBuffering = () => { clearTimeout(recoveryTimer); const token = generation; recoveryTimer = setTimeout(() => { if (token === generation) recover(); }, 25000); };
  const listen = (name, callback) => player.addEventListener(name, event => { if (video === player && view === 'player') callback(event); }, { signal: events.signal });
  for (const event of ['loadedmetadata', 'resize', 'emptied', 'enterpictureinpicture']) listen(event, updatePictureInPicture);
  for (const event of ['loadedmetadata', 'resize', 'emptied']) listen(event, updateQualityBadge);
  listen('leavepictureinpicture', () => {
    updatePictureInPicture();
    if (!loading && !pendingStream) { playIntent = !player.paused; updateToggle(); }
    checkpoint(true);
  });
  updatePictureInPicture();
  listen('timeupdate', () => {
    if (sleepDeadline && Date.now() >= sleepDeadline) expireSleepTimer();
    checkpoint(); updateTime();
    const position = offset + player.currentTime;
    void prepareNext(position);
    if (skipping || !playIntent || player.paused || player.seeking || loading || pendingStream || library.preferences.autoSkip !== true) return;
    const target = autoSkip.target(library.markers?.[current.id] || [], position, info.duration);
    if (target === null) return;
    skipping = true;
    void attempt(() => seek(target, true)).finally(() => { skipping = false; });
  });
  listen('progress', updateTime);
  listen('ratechange', updateTime);
  listen('playing', () => { clearTimeout(recoveryTimer); if (playIntent && !video.paused) void api.playbackState(true); loading = false; playbackError = ''; showMessage(); updateToggle(); scheduleIdle(); });
  listen('play', () => { if (inPictureInPicture(player)) { playIntent = true; updateToggle(); } });
  listen('pause', () => { if (inPictureInPicture(player) && !loading && !pendingStream) playIntent = false; if (!playIntent) void api.playbackState(false); loading = false; showMessage(); updateToggle(); $('.stage')?.classList.remove('idle'); if (remember()) void attempt(save); });
  listen('waiting', () => { loading = playIntent && !video.paused; if (loading) { void api.playbackState({ playing: true, buffering: true }); watchBuffering(); } showMessage(); });
  listen('stalled', watchBuffering);
  listen('ended', () => {
    // A truncated response is not the end of the movie. Keep the queue and
    // resume position intact and recover from the original media timeline.
    if (loading || !info?.duration) return;
    if (!reachedPlaybackEnd(offset + player.currentTime, info.duration)) { recover(); return; }
    const stop = sleepMode === 'episode' || (sleepDeadline && Date.now() >= sleepDeadline);
    if (stop) expireSleepTimer();
    else setPlaying(false);
    remember(true); void attempt(save); if (!stop && library.preferences.autoplay) void step(1);
  });
  listen('error', recover);
  listen('durationchange', measureSaved);
  listen('click', () => toggle());
  listen('dblclick', () => api.window('fullscreen'));
  $('#seek').addEventListener('input', e => { showTimes(Number(e.target.value)); fillRange(e.target); });
  $('#seek').addEventListener('change', e => { void attempt(() => seek(Number(e.target.value))); });
  $('#seek').addEventListener('pointermove', hoverSeek);
  $('#seek').addEventListener('pointerleave', hidePreview);
  $('#seek').addEventListener('blur', hidePreview);
  $('#volume').addEventListener('input', e => { setVolume(Number(e.target.value)); });
  $('.stage').addEventListener('mousemove', () => { $('.stage').classList.remove('idle'); scheduleIdle(); });
  renderQueue(); renderSegments(); showMessage();
}
const fillRange = input => input.style.setProperty('--fill', `${(Number(input.value) - Number(input.min)) / Math.max(1e-9, Number(input.max) - Number(input.min)) * 100}%`);
// Volume runs to 150%: the element covers 0–100% and a Web Audio gain stage adds the boost above it. The gain graph is only
// built once the boost is first used, since routing an element through Web Audio can't be undone for that element.
const MAX_VOLUME = 1.5;
let audioContext = null, boost = null;
function playbackOptions(details, track, force = false) {
  const player = video || document.createElement('video');
  const hdr = !!details.hdrDirectMime && (matchMedia('(video-dynamic-range: high)').matches || matchMedia('(dynamic-range: high)').matches)
    && player.canPlayType(details.hdrDirectMime) === 'probably';
  let channels = 2;
  if ((details.audio.find(audio => audio.index === track)?.channels ?? 0) >= 6 && player.canPlayType('audio/mp4; codecs="mp4a.40.2"')) {
    try {
      audioContext ||= new AudioContext();
      if (audioContext.destination.maxChannelCount >= 6) channels = 6;
    } catch { /* Default to stereo without a reported audio output. */ }
  }
  return { hdr, channels, forceTranscode: force };
}
function applyVolume(value) {
  if (!video) return;
  video.volume = Math.min(1, value);
  if (value > 1 && boost?.element !== video) {
    try {
      audioContext ||= new AudioContext();
      if (audioContext.destination.maxChannelCount >= 6) audioContext.destination.channelCount = 6;
      const gain = audioContext.createGain(); audioContext.createMediaElementSource(video).connect(gain).connect(audioContext.destination);
      boost = { element: video, gain };
    } catch { boost = null; }
  }
  if (boost?.element === video) { boost.gain.gain.value = Math.max(1, value); void audioContext.resume(); }
}
const currentVolume = () => boost?.element === video ? video.volume * boost.gain.gain.value : video.volume;
function updateVolume() { const input = $('#volume'), output = $('#volume-value'); if (!input || !video) return; const volume = currentVolume(); input.value = volume; fillRange(input); output.textContent = video.muted ? 'Muted' : `${Math.round(volume * 100)}%`; output.classList.toggle('boosted', !video.muted && volume > 1.005); }
function scheduleIdle() { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (view === 'player' && !video.paused && !sidePanel && !loading && !previewHovered && !$('.stage').querySelector(':focus-visible')) $('.stage').classList.add('idle'); }, 3200); }
// The saved file holds the kept tracks in the order its info lists them.
function applySavedAudio() {
  const tracks = video?.audioTracks, at = info.audio.findIndex(track => track.index === audio);
  if (!savedAsset || !tracks || tracks.length < 2 || at < 0) return;
  for (let i = 0; i < tracks.length; i++) tracks[i].enabled = i === at;
}
function updateMetadata() {
  updateQualityBadge();
  $('#seek').max = info.duration || 1; $('#duration').textContent = fmt(info.duration); showTimes(offset + (video?.currentTime || 0)); renderSeekMarks();
  // A panel opened while the file was still being inspected fills in now, keeping its focus.
  if (sidePanel) renderTracks();
}
async function loadStream(position, shouldPlay = true, token = generation, savedUrl) {
  playIntent = shouldPlay; loading = true; playbackError = ''; showMessage(); updateToggle(); pendingStream = { id: current.id, position };
  const result = savedUrl ? { url: savedUrl, offset: 0, diagnostics: savedDiagnostics } : await api.stream({ id: current.id, offset: position, audio, bitmapSubtitle: bitmapTrack()?.index ?? null, subtitleDelay: delay, audioDelay, ...playbackOptions(info, audio, video.dataset.forceTranscode === 'true') }); if (token !== generation) return;
  diagnostics = result.diagnostics; if (panelRoot(sidePanel) === 'settings') renderTracks();
  offset = result.offset; streamId = current.id;
  const player = video, start = Math.max(0, position - offset);
  // Preserve the target until this source has reached it. load() emits zero-time
  // updates and pause events which must not replace a resume point with zero.
  const settle = () => {
    if (token !== generation || video !== player) {
      if (settlePending === settle) settlePending = null;
      player.removeEventListener('timeupdate', settle); return;
    }
    if (player.readyState >= 2 && !player.seeking && player.currentTime >= start - .25) {
      pendingStream = null; if (settlePending === settle) settlePending = null; player.removeEventListener('timeupdate', settle);
    }
  };
  settlePending = settle;
  player.addEventListener('loadedmetadata', () => { if (token === generation && video === player && start) player.currentTime = start; }, { once: true });
  player.addEventListener('timeupdate', settle);
  if (savedAsset && String(result.url).split('#')[0] === savedAsset.url) player.addEventListener('loadedmetadata', () => { if (video === player) applySavedAudio(); }, { once: true });
  releaseBuffer(video);
  video.src = result.progressive ? result.url : bufferPlayback(video, result.url, info.duration - offset, !!info.video); video.load(); applySubtitle(); updateTime();
  if (playIntent) { try { await video.play(); } catch (error) { if (token === generation && error.name !== 'AbortError') playbackFailed(error); } }
  // A paused stream only gets its first frame now; re-apply cue timings so the subtitle for this moment appears without pressing play.
  else { video.addEventListener('loadeddata', () => { loading = false; showMessage(); adjustCues(); }, { once: true }); }
}
async function seek(position, automatic = false) {
  if (!info.duration || !current) return;
  const target = Math.max(0, Math.min(info.duration - .1, position));
  if (!automatic) autoSkip.seek(target);
  const shouldPlay = playIntent;
  const relative = target - offset;
  // Fragmented streams can buffer frames before Chromium exposes a seekable range.
  const ranges = video.src.startsWith('blob:') ? video.buffered : video.seekable;
  for (let i = 0; i < ranges.length; i++) if (relative >= ranges.start(i) && relative <= ranges.end(i)) {
    // A buffered seek supersedes any startup resume target, even if the first
    // timeupdate has not fired yet. Save this seek rather than the old target.
    pendingStream = null; settlePending = null; video.currentTime = relative; updateTime(); checkpoint(true); return;
  }
  const token = ++generation, load = loadStream(target, shouldPlay, token); checkpoint(true); await load;
}
function remotePlayback() {
  if (!video || view !== 'player' || streamId !== current?.id || playbackError) return null;
  const position = pendingStream?.id === current.id ? pendingStream.position : offset + video.currentTime;
  return { itemId: current.id, position, playing: !video.paused };
}
async function setRemotePlaying(playing) {
  const player = video;
  playIntent = playing;
  if (playing) {
    try { await player.play(); }
    catch (error) {
      if (player === video) { playIntent = false; updateToggle(); }
      throw error;
    }
  } else player.pause();
  if (player === video) { updateToggle(); void api.playbackState(playing); }
}
async function receiveRemote({ action, itemId, position }) {
  if (action === 'start') {
    if (!library.items.some(item => item.id === itemId)) throw new Error('That title is unavailable on this device.');
    await play(itemId, false, position);
    if (remotePlayback()?.itemId !== itemId || video.paused) throw new Error('Could not start playback here.');
    return;
  }
  if (remotePlayback()?.itemId !== itemId) throw new Error('This device changed titles.');
  if (action === 'seek') {
    await seek(position);
    if (remotePlayback()?.itemId !== itemId) throw new Error('Could not seek on this device.');
  } else await setRemotePlaying(action === 'play');
}
function openDevices(itemId) {
  const player = itemId ? null : video;
  const start = itemId ? {
    label: 'Play on selected device',
    snapshot: () => ({ itemId, position: isCompleted(library.progress[itemId]) ? 0 : library.progress[itemId]?.position || 0 }),
  } : view === 'player' ? {
    label: 'Continue on selected device',
    snapshot: () => {
      const snapshot = player === video && remotePlayback();
      if (!snapshot) return null;
      return { ...snapshot, pause: async () => { if (video === player) await setRemotePlaying(false); } };
    },
  } : undefined;
  return api.remote?.open({
    start,
    title: id => { const item = library.items.find(item => item.id === id); return item && (item.kind === 'show' ? episodeName(item) : displayName(item)); },
    continueHere: playback => receiveRemote({ ...playback, action: 'start' }),
  });
}
// Left: elapsed / total. Right: time left, from the same whole seconds so elapsed + left always adds up to the total shown.
function showTimes(position) { $('#position').textContent = fmt(position); $('#remaining').textContent = `-${fmt(wholeSeconds(info.duration) - wholeSeconds(position))}`; }
function updateTime() {
  if (!video || view !== 'player') return;
  const position = Math.min(info.duration || Infinity, offset + (video.currentTime || 0)), seek = $('#seek');
  showTimes(position); if (document.activeElement !== seek) seek.value = position;
  const loaded = video.dataset.bufferComplete === 'true' ? info.duration : offset + (video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0);
  seek.style.setProperty('--buffered', `${info.duration ? Math.min(100, loaded / info.duration * 100) : 0}%`);
  fillRange(seek); updateSkip(position); markChapter(playhead());
  if (Number.isFinite(info.duration) && info.duration > 0) navigator.mediaSession?.setPositionState?.({
    duration: info.duration, position: Math.min(info.duration, Math.max(0, pendingStream?.position ?? position)), playbackRate: video.playbackRate
  });
}
function updateToggle() {
  const btn = $('#play-toggle'); if (!btn) return;
  btn.innerHTML = icon(playIntent ? 'pause' : 'play'); btn.setAttribute('aria-label', playIntent ? 'Pause' : 'Play');
  if (navigator.mediaSession) navigator.mediaSession.playbackState = video.paused ? 'paused' : 'playing';
}
function setPlaying(value) {
  if (!video) return;
  playIntent = value; void api.playbackState(value);
  if (!value) video.pause();
  else if (video.getAttribute('src')) void attempt(() => video.play());
  updateToggle();
}
function toggle() { if (video?.getAttribute('src')) setPlaying(!playIntent); }
function setSleepTimer(mode) {
  clearTimeout(sleepTimer); sleepMode = mode;
  const delayMs = Number(mode) * 60_000;
  sleepDeadline = delayMs > 0 ? Date.now() + delayMs : 0;
  if (sleepDeadline) sleepTimer = setTimeout(expireSleepTimer, delayMs);
  if (panelRoot(sidePanel) === 'settings') renderTracks();
}
function expireSleepTimer() {
  setSleepTimer('off'); setPlaying(false); toast('Sleep timer ended.');
}
const mediaActions = ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'];
function startMediaSession() {
  const session = navigator.mediaSession; if (!session) return;
  if (typeof MediaMetadata === 'function') {
    const show = current.kind === 'show', artwork = meta(current)?.poster;
    session.metadata = new MediaMetadata({
      title: show ? episodeName(current) : displayName(current),
      artist: show ? displayName(current) : 'Matro',
      album: show ? seasonLabel(seasonKey(current)) : '',
      artwork: artwork ? [{ src: new URL(artwork, document.baseURI).href }] : []
    });
  }
  const jump = (by) => seek(offset + video.currentTime + by);
  const handlers = {
    play: () => setPlaying(true), pause: () => setPlaying(false),
    seekbackward: ({ seekOffset = SKIP }) => jump(-seekOffset),
    seekforward: ({ seekOffset = SKIP }) => jump(seekOffset),
    seekto: ({ seekTime }) => { if (Number.isFinite(seekTime)) return seek(seekTime); },
    previoustrack: () => step(-1), nexttrack: () => step(1)
  };
  for (const action of mediaActions) {
    try { session.setActionHandler(action, detail => void attempt(() => handlers[action](detail))); }
    catch { /* Browser support varies by action. */ }
  }
}
function stopMediaSession() {
  const session = navigator.mediaSession; if (!session) return;
  for (const action of mediaActions) {
    try { session.setActionHandler(action, null); } catch { /* Unsupported action. */ }
  }
  session.setPositionState?.(); session.playbackState = 'none'; session.metadata = null;
}
function setVolume(value) { if (!video) return; const volume = Math.round(Math.max(0, Math.min(MAX_VOLUME, value)) * 100) / 100; applyVolume(volume); video.muted = false; library.preferences.volume = volume; updateVolume(); const btn = document.querySelector('[data-action="mute"]'); if (btn) btn.innerHTML = icon('volume'); void attempt(() => savePreferences({ volume })); }
function showMessage() {
  const message = $('#stage-message'); if (!message) return;
  playerStatus(message, { error: playbackError, loading, idle: !info.video ? `<div class="audio-art ${artFor(current)}">${icon('music')}</div><h2>${esc(current.group)}</h2><p>${esc(current.format)} · Audio</p>` : '' });
  applyStyles(message);
}
// On a phone the queue is a sheet over the picture; it makes way for the error card. Same query as touch.js.
const queueSheet = matchMedia('(max-width:720px), (pointer:coarse) and (max-height:480px)');
function playbackFailed(error) {
  if (!playbackError && queueSheet.matches) { queueOpen = fullscreenQueueOpen = false; renderQueue(); }
  loading = false; playbackError = error.message || String(error); showMessage();
}
async function retryPlayback() {
  // Nothing was inspected yet, so there is no stream to ask for again: start the title over.
  if (!info.duration) return play(current.id);
  const token = ++generation;
  try { await loadStream(pendingStream?.id === current.id ? pendingStream.position : offset + video.currentTime, true, token); }
  catch (error) { if (token === generation) playbackFailed(error); }
}
function refreshQueue() {
  discardPrepared();
  if (view === 'player') renderQueue();
}
const queueView = createQueueView({ getLibrary: () => library, getCurrent: () => view === 'player' ? current : null,
  completed, displayName, episodeName, episodeInfo, hideEpisodeSpoilers, artFor, code, fmt, icon, esc });
function renderQueue() {
  const panel = $('#queue'); if (!panel) return;
  const isShow = current?.kind === 'show';
  const visible = isShow && (fullscreenActive ? fullscreenQueueOpen : queueOpen);
  panel.hidden = !visible;
  document.querySelector('[data-action="queue"]')?.classList.toggle('active', visible);
  $('.player-layout')?.classList.toggle('with-queue', visible);
  const focused = panel.contains(document.activeElement) ? document.activeElement : null, key = focused && focusKey(focused);
  const at = focused ? [...panel.querySelectorAll('.queue-row')].findIndex(row => row.contains(focused)) : -1;
  patchInner(panel, isShow ? queueView.markup() : '');
  if (key && document.activeElement !== panel.querySelector(key)) {
    // A focused episode that left the list hands focus to the row now in its place (or the one before), else the panel.
    const rows = panel.querySelectorAll('.queue-row'), row = rows[Math.min(at, rows.length - 1)], name = key.startsWith('[') && key.slice(1, key.indexOf('='));
    (panel.querySelector(key) || (at >= 0 && row && ((name && row.querySelector(`[${name}]`)) || row.querySelector('button'))) || panel).focus({ preventScroll: true });
  }
  applyStyles(panel); updateSkip(offset + (video?.currentTime || 0));
  for (const [action, direction] of [['previous', -1], ['next', 1]]) { const button = $(`.control-row [data-action="${action}"]`); if (button) button.disabled = !adjacentEpisode(direction); }
}
function adjacentEpisode(direction) {
  if (!current || current.kind !== 'show') return null;
  return (direction < 0 ? previousEpisode(library.items, current.id, runOptions()) : nextEpisode(library.items, current.id, runOptions()))?.id ?? null;
}
async function step(direction) { const id = adjacentEpisode(direction); if (id) await play(id); }
const scanningSegments = new Set();
function acceptMarkers(id, detected) {
  library.markers ||= {};
  const manual = (library.markers[id] || []).filter(s => s.source !== 'automatic');
  library.markers[id] = [...manual, ...detected.filter(s => s.source === 'automatic' && !manual.some(m => m.start < s.end && m.end > s.start))];
}
async function saveManualMarkers(changes, replaceType = false) {
  if (!changes.length) return;
  library.markers ||= {};
  if (api.saveMarkers) {
    Object.assign(library.markers, await api.saveMarkers({ changes, replaceType }));
    return;
  }
  for (const { id, markers } of changes) {
    const kept = (library.markers[id] || []).filter(s => !markers.some(m => replaceType && m.type === s.type || m.start < s.end && m.end > s.start));
    library.markers[id] = [...kept, ...markers];
  }
  await save();
}
async function detectMarkers(id, force = false) {
  library.markers ||= {};
  if (!current || current.kind !== 'show' || scanningSegments.has(id)) return;
  if (!force && library.markers[id]?.some(s => s.source === 'automatic')) { renderSegments(); return; }
  scanningSegments.add(id); segmentStatus = 'Comparing season episodes…'; renderSegments(); renderTracks();
  try {
    const detected = await api.segments({ id, force });
    acceptMarkers(id, detected);
    await save();
    if (current?.id === id) segmentStatus = detected.length ? 'Markers ready. Background scanning continues through your library.' : 'No reliable repeats found. Background scans will check full episodes for more matches.';
  } catch (error) { if (current?.id === id && error.name !== 'AbortError') segmentStatus = `Detection unavailable: ${failure(error)}`; }
  finally { scanningSegments.delete(id); if (current?.id === id) { renderSegments(); renderTracks(); } }
}
function renderSegments() {
  const actionsPanel = $('#player-actions'), tools = $('#segment-tools'); if (!actionsPanel || !tools || !current) return;
  const done = completed(current.id), scanning = isScanning(current.id), focused = actionsPanel.contains(document.activeElement) && document.activeElement.dataset.action;
  const chip = (action, label, name, { id = '', on = false, aria = label, expanded } = {}) => `<button class="action-chip ${on ? 'on' : ''}" ${id ? `id="${id}"` : ''} data-action="${action}" aria-label="${aria}" ${expanded === undefined ? '' : `aria-expanded="${expanded}"`}><span class="action-label" aria-hidden="true">${label}</span><span class="action-icon">${icon(name)}</span></button>`;
  actionsPanel.innerHTML = (api.remote ? chip('devices', 'Devices', 'devices') : '')
    + chip('segments', scanning ? 'Scanning for skips…' : 'Skip segments', 'segments', { id: 'segments-button', on: sidePanel === 'segments', aria: scanning ? 'Skip segment settings, scanning for skips' : 'Skip segment settings', expanded: panelRoot(sidePanel) === 'segments' })
    + chip('complete-current', markLabel(done), 'check', { on: done });
  if (focused) actionsPanel.querySelector(`[data-action="${focused}"]`)?.focus({ preventScroll: true });
  if (!$('#skip-segment')) tools.innerHTML = '<button class="pill" id="skip-segment" data-action="skip-segment" aria-keyshortcuts="Enter" hidden></button><button class="pill" id="credits-next" data-action="next" hidden>Next episode</button>';
  renderSeekMarks(); updateSkip(offset + (video?.currentTime || 0));
}
// Seek bar sections: skip ranges are drawn and labelled on the bar, chapters get a tick at each start. Hovering names the
// section under the pointer in the preview; skip ranges win over chapters where they overlap.
const sectionName = type => type[0].toUpperCase() + type.slice(1);
function sectionAt(time) {
  const marker = (library.markers?.[current?.id] || []).find(s => time >= s.start && time < s.end);
  if (marker) return sectionName(marker.type);
  const chapters = info?.chapters || [];
  return chapters.length > 1 ? [...chapters].reverse().find(c => time >= c.start)?.title || '' : '';
}
function renderSeekMarks() {
  const marks = $('#seek-marks'); if (!marks || !current) return;
  const duration = info?.duration || 0, markers = duration ? library.markers?.[current.id] || [] : [], chapters = duration && info.chapters.length > 1 ? info.chapters.filter(c => c.start > 0) : [];
  marks.innerHTML = markers.map(s => `<span class="seek-mark"><i>${esc(sectionName(s.type))}</i></span>`).join('') + chapters.map(() => '<span class="seek-chapter"></span>').join('');
  markers.forEach((s, i) => { const span = marks.children[i]; span.style.left = `${s.start / duration * 100}%`; span.style.width = `${Math.max(.4, (s.end - s.start) / duration * 100)}%`; });
  chapters.forEach((c, i) => { marks.children[markers.length + i].style.left = `${c.start / duration * 100}%`; });
}
function updateSkip(position) {
  const button = $('#skip-segment'); if (!button || !current) return;
  const marker = activeMarker(position);
  const next = $('#credits-next');
  const nextId = current.kind === 'show' && reachedOutro(position, info?.duration, library.markers?.[current.id] || []) ? adjacentEpisode(1) : null;
  next.hidden = !nextId;
  if (nextId) next.textContent = 'Next episode';
  button.hidden = !marker;
  if (marker) button.innerHTML = `Skip ${esc(marker.type)}<kbd class="key-hint" aria-hidden="true">Enter</kbd>`;
}
function activeMarker(position) {
  return (library.markers?.[current?.id] || []).find(s => position >= s.start && position < s.end);
}
function segmentsPanel() {
  const markers = library.markers?.[current.id] || [];
  const rows = markers.map((s, index) => `<div class="marker-row"><span class="marker-type">${esc(s.type)}</span><span class="mono">${fmt(s.start)} – ${fmt(s.end)}</span><span class="dim">${s.source === 'automatic' ? 'Detected' : 'Manual'}</span><button class="text-button" data-marker-seek="${index}">Jump</button><button class="text-button" data-marker-remove="${index}" aria-label="Remove ${esc(s.type)} marker">Remove</button></div>`).join('');
  return panelShell('segments', 'Skip segments', `${panelHead('Skip segments', null, 'Close skip segments')}
    <label class="panel-setting"><span>Auto-skip intros and recaps</span><input id="auto-skip" type="checkbox" ${library.preferences.autoSkip === true ? 'checked' : ''}></label>
    <p class="panel-note">A skip button appears while playback is inside one of these ranges.${current.kind === 'show' ? ' Matro compares episodes of this season to find intros, recaps and outros.' : ''}</p>
    <div class="panel-list marker-list">${rows || '<p class="panel-note">No skip ranges for this file yet.</p>'}</div>
    <div class="marker-actions">${markerDraft ? `<span>${esc(markerDraft.type)} starts at ${fmt(markerDraft.start)} — seek to its end</span><button class="pill" data-action="marker-end">Save end here</button><button class="text-button" data-action="marker-cancel">Cancel</button>` : ['intro', 'outro', 'recap'].map(type => `<button class="text-button" data-marker-start="${type}">Mark ${type} start</button>`).join('')}</div>
    ${current.kind === 'show' ? `<div class="marker-scan">${markers.some(s => s.source === 'manual') ? '<button class="text-button" data-action="markers-season">Apply manual marks to this season</button><p class="panel-note">Opening marks keep their times. Outro marks stay the same distance from each episode’s end.</p>' : ''}<button class="text-button" data-action="detect-segments" ${isScanning(current.id) ? 'disabled' : ''}>Compare season again</button><p class="panel-note" role="status">${esc(segmentStatus)}</p></div>` : ''}`, 'panel-menu wide from-top segments-panel');
}
// Player panels: one open at a time (sidePanel), anchored to the button that opened it. A panel has views ('tracks',
// 'tracks/timing', 'settings', 'settings/quality', …). Rows fill the panel's width; a check and weight mark the current choice.
const PANEL_TRIGGERS = { tracks: '#tracks-button', settings: '#settings-button', segments: '#segments-button' };
const panelRoot = name => name?.split('/')[0] || null;
const SUBTITLE_FILTER_AT = 8, SUBTITLE_GROUP_AT = 6;
const RATES = [.5, .75, 1, 1.25, 1.5, 2];
const rateText = rate => rate === 1 ? 'Normal' : `${rate}×`;
const SLEEP_CHOICES = [['off', 'Off'], ['episode', 'End of episode'], ['15', '15 minutes'], ['30', '30 minutes'], ['60', '60 minutes']];
let trackFilter = '', unfolded = new Set(), panelView = null;
const panelShell = (view, label, body, extra = '') => `<section class="tracks-panel ${extra}" data-view="${view}" aria-label="${label}">${body}</section>`;
function panelHead(title, back, closeLabel = `Close ${title.toLowerCase()}`) {
  return `<header class="panel-head">${back ? `<button class="icon-button panel-back" data-panel="${back}" aria-label="Back">${icon('back')}</button>` : ''}<h3>${esc(title)}</h3><button class="icon-button panel-close" data-action="close-panel" aria-label="${closeLabel}">${icon('close')}</button></header>`;
}
// One full-width row. `pressed` makes it a choice (check and aria-pressed); `next` opens another view of the panel.
function menuRow({ attrs = '', label, meta = '', pressed, next = false, disabled = false, cls = '', below = '' }) {
  const choice = pressed !== undefined;
  return `<button class="menu-row ${cls} ${pressed ? 'selected' : ''}" ${attrs} ${choice ? `aria-pressed="${pressed}"` : ''} ${disabled ? 'disabled' : ''}>${choice ? `<span class="row-check" aria-hidden="true">${pressed ? icon('check') : ''}</span>` : ''}<span class="row-label">${label}</span>${meta ? `<small class="row-meta">${meta}</small>` : ''}${next ? `<span class="row-next" aria-hidden="true">${icon('chevron')}</span>` : ''}${below}</button>`;
}
const signed = value => `${value > 0 ? '+' : ''}${value.toFixed(1)} s`;
function subtitleRow(group) {
  return ({ track, title, labels, usable, position, detail }) => {
    const name = group.language === 'und' ? `Track ${position}` : group.name;
    // A negative index is a file added offline, still waiting to be uploaded.
    const note = track.found ? 'Found on OpenSubtitles' : track.uploaded || track.index < 0 ? 'Uploaded' : track.sidecar ? 'File next to video' : track.bitmap ? 'Image' : usable ? '' : 'Can’t play';
    // An added file's name is what tells two of one language apart, so it gets a line of its own.
    const own = title && (track.found || track.uploaded || track.index < 0);
    return menuRow({ attrs: `data-subtitle="${track.index}" data-key="subtitle-${track.index}"`, cls: `track-option${own ? ' named' : ''}`, pressed: track.index === subtitle, disabled: !usable,
      below: own ? `<span class="track-name">${esc(title)}</span>` : '',
      label: `<span class="track-heading"><strong>${esc(name)}</strong>${title && !own ? `<span class="track-title">${esc(title)}</span>` : ''}</span>`, meta: esc([...labels, detail, note].filter(Boolean).join(' · ')) });
  };
}
// Subtitles grouped by language, the account's and the audio's languages first; repeats and unplayable tracks fold under
// "N more" per language. Off always leads. A filter narrows long lists (and searches the folded tracks too).
function subtitleList() {
  const query = trackFilter.trim();
  const groups = groupTracks(info.subtitles, { preferences: library.preferences, audioLanguage: info.audio.find(a => a.index === audio)?.language, selected: subtitle });
  const sections = info.subtitles.length > SUBTITLE_GROUP_AT && !query && groups.some(g => g.preferred);
  let html = menuRow({ attrs: 'data-subtitle="off"', cls: 'track-option row-off', pressed: subtitle === null, label: '<strong>Off</strong>' }), shown = 0, section = '';
  for (const group of groups) {
    const open = !!query || unfolded.has(group.language);
    const entries = (open ? [...group.tracks, ...group.folded] : group.tracks).filter(entry => !query || matchesTrack(group, entry, query));
    if (!entries.length && (query || !group.folded.length)) continue;
    const name = group.preferred ? 'Your languages' : 'Other languages';
    if (sections && name !== section) { html += `<h5 class="row-section">${name}</h5>`; section = name; }
    const more = group.folded.length && !query ? `<button class="menu-row row-more" data-unfold="${esc(group.language)}" aria-expanded="${open}"><span class="row-label">${open ? `Fewer ${esc(group.name)} tracks` : `${group.folded.length} more ${esc(group.name)}`}</span></button>` : '';
    html += `<div class="track-group" data-language="${esc(group.language)}" data-key="group-${esc(group.language)}">${entries.map(subtitleRow(group)).join('')}${more}</div>`;
    shown += entries.length;
  }
  if (subtitle === 'external') html += menuRow({ cls: 'track-option', pressed: true, disabled: true, label: '<strong>External file</strong>', meta: 'Loaded subtitles' });
  if (query && !shown) html += `<p class="panel-note">No subtitles match “${esc(query)}”.</p>`;
  else if (!info.subtitles.length && subtitle !== 'external') html += '<p class="panel-note">No subtitles in this file.</p>';
  return html;
}
function tracksView() {
  const audioRows = info.audio.map(a => menuRow({ attrs: `data-audio="${a.index}"`, cls: 'track-option', pressed: a.index === audio, label: trackHeading(a),
    meta: esc([channelLabel(a.channels), ...flagLabels(trackFlags(a))].filter(Boolean).join(' · ')) })).join('');
  const usable = info.subtitles.filter(s => s.text || s.bitmap).length;
  const filter = usable > SUBTITLE_FILTER_AT ? `<label class="panel-filter">${icon('search')}<input id="track-filter" type="search" placeholder="Filter ${usable} subtitles" aria-label="Filter subtitles" value="${esc(trackFilter)}" autocomplete="off" spellcheck="false"></label>` : '';
  const timing = [delay && `Subtitles ${signed(delay)}`, audioDelay && `Audio ${signed(audioDelay)}`].filter(Boolean).join(' · ');
  return panelShell('tracks', 'Audio and subtitles', `${panelHead('Audio & subtitles', null, 'Close audio and subtitles')}
    <div class="track-columns"><div class="track-column"><h4 class="panel-label">Audio</h4><div class="panel-list" role="group" aria-label="Audio">${audioRows || '<p class="panel-note">No audio tracks</p>'}${savedAudioHidden ? '<p class="panel-note">This browser plays the first saved audio track only.</p>' : ''}</div></div>
    <div class="track-column"><h4 class="panel-label">Subtitles</h4>${filter}<div class="panel-list" id="subtitle-list" role="group" aria-label="Subtitles">${subtitleList()}</div></div></div>
    <div class="panel-foot">${menuRow({ attrs: 'data-panel="tracks/timing"', label: 'Timing & style', meta: esc(timing), next: true })}${menuRow({ attrs: 'data-action="subtitle-file"', label: 'Load subtitle file…' })}${onlineSubtitles ? menuRow({ attrs: 'data-action="find-subtitles"', label: 'Find subtitles online…' }) : ''}</div>`, 'tracks-main');
}
function timingView() {
  const bitmap = !!bitmapTrack();
  const stepper = (cls, label, value, down, up, what) => `<div class="panel-setting ${cls}"><span>${label}</span><div class="stepper"><button class="icon-button" data-action="${down}" aria-label="${what} earlier by 0.1 seconds">−</button><output>${signed(value)}</output><button class="icon-button" data-action="${up}" aria-label="${what} later by 0.1 seconds">+</button></div></div>`;
  return panelShell('tracks/timing', 'Timing and style', `${panelHead('Timing & style', 'tracks', 'Close audio and subtitles')}<div class="panel-body">
    ${stepper('delay-controls', 'Subtitle delay', delay, 'delay-down', 'delay-up', 'Subtitles')}
    ${diagnostics?.mode === savedDiagnostics.mode ? '<p class="panel-note">Audio delay is not available while the saved copy plays.</p>' : `${stepper('audio-delay', 'Audio delay', audioDelay, 'audio-delay-down', 'audio-delay-up', 'Audio')}${audioDelay ? '<div class="panel-setting"><span></span><button class="text-button" data-action="audio-delay-reset">Reset</button></div>' : ''}`}
    ${subStylePanel(bitmap)}
    ${bitmap ? '<p class="panel-note">Bitmap subtitles are part of the picture. Track or delay changes briefly reload playback.</p>' : ''}</div>`, 'panel-menu wide');
}
// A saved tier this title does not list (it would not shrink the picture) plays as Original.
// The menu is built from the current choice, so a chosen tier is listed (and checked) even at or above the picture's size.
const menuQualities = () => info.qualities?.length ? titleQualities(info.video, api.quality?.()) : [];
function qualityText() {
  const chosen = api.quality?.(), now = $('#quality-badge')?.textContent || '';
  const tier = menuQualities().find(q => q.id === chosen);
  return chosen === 'auto' && now ? `Auto · ${now}` : tier?.label || now;
}
const playhead = () => pendingStream?.id === current?.id ? pendingStream.position : offset + (video?.currentTime || 0);
const chapterAt = position => [...(info.chapters || [])].reverse().find(c => position >= c.start);
// Keeps the open chapter list's check (and the settings row's chapter name) on the chapter playing now, or on a restart's target.
let shownChapter = null;
function markChapter(position) {
  const now = chapterAt(position) || null; if (now === shownChapter) return; shownChapter = now;
  if (panelView === 'settings' || panelView === 'settings/chapters') renderTracks();
}
function settingsView() {
  const sleep = SLEEP_CHOICES.find(([id]) => id === sleepMode)?.[1] || 'Off';
  const rows = [
    menuQualities().length > 1 && menuRow({ attrs: 'data-panel="settings/quality"', label: 'Quality', meta: esc(qualityText()), next: true }),
    menuRow({ attrs: 'data-panel="settings/speed"', label: 'Speed', meta: rateText(video.playbackRate), next: true }),
    menuRow({ attrs: 'data-panel="settings/sleep"', label: 'Sleep timer', meta: esc(sleep), next: true }),
    info.chapters.length > 0 && menuRow({ attrs: 'data-panel="settings/chapters"', label: 'Chapters', meta: esc(chapterAt(playhead())?.title || ''), next: true }),
    diagnostics && menuRow({ attrs: 'data-panel="settings/info"', label: 'Playback info', meta: esc(diagnostics.mode), next: true }),
  ].filter(Boolean).join('');
  return panelShell('settings', 'Playback settings', `${panelHead('Playback settings')}<div class="panel-list">${rows}</div>`, 'panel-menu');
}
const settingsChoice = (view, title, rows) => panelShell(view, title, `${panelHead(title, 'settings', 'Close playback settings')}<div class="panel-list">${rows}</div>`, 'panel-menu');
const SETTINGS_VIEWS = {
  'settings/quality': () => { const chosen = api.quality?.(); return settingsChoice('settings/quality', 'Quality', menuQualities().map(q => menuRow({ attrs: `data-quality="${q.id}"`, pressed: chosen === q.id, label: esc(q.label), meta: esc(q.id === 'auto' && chosen === 'auto' ? $('#quality-badge')?.textContent || q.detail : q.detail) })).join('')); },
  'settings/speed': () => settingsChoice('settings/speed', 'Speed', RATES.map(rate => menuRow({ attrs: `data-speed="${rate}"`, pressed: video.playbackRate === rate, label: rateText(rate) })).join('')),
  'settings/sleep': () => settingsChoice('settings/sleep', 'Sleep timer', SLEEP_CHOICES.filter(([id]) => id !== 'episode' || current.kind === 'show').map(([id, label]) => menuRow({ attrs: `data-sleep="${id}"`, pressed: sleepMode === id, label })).join('')),
  'settings/chapters': () => { const now = shownChapter = chapterAt(playhead()) || null; return settingsChoice('settings/chapters', 'Chapters', info.chapters.map((c, index) => menuRow({ attrs: `data-chapter="${index}"`, cls: 'chapter-button', pressed: c === now, label: esc(c.title), meta: `<span class="mono">${fmt(c.start)}</span>` })).join('')); },
  'settings/info': () => panelShell('settings/info', 'Playback info', `${panelHead('Playback info', 'settings', 'Close playback settings')}<div class="panel-body"><p class="panel-lead">${esc(diagnostics?.mode || '')}</p><p class="panel-note">${esc(diagnostics?.reason || '')}</p></div>`, 'panel-menu'),
};
const PANEL_VIEWS = { tracks: tracksView, 'tracks/timing': timingView, settings: settingsView, segments: segmentsPanel, ...SETTINGS_VIEWS };
// Keeps a panel beside its button: right edges line up, and it opens above the seek bar (or below the top actions).
function anchorPanel(panel) {
  const trigger = $(PANEL_TRIGGERS[panelRoot(sidePanel)]), stage = $('.stage'); if (!panel || !trigger || !stage) return;
  const s = stage.getBoundingClientRect(), t = trigger.getBoundingClientRect();
  panel.style.setProperty('--panel-right', `${Math.max(16, Math.round(s.right - t.right))}px`);
  if (panel.classList.contains('from-top')) panel.style.setProperty('--panel-top', `${Math.round(t.bottom - s.top + 10)}px`);
  else panel.style.setProperty('--panel-bottom', `${Math.round(s.bottom - ($('.timeline') || trigger).getBoundingClientRect().top + 8)}px`);
}
const FOCUS_KEYS = ['data-play', 'data-complete', 'data-audio', 'data-subtitle', 'data-quality', 'data-speed', 'data-sleep', 'data-chapter', 'data-unfold', 'data-panel', 'data-sub-style', 'data-sub-position', 'data-action', 'id'];
function focusKey(element) {
  const name = element && FOCUS_KEYS.find(key => element.hasAttribute(key));
  return name ? (name === 'id' ? `#${CSS.escape(element.id)}` : `[${name}="${CSS.escape(element.getAttribute(name))}"]`) : null;
}
function renderTracks() {
  const host = $('#tracks'); if (!host) return;
  const open = panelRoot(sidePanel);
  for (const [name, selector] of Object.entries(PANEL_TRIGGERS)) { const button = $(selector); if (button) { button.classList.toggle('active', open === name); button.setAttribute('aria-expanded', String(open === name)); } }
  if (!sidePanel) { host.innerHTML = ''; panelView = null; return; }
  $('.stage').classList.remove('idle');
  const view = PANEL_VIEWS[sidePanel] ? sidePanel : open;
  const same = view === panelView && host.firstElementChild, key = host.contains(document.activeElement) ? focusKey(document.activeElement) : null;
  // A change within a view updates its rows in place; only entering another view builds (and animates) a new panel.
  if (same) patchInner(host, PANEL_VIEWS[view]());
  else {
    host.innerHTML = PANEL_VIEWS[view]();
    if (view === 'segments') $('#auto-skip').addEventListener('change', event => { library.preferences.autoSkip = event.target.checked; void attempt(() => savePreferences({ autoSkip: library.preferences.autoSkip })); });
  }
  panelView = view;
  anchorPanel(host.firstElementChild);
  if (key && document.activeElement !== host.querySelector(key)) host.querySelector(key)?.focus({ preventScroll: true });
}
// Focus the current choice (or the first row) so arrows, Enter and Escape work straight away.
function focusPanel(from) {
  const panel = $('#tracks .tracks-panel'); if (!panel) return;
  const target = (from && panel.querySelector(`.menu-row[data-panel="${from}"]`)) || panel.querySelector('.panel-list .menu-row[aria-pressed="true"]') || panel.querySelector('.menu-row:not(:disabled)') || panel.querySelector('.panel-close');
  target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'nearest' });
}
function openPanel(name) {
  if (panelRoot(sidePanel) === name) { closePanel(); return; }
  if (name === 'tracks') { trackFilter = ''; unfolded = new Set(); }
  sidePanel = name; renderTracks(); focusPanel();
}
function showView(name) { const from = sidePanel; sidePanel = name; renderTracks(); focusPanel(from); }
function closePanel() {
  const root = panelRoot(sidePanel), inside = $('#tracks')?.contains(document.activeElement);
  sidePanel = null; renderTracks();
  if (inside) $(PANEL_TRIGGERS[root])?.focus({ preventScroll: true });
}
// Escape steps back a view and then closes, and typing on the subtitle list jumps to the filter. Arrows, Space, M and C
// stay the player's (see playerKey); rows are reached with Tab and picked with Enter.
function panelKeys(event) {
  const panel = event.currentTarget.querySelector('.tracks-panel'); if (!panel) return;
  const { key, target } = event;
  if (key === 'Escape') { event.preventDefault(); event.stopPropagation(); const back = panel.querySelector('.panel-back'); if (back) showView(back.dataset.panel); else closePanel(); return; }
  const filter = panel.querySelector('#track-filter');
  if (filter && target.closest('#subtitle-list') && key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) { event.stopPropagation(); filter.focus(); }
}
function panelInput(event) {
  if (event.target.id !== 'track-filter') return;
  trackFilter = event.target.value; patchInner($('#subtitle-list'), subtitleList());
}
let onlineSubtitles = false;
async function openTracks() {
  openPanel('tracks');
  if (sidePanel !== 'tracks') return;
  // An older server offers it only when its owner saved a key.
  const id = current.id, enabled = canFindSubtitles() || !!(api.subtitleSearchStatus && (await api.subtitleSearchStatus().catch(() => null))?.enabled);
  if (sidePanel === 'tracks' && current?.id === id && onlineSubtitles !== enabled) {
    onlineSubtitles = enabled; renderTracks();
  }
}

let afterPlayer = null;
// Finding subtitles online. A server says what it can do; desktop always can.
function canFindSubtitles() { return !!api.findSubtitles && (!api.settings || !!library.features?.includes('findSubtitles')); }
function findSubtitles(item, player = false) {
  if (!item) return;
  const { id } = item, selectedLanguage = player && info.subtitles.find(track => track.index === subtitle)?.language;
  const language = [trackDefaults(library.preferences).subtitleLanguage, selectedLanguage, navigator.language.split('-')[0]].find(code => LANGUAGES.includes(code)) || 'en';
  const settingsSection = api.settings ? 'host' : 'playback';
  const name = item.kind === 'show' ? `${displayName(item)} · ${code(item)}` : displayName(item);
  // Autoplay may move on under the dialog: everything here stays with the title it was opened for.
  const playing = () => player && current?.id === id;
  subtitleFinder.open({
    id, language, name,
    head: !api.settings || api.settings.admin,
    onFile: () => attempt(() => playing() ? actions['subtitle-file']() : titleActions.addSubtitle(id)),
    // The player is left by its own step back, and Settings opens once that has landed.
    openSettings: () => {
      if (!playing()) return openSettings(settingsSection);
      afterPlayer = () => openSettings(settingsSection);
      void backToLibrary();
    },
    onAdded: async (loaded, open) => {
      let tracks = null;
      // Not playing it: from the title page, or autoplay moved on under the dialog.
      const remembered = playing() ? null : rememberAdded(id, loaded.track);
      if (playing() && loaded.refreshTracks) tracks = (await api.inspect(id)).subtitles;
      if (!playing()) {
        const added = (player ? remembered?.replace('Added.', `Added to ${name}.`) : remembered) || 'Added.';
        if (!open) toast(added);
        return added;
      }
      if (tracks) info.subtitles = tracks;
      if (open) { await useLoadedSubtitle(loaded, 'Subtitles saved.'); return 'Added and switched on.'; }
      // Closed while it was downloading: it joins the list and nothing is switched.
      if (loaded.track && !info.subtitles.some(t => t.index === loaded.track.index)) info.subtitles.push(loaded.track);
      renderTracks(); toast('Subtitles added.');
    }
  });
}

async function useLoadedSubtitle(loaded, message) {
  const wasBitmap = !!bitmapTrack(); subtitleText = loaded.text;
  if (loaded.track) {
    if (!info.subtitles.some(t => t.index === loaded.track.index)) info.subtitles.push(loaded.track);
    subtitle = loaded.track.index; rememberAdded(current.id, loaded.track); toast(loaded.warning || message);
  } else { subtitle = 'external'; if (loaded.warning) toast(loaded.warning); }
  applySubtitle(); renderTracks(); if (wasBitmap) await restartStream();
}

// Subtitle look is one global preference: size (50–200%), font, background box, weight/slant and an edge effect.
// The caption overlay reads these CSS variables, so restyling never reloads the track.
const SUB_FONTS = [['sans', 'Sans', "Geist, 'Segoe UI', system-ui, sans-serif"], ['classic', 'Classic', 'Arial, Helvetica, sans-serif'], ['serif', 'Serif', "Georgia, 'Times New Roman', serif"], ['mono', 'Mono', "'Geist Mono', Consolas, monospace"], ['casual', 'Casual', "'Comic Sans MS', 'Segoe Print', cursive"]];
const SUB_BACKGROUNDS = [['none', 'Off', 0], ['light', 'Light', .45], ['dark', 'Dark', .75], ['solid', 'Solid', 1]];
const SUB_EDGES = [['none', 'None', 'none'], ['outline', 'Outline', '-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000, 0 0 3px #000'], ['shadow', 'Shadow', '2px 2px 4px #000, 0 0 8px #000c']];
const subStyle = () => ({ size: 1, font: 'sans', background: 'light', bold: false, italic: false, edge: 'none', ...library.preferences.subtitles });
function applySubStyle() {
  if (!video) return; const style = subStyle();
  const set = (name, value) => $('.stage').style.setProperty(name, value);
  set('--cue-scale', String(style.size)); set('--cue-font', SUB_FONTS.find(([id]) => id === style.font)?.[2] || SUB_FONTS[0][2]);
  set('--cue-bg', `rgb(0 0 0 / ${SUB_BACKGROUNDS.find(([id]) => id === style.background)?.[2] ?? .45})`);
  set('--cue-weight', style.bold ? '700' : '400'); set('--cue-style', style.italic ? 'italic' : 'normal'); set('--cue-shadow', SUB_EDGES.find(([id]) => id === style.edge)?.[2] || 'none');
}
function setSubStyle(change, render = true) { library.preferences.subtitles = { ...subStyle(), ...change }; applySubStyle(); if (render) renderTracks(); void attempt(() => savePreferences({ subtitles: change })); }
function subStylePanel(bitmap) {
  const style = subStyle(), off = bitmap ? 'disabled title="Bitmap subtitles keep their original look"' : '';
  const chips = (label, key, options) => `<div class="size-options" role="group" aria-label="${label}">${options.map(([id, name]) => `<button class="${style[key] === id ? 'selected' : ''}" data-sub-style="${key}:${id}" aria-pressed="${style[key] === id}" ${off}>${name}</button>`).join('')}</div>`;
  const row = (label, body) => `<div class="sub-style-row"><span>${label}</span>${body}</div>`;
  return `<div class="sub-style">${row('Size', `<input id="sub-size" class="volume" type="range" min=".5" max="2" step=".05" value="${style.size}" aria-label="Subtitle size" ${off}><output>${Math.round(style.size * 100)}%</output>`)}
    ${row('Font', chips('Subtitle font', 'font', SUB_FONTS))}${row('Background', chips('Subtitle background', 'background', SUB_BACKGROUNDS))}
    ${row('Style', `<div class="size-options" role="group" aria-label="Subtitle text style">${[['bold', 'Bold'], ['italic', 'Italic']].map(([key, name]) => `<button class="${style[key] ? 'selected' : ''}" data-sub-style="${key}:on" aria-pressed="${style[key]}" ${off}>${name}</button>`).join('')}</div>${chips('Subtitle edge', 'edge', SUB_EDGES)}`)}
    ${row('Position', `<div class="size-options" role="group" aria-label="Subtitle position presets">${Object.keys(SUBTITLE_PRESETS).map(name => `<button data-sub-position="${name}" aria-pressed="${atSubtitlePreset(name)}" ${off}>${name}</button>`).join('')}</div><button class="text-button" data-sub-position="Reset" ${off}>Reset position</button>`)}
    ${row('Horizontal', subtitlePositionSlider('x', 'Horizontal subtitle position', off))}
    ${row('Vertical', subtitlePositionSlider('y', 'Vertical subtitle position', off))}</div>`;
}
const SUBTITLE_PRESETS = { Bottom: { x: 50, y: 100 }, Top: { x: 50, y: 0 } };
const SUBTITLE_POSITION_KEY = 'matro.subtitlePosition';
const validSubtitleAxis = (value, fallback) => Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : fallback;
let subtitlePosition = SUBTITLE_PRESETS.Bottom;
try {
  const saved = JSON.parse(localStorage.getItem(SUBTITLE_POSITION_KEY));
  if (saved) subtitlePosition = { x: validSubtitleAxis(saved.x, 50), y: validSubtitleAxis(saved.y, 100) };
} catch {}
function atSubtitlePreset(name) {
  const preset = SUBTITLE_PRESETS[name];
  return subtitlePosition.x === preset.x && subtitlePosition.y === preset.y;
}
function subtitlePositionSlider(axis, label, disabled) {
  return `<input class="volume" type="range" min="0" max="100" value="${subtitlePosition[axis]}" style="--fill:${subtitlePosition[axis]}%" data-sub-position-axis="${axis}" aria-label="${label}" ${disabled}>`;
}
function applySubtitlePosition() {
  const overlay = $('#subtitle-overlay');
  overlay.style.setProperty('--caption-x', `${subtitlePosition.x}%`);
  overlay.style.setProperty('--caption-y', `${subtitlePosition.y}%`);
}
function setSubtitlePosition(position) {
  subtitlePosition = position;
  applySubtitlePosition();
  try { localStorage.setItem(SUBTITLE_POSITION_KEY, JSON.stringify(position)); } catch {}
  document.querySelectorAll('[data-sub-position-axis]').forEach(input => { input.value = position[input.dataset.subPositionAxis]; fillRange(input); });
  document.querySelectorAll('.size-options [data-sub-position]').forEach(button => button.setAttribute('aria-pressed', String(atSubtitlePreset(button.dataset.subPosition))));
}
function setupSubtitleOverlay(signal) {
  const stage = $('.stage'), heading = $('.player-top'), timeline = $('.timeline'), segmentTools = $('#segment-tools');
  const updateBounds = () => {
    const { top, bottom, height } = stage.getBoundingClientRect();
    const headerEnd = Math.max(...Array.from(heading.children, child => child.getBoundingClientRect().bottom));
    const segmentHeight = segmentTools.offsetHeight;
    const aboveTimeline = bottom - timeline.getBoundingClientRect().top + 8;
    const aboveSegment = segmentHeight ? parseFloat(getComputedStyle(segmentTools).bottom) + segmentHeight + 8 : 0;
    const topInset = Math.min(Math.max(12, headerEnd - top + 8), height / 2);
    stage.style.setProperty('--caption-top', `${topInset}px`);
    stage.style.setProperty('--caption-bottom', `${Math.max(12, Math.min(height - topInset, Math.max(aboveTimeline, aboveSegment)))}px`);
  };
  const observer = new ResizeObserver(updateBounds);
  for (const element of [stage, timeline, segmentTools, ...heading.children]) observer.observe(element);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  applySubtitlePosition();
  updateBounds();
}
document.addEventListener('input', event => {
  const axis = event.target.dataset.subPositionAxis;
  if (axis) { setSubtitlePosition({ ...subtitlePosition, [axis]: Number(event.target.value) }); return; }
  if (event.target.id !== 'sub-size') return;
  const size = Number(event.target.value); event.target.nextElementSibling.textContent = `${Math.round(size * 100)}%`; fillRange(event.target); setSubStyle({ size }, false);
});
function dropSubtitleTrack() {
  const old = $('#subtitle-track'), textTrack = old?.track;
  if (textTrack) { for (const cue of [...(textTrack.cues || [])]) textTrack.removeCue(cue); textTrack.mode = 'disabled'; }
  old?.remove();
  $('#subtitle-caption')?.replaceChildren();
}
function renderSubtitleCaption(track) {
  const caption = $('#subtitle-caption');
  if (!caption) return;
  caption.replaceChildren(...Array.from(track.activeCues || [], cue => {
    const line = document.createElement('div'), text = document.createElement('span');
    text.append(cue.getCueAsHTML()); line.append(text); return line;
  }));
}
function applySubtitle() {
  dropSubtitleTrack(); if (subtitleUrl) URL.revokeObjectURL(subtitleUrl); subtitleUrl = null; trackCues = []; cueTrack = null;
  if (!subtitleText || !video) return;
  subtitleUrl = URL.createObjectURL(new Blob([subtitleText], { type: 'text/vtt' }));
  const track = document.createElement('track'); track.id = 'subtitle-track'; track.kind = 'subtitles'; track.label = 'Selected subtitles'; track.src = subtitleUrl; track.default = true;
  // A track replaced by a quicker seek may still finish loading; only the current one may take over the cues.
  track.track.addEventListener('cuechange', () => { if (track.isConnected) renderSubtitleCaption(track.track); });
  track.addEventListener('load', () => {
    if (!track.isConnected) return;
    track.track.mode = 'hidden'; cueTrack = track.track;
    trackCues = [...cueTrack.cues].map(cue => ({ cue, start: cue.startTime, end: cue.endTime }));
    adjustCues(); renderSubtitleCaption(cueTrack);
  });
  video.append(track);
  track.track.mode = 'hidden';
}
// Cue times are relative to the current stream, which starts at `offset`. Every timing change (a new stream after a seek
// or skip, or a delay change) rebuilds the track's cue list: lines that ended before the stream start are left off, so
// they can't flash up on the first frame, and adding cues makes Chromium re-check what is on screen even while paused.
let cueTrack = null;
function adjustCues() {
  if (!cueTrack) return;
  for (const { cue, start, end } of trackCues) {
    if (cue.track) cueTrack.removeCue(cue);
    const from = start - offset + delay, to = end - offset + delay;
    if (to <= 0) continue;
    cue.startTime = Math.max(0, from); cue.endTime = to; cueTrack.addCue(cue);
  }
  refreshCues();
}
// Paused, Chromium only re-checks the on-screen cue when a seek happens. A same-time seek forces it, but only inside the
// seekable range: these streams report little or none, and seeking outside it would snap playback back to the stream start.
function refreshCues() {
  if (!video || !video.paused || video.readyState < 1) return;
  const time = video.currentTime;
  for (let i = 0; i < video.seekable.length; i++) if (time >= video.seekable.start(i) && time <= video.seekable.end(i)) { video.currentTime = time; return; }
}
async function pickSubtitle(value) {
  const token = ++subtitleGeneration; const id = current.id;
  const wasBitmap = !!bitmapTrack();
  // Remember what was on (a session-only external file too) so C can bring it back.
  if (subtitle !== null) { lastSubtitle = subtitle; if (subtitle === 'external') lastExternalText = subtitleText; }
  if (value === 'off') { subtitle = null; subtitleText = null; rememberTracks(['subtitle', 'off']); applySubtitle(); renderTracks(); if (wasBitmap) await restartStream(); return; }
  const selectedTrack = info.subtitles.find(track => track.index === Number(value));
  if (selectedTrack?.bitmap) { subtitle = selectedTrack.index; subtitleText = null; rememberTracks(['subtitle', 'off']); applySubtitle(); renderTracks(); await restartStream(); return; }
  if (value === 'external') { subtitle = 'external'; subtitleText = lastExternalText; applySubtitle(); renderTracks(); if (wasBitmap) await restartStream(); return; }
  // The choice shows at once and the text follows; a later pick bumps the generation, so a slow response can't undo it.
  const previous = [subtitle, subtitleText];
  subtitle = Number(value); subtitleText = null; applySubtitle(); renderTracks();
  let text;
  try { text = await api.subtitles({ id, index: Number(value) }); }
  catch (error) { if (token === subtitleGeneration && current?.id === id) { [subtitle, subtitleText] = previous; applySubtitle(); renderTracks(); } throw error; }
  if (token !== subtitleGeneration || current?.id !== id) return;
  subtitleText = text; rememberTracks(['subtitle', 'off']); applySubtitle(); renderTracks();
  if (wasBitmap) await restartStream();
}
// C turns subtitles off, or back on with the last track used, else the preferred or first usable one.
function toggleSubtitles() {
  if (!info) return;
  if (subtitle !== null) { toast('Subtitles off'); return pickSubtitle('off'); }
  const groups = groupTracks(info.subtitles, { preferences: library.preferences, audioLanguage: info.audio.find(a => a.index === audio)?.language });
  if (lastSubtitle === 'external' && lastExternalText) { toast('Subtitles on · External file'); return pickSubtitle('external'); }
  const pick = info.subtitles.some(t => t.index === lastSubtitle) ? lastSubtitle : groups.flatMap(g => g.tracks).find(e => e.usable)?.track.index;
  if (pick === undefined) { toast('This file has no subtitles.'); return; }
  const track = info.subtitles.find(t => t.index === pick);
  toast(['Subtitles on', track.language !== 'und' && languageName(track.language), track.title].filter(Boolean).join(' · '));
  return pickSubtitle(String(pick));
}
// Audio offset needs FFmpeg, so a change reloads the stream at the current position (direct play falls back to a transcode).
async function changeAudioDelay(change, reset = false) {
  const next = reset ? 0 : Math.max(-10, Math.min(10, Math.round((audioDelay + change) * 10) / 10));
  if (next === audioDelay) return;
  audioDelay = next; renderTracks(); rememberTracks(['audioDelay']); clearTimeout(audioDelayTimer);
  audioDelayTimer = setTimeout(() => void attempt(restartStream), 350);
}
async function restartStream() { const token = ++generation; await loadStream(pendingStream?.id === current.id ? pendingStream.position : offset + video.currentTime, playIntent, token); }
async function changeSubtitleDelay(change) { delay = Math.max(-60, Math.min(60, Math.round((delay + change) * 10) / 10)); adjustCues(); renderTracks(); rememberTracks(['delay']); if (bitmapTrack()) await restartStream(); }
function resetPlayer() {
  clearTimeout(audioDelayTimer);
  diagnostics = null;
  // load() resets currentTime and queues media events. Invalidate the stream
  // first so those events cannot overwrite the checkpoint we just saved.
  streamId = null; pendingStream = null; settlePending = null;
  playbackAdvanced = false; rewatchingShow = false; dismissedShow = false;
  playerEvents?.abort();
  stopMediaSession();
  if (video && inPictureInPicture(video)) void document.exitPictureInPicture().catch(() => {});
  clearTimeout(saveTimer); saveTimer = null;
  if (video) { video.pause(); releaseBuffer(video); video.removeAttribute('src'); video.load(); }
}
async function backToLibrary(fromHistory = false) {
  // Leaving is a step back in history, which comes through here again. A second press while it is under way does nothing.
  if (!fromHistory) {
    // shortcut: an address opened during playback is one entry with no state of ours on top of the player's; after two of them it takes a second press.
    if (!navHistory.backIf(s => s.player) && !navHistory.stateMatches(() => true)) history.go(-2);
    return;
  }
  setSleepTimer('off');
  const token = ++generation; ++subtitleGeneration;
  // A failure on the way out is shown, never a reason to stay; unsaved progress stays queued.
  hidePreview(); discardPrepared(); if (fullscreenActive) await attempt(() => api.window('fullscreen'));
  if (token !== generation) return;
  // Playing on while the save is under way would remember a later position that nothing sends any more.
  video?.pause(); remember(true); await attempt(save); if (token !== generation) return;
  resetPlayer(); await attempt(() => stopPlayback(token)); if (token !== generation) return;
  if (subtitleUrl) URL.revokeObjectURL(subtitleUrl); current = null; video = null; renderLibrary();
  leftPlayerAt = performance.now();
}
// The title page's Back appears where the player's was, so a double click or a second Escape must not carry on past it.
let leftPlayerAt = -Infinity;
const justLeftPlayer = () => performance.now() - leftPlayerAt < 400;
// Page transitions run through the View Transitions API and are skipped when motion is reduced.
const canAnimate = () => !!document.startViewTransition && !motionReduced();
function pageTransition(x, y, update) {
  if (!canAnimate()) return update();
  document.documentElement.style.setProperty('--vt-x', x); document.documentElement.style.setProperty('--vt-y', y);
  document.startViewTransition(update);
}
// Title pages open as a reveal: the backdrop stays put and is uncovered outward from the clicked poster's rectangle,
// clipped to its own frame, while the page fades in over the library. Closing runs it in reverse toward the card.
const EASE = 'cubic-bezier(.2,.75,.15,1)';
function insetFrom(rect, frame) {
  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const top = clamp(rect.top - frame.top, frame.height - 2), left = clamp(rect.left - frame.left, frame.width - 2);
  const bottom = clamp(frame.bottom - rect.bottom, frame.height - top - 2), right = clamp(frame.right - rect.right, frame.width - left - 2);
  return `inset(${top}px ${right}px ${bottom}px ${left}px round 6px)`;
}
const artFrom = source => source?.matches?.('.reel-poster') ? source : source?.querySelector?.('.cover') || (source?.closest?.('#show-meta') ? document.querySelector(`.reel-poster[data-slot="${centreSlot()}"]`) : null);
function openDetail(id, source) {
  const from = artFrom(source)?.getBoundingClientRect();
  detail(id);
  if (selected) navHistory.push();
  const overlay = $('#detail-overlay'); if (!overlay || !canAnimate()) return;
  const hero = overlay.querySelector('.detail-hero');
  overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: 'ease-out' });
  if (from) hero.animate([{ clipPath: insetFrom(from, hero.getBoundingClientRect()) }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: 700, easing: EASE });
  overlay.querySelector('.detail-body').animate([{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], { duration: 520, delay: 140, easing: EASE, fill: 'backwards' });
}
// Unstack or fold a collection in place; one is open at a time. Unstacking: the films grow out of the stack's slot. Folding: they shrink back into it and its edges re-form.
function setCollection(id, keyboard) {
  if (id === openCollection) return;
  const shell = $('.shell'), was = openCollection, prevScroll = shell?.scrollTop || 0, ease = 'cubic-bezier(.2,.75,.15,1)';
  const key = el => el.dataset.detail || el.dataset.collection || `fold:${el.dataset.fold}`, hook = (name, value) => `[data-${name}="${CSS.escape(value)}"]`;
  const grids = [...root.querySelectorAll('.grid')], oldGrid = root.querySelector(was ? hook('fold', was) : hook('collection', id))?.closest('.grid'), at = grids.indexOf(oldGrid);
  const animate = !motionReduced() && oldGrid;
  // Reads first: where every card of this grid stands now, and a clone of each one that is about to go.
  const before = new Map(), ghosts = [];
  if (animate) for (const el of oldGrid.querySelectorAll('.card')) {
    const rect = el.getBoundingClientRect(); before.set(key(el), rect);
    if (el.dataset.pack === was || el.dataset.fold === was || el.dataset.collection === id) ghosts.push({ el: el.cloneNode(true), rect, member: el.dataset.pack === was });
  }
  openCollection = id; renderLibrary(); if (shell) $('.shell').scrollTop = prevScroll;
  const grid = root.querySelectorAll('.grid')[at];
  if (animate && grid) {
    const cards = [...grid.querySelectorAll('.card')].map(el => [el, key(el), el.getBoundingClientRect()]), slot = before.get(id), stack = was && cards.find(([, k]) => k === was)?.[2];
    const moves = [], visible = rect => rect.bottom > 0 && rect.top < innerHeight;
    for (const [el, k, to] of cards) {
      const from = before.get(k);
      if (from) { if ((Math.abs(from.left - to.left) > 1 || Math.abs(from.top - to.top) > 1) && (visible(from) || visible(to))) moves.push([el, [{ transform: `translate(${from.left - to.left}px,${from.top - to.top}px)` }, { transform: 'none' }]]); }
      else if (slot && visible(to)) moves.push([el, [{ transform: `translate(${slot.left - to.left}px,${slot.top - to.top}px) scale(.9)`, opacity: 0 }, { transform: 'none', opacity: 1 }]]);
      else if (k === was) for (const edge of el.querySelectorAll('.stack-edge')) moves.push([edge, [{ transform: 'translate(0,0) scale(1)', opacity: 0 }, { opacity: 1 }]]);
    }
    for (const [el, frames] of moves) el.animate(frames, { duration: 400, easing: ease });
    for (const { el, rect, member } of ghosts) {
      Object.assign(el.style, { position: 'fixed', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', margin: '0', zIndex: '90', pointerEvents: 'none' });
      el.removeAttribute('data-detail'); el.removeAttribute('data-collection'); el.removeAttribute('data-fold'); el.removeAttribute('data-pack'); el.tabIndex = -1; el.setAttribute('aria-hidden', 'true'); document.body.append(el);
      const into = member && stack ? `translate(${stack.left - rect.left}px,${stack.top - rect.top}px) scale(.9)` : 'none';
      el.animate([{ transform: 'none', opacity: 1 }, { transform: into, opacity: 0 }], { duration: 400, easing: ease, fill: 'forwards' }).finished.then(() => el.remove(), () => el.remove());
    }
  }
  const target = id ? root.querySelector(`[data-pack="${CSS.escape(id)}"]`) : root.querySelector(hook('collection', was));
  target?.focus({ preventScroll: true, focusVisible: keyboard });
  navHistory.push(prevScroll);
}
const TAB_ORDER = ['home', 'movie', 'show', 'audio', 'search', 'folders', 'downloads', 'movie-requests'];
function goTab(next) {
  const visible = !!document.activeElement?.matches?.(':focus-visible');
  if (next === 'movie-requests' && api.openMovieRequests) { if (closeSettingsQuietly()) navHistory.replace(); return api.openMovieRequests(); }
  if (api.hiddenTabs?.includes(next)) return;
  // The dock stays reachable over a settings or history page: picking a tab leaves the page first, and is then not a second click on the tab beneath it.
  const left = closeSettingsQuietly() && { visible };
  // Clicking the selected dock item again deselects it, which is the landing page.
  if (next === tab && next !== 'home' && !folderFilter && !selected && !left) next = 'home';
  // Back to the landing page slides vertically; moving between tabs slides in the dock's direction.
  const from = TAB_ORDER.indexOf(folderFilter ? 'home' : tab), to = TAB_ORDER.indexOf(next);
  if (from === to && !selected) return goTabNow(next, left);
  // Home rises from the bottom; leaving home slides the landing page down out of view; tabs swipe sideways.
  const [x, y] = next === 'home' ? ['0px', '100vh'] : from === 0 ? ['0px', '-100vh'] : [to >= from ? '100vw' : '-100vw', '0px'];
  pageTransition(x, y, () => goTabNow(next, left));
}
function goTabNow(next, left) {
  if (api.hiddenTabs?.includes(next)) return;
  const prevTab = tab, prevScroll = $('.shell')?.scrollTop || 0;
  if (selected) { $('#detail-overlay')?.remove(); selected = null; } tab = next; folderFilter = null; openCollection = null; renderLibrary(); $('.shell')?.scrollTo(0, 0); if (tab === 'search' && prevTab !== 'search') focusSearch(focusWanted); focusWanted = false; if (left) landFocus(left.visible); navHistory.push(prevScroll); }
// Entering Search puts the caret in its field, from the tab, Ctrl/Cmd+K or a history step.
// Touch screens would pop the keyboard, so only the explicit Ctrl/Cmd+K focuses there.
const coarse = matchMedia('(pointer:coarse)');
let focusWanted = false;
// A page change that closed a layer lands focus on the destination: the search field on Search, else the selected dock item. Nothing to do while a layer, dialog or title is on top.
function landFocus(visible) {
  if (document.querySelector('.web-layer, dialog[open], #detail-overlay')) return;
  if (tab === 'search' && !coarse.matches) return focusSearch();
  ($('.dock-item[aria-current="page"]') || $('.dock-item'))?.focus({ preventScroll: true, focusVisible: visible });
}
const focusSearch = explicit => { if (explicit || !coarse.matches) $('#search')?.focus({ preventScroll: true }); };
// Desktop rescans its folders; a server keeps its own library, so a client only has to read it again.
async function refreshLibrary() {
  if (api.isOffline) return location.reload();
  if (refreshing) return;
  refreshing = true; toast('Refreshing your library…');
  try {
    if (api.savePreferences) {
      await save();
      const next = await api.load({ strict: true });
      library = { ...next, progress: { ...normalizeProgress(next.progress), ...Object.fromEntries(pendingProgress) }, markers: next.markers || {} };
      metadata = library.metadata || {}; metadataEnabled = !!library.metadataEnabled;
    } else library = await api.rescan();
    if (view === 'library') rerender();
    toast(library.warnings?.join('\n') || 'Library is up to date.');
  } catch (error) {
    // The catalog on screen stays; the toast offers the retry in place.
    toast(error.message || 'Couldn’t refresh your library.'); $('#toast').insertAdjacentHTML('beforeend', ' <button class="text-button" data-action="refresh">Try again</button>');
  } finally { refreshing = false; }
}
const actions = {
  ssh: openSSH,
  'close-ssh': () => $('#ssh-dialog').close(),
  folder: async () => { toast('Choose a folder. Large collections may take a moment to scan.'); library = await api.addFolder(); renderLibrary(); },
  files: async () => { const before = new Set(library.items.map(i => i.id)); library = await api.openFiles(); const added = library.items.find(i => !before.has(i.id)); if (added) await play(added.id); else if (view === 'library') renderLibrary(); },
  rescan: async () => { toast('Refreshing your folders…'); library = await api.rescan(); renderLibrary(); toast(library.warnings?.join('\n') || 'Library is up to date.'); },
  refresh: refreshLibrary,
  'all-folders': () => { if (folderFilter && navHistory.backIf(s => s.folder === folderFilter)) return; const prevScroll = $('.shell')?.scrollTop || 0; folderFilter = null; openCollection = null; renderLibrary(); navHistory.push(prevScroll); }, 'close-detail': () => { if (!justLeftPlayer()) closeDetail(); },
  settings: () => { if (settingsPage?.layer.isConnected) settingsPage.close(); else openSettings(); },
  'fix-match': () => openMatch(selected), 'open-tmdb': () => openTitlePage('tmdb'), 'open-imdb': () => openTitlePage('imdb'), 'open-mnemo': () => mnemoUi.open(selected && meta(selected), selected?.kind), 'what-to-watch': () => watchPage.open(), 'pick-prelude': () => setPrelude(false), 'clear-prelude': () => setPrelude(true), 'close-match': () => { $('#match-dialog')?.close(); matchItem = null; },
  'spoiler-safe': async () => {
    library.preferences.spoilerSafe = library.preferences.spoilerSafe !== true;
    rerender();
    await savePreferences({ spoilerSafe: library.preferences.spoilerSafe });
    const control = document.querySelector('[data-action=spoiler-safe]');
    control?.classList.toggle('on', library.preferences.spoilerSafe); control?.setAttribute('aria-checked', String(library.preferences.spoilerSafe)); control?.focus();
  },
  history: historyView.open,
  shortcuts: () => $('#shortcuts').showModal(), library: () => backToLibrary(),
  devices: () => openDevices(),
  toggle, backward: () => seek(offset + video.currentTime - SKIP), forward: () => seek(offset + video.currentTime + SKIP),
  previous: () => step(-1), next: () => step(1), fullscreen: () => api.window('fullscreen'),
  'picture-in-picture': togglePictureInPicture,
  queue: () => { if (current?.kind !== 'show') return; if (fullscreenActive) fullscreenQueueOpen = !fullscreenQueueOpen; else queueOpen = !queueOpen; renderQueue(); },
  tracks: openTracks, segments: () => openPanel('segments'), 'player-settings': () => openPanel('settings'), 'close-panel': closePanel, mute: () => { video.muted = !video.muted; const btn = document.querySelector('[data-action="mute"]'); btn.innerHTML = icon(video.muted ? 'mute' : 'volume'); btn.setAttribute('aria-label', video.muted ? 'Unmute (M)' : 'Mute (M)'); updateVolume(); },
  autoplay: async () => { library.preferences.autoplay = !library.preferences.autoplay; await savePreferences({ autoplay: library.preferences.autoplay }); refreshQueue(); },
  'audio-delay-down': () => changeAudioDelay(-.1),
  'audio-delay-up': () => changeAudioDelay(.1),
  'audio-delay-reset': () => changeAudioDelay(0, true),
  'delay-down': () => changeSubtitleDelay(-.1),
  'delay-up': () => changeSubtitleDelay(.1),
  'find-subtitles': () => findSubtitles(current, true),
  'subtitle-file': async () => {
    const id = current.id, token = ++subtitleGeneration; const loaded = await api.loadSubtitle(id);
    if (!loaded || current?.id !== id || token !== subtitleGeneration) return;
    await useLoadedSubtitle(loaded, 'Subtitles saved next to the video.');
  },
  'marker-end': async () => {
    const end = offset + video.currentTime;
    if (!markerDraft || end <= markerDraft.start) { toast('End must come after start.'); return; }
    const draft = markerDraft;
    await saveManualMarkers([{ id: current.id, markers: [{ ...draft, end, source: 'manual' }] }]);
    if (markerDraft === draft) markerDraft = null;
    renderSegments(); renderTracks();
  },
  'markers-season': async () => {
    const item = current, duration = info.duration, manual = (library.markers[item.id] || []).filter(s => s.source === 'manual');
    const episodes = orderedEpisodes(item).filter(i => i.id !== item.id && seasonKey(i) === seasonKey(item));
    const copies = [];
    for (const episode of episodes) {
      const details = await api.prepare(episode.id);
      const marks = manual.map(s => {
        const shift = s.type === 'outro' ? details.duration - duration : 0;
        return { ...s, start: Math.max(0, s.start + shift), end: Math.min(details.duration, s.end + shift) };
      }).filter(s => s.end > s.start && s.start < details.duration);
      copies.push({ id: episode.id, markers: marks });
    }
    await saveManualMarkers(copies, true); toast(`Manual marks saved for ${copies.length + 1} episodes in this season.`);
  },
  'marker-cancel': () => { markerDraft = null; renderTracks(); },
  'skip-segment': () => { const marker = activeMarker(offset + video.currentTime); if (marker) return seek(marker.end); },
  'complete-current': () => markComplete(current.id),
  'detect-segments': () => detectMarkers(current.id, true),
  retry: retryPlayback
};
// Mnemo's "Watch in Matro" link: #/title/movie/603 (or tv/1399, tv/1399/s1). The address is consumed so a reload does not reopen it.
// The same grammar as the server's title keys (no leading zeros, a season only on a show, 0-999), so a link the server would reject is ignored here.
const DEEP_LINK = /^#\/title\/(movie|tv)\/([1-9]\d{0,8})(?:\/s(0|[1-9]\d{0,2}))?$/;
let deepRun = 0;
async function openDeepLink() {
  const match = DEEP_LINK.exec(location.hash); if (!match || !api.mnemo || view !== 'library') return;
  const [, type, id, season] = match;
  if (season !== undefined && type !== 'tv') return;
  const key = `${type}:${id}${season === undefined ? '' : `:s${season}`}`, hash = location.hash, mine = ++deepRun;
  const { itemIds } = await api.mnemo.resolve(key);
  // A newer link, or another page, took over while Mnemo's answer was on its way. A failed lookup leaves the address for a reload.
  if (mine !== deepRun || location.hash !== hash || view !== 'library') return;
  history.replaceState(history.state, '', location.pathname + location.search);
  const items = itemIds.map(itemId => library.items.find(item => item.id === itemId)).filter(Boolean);
  if (!items.length) return toast('That title is not in this library.');
  const groups = new Map(items.map(item => [metaKey(item), item]));
  const open = item => { if (season !== undefined) detailSeason = { key: titleKey(item), season }; openDetail(item.id); };
  if (groups.size === 1) return open(items[0]);
  // Different titles share the TMDB id (two folders, say): ask which one. Editions and episodes of one title open together.
  let box = $('#choose-dialog');
  if (!box) { box = document.createElement('dialog'); box.id = 'choose-dialog'; box.className = 'match-dialog'; box.setAttribute('aria-labelledby', 'choose-title'); document.body.append(box); }
  box.innerHTML = `<div class="section-heading"><h2 id="choose-title">Which one?</h2><button class="icon-button" data-action="close-choose" aria-label="Close">×</button></div><div class="match-results"><p class="match-note">Matro has more than one match for this title.</p>${[...groups.values()].map((item, index) => `<button class="match-row" data-choose="${index}"><span class="min"><strong>${esc(displayName(item))}</strong><small>${esc(groupMeta(groupTitles(library.items).find(group => group.some(other => other.id === item.id)) || [item]))}</small></span></button>`).join('')}</div>`;
  box.onclick = event => { const pick = event.target.closest('[data-choose]'); if (!pick) { if (event.target.closest('[data-action=close-choose]')) box.close(); return; } box.close(); open([...groups.values()][Number(pick.dataset.choose)]); };
  box.showModal();
}
addEventListener('hashchange', () => void attempt(openDeepLink));
document.addEventListener('matro:saved-title', event => {
  if (!library.items.some(item => item.id === event.detail)) { toast('That title is no longer in this library.'); return; }
  void attempt(async () => { if (view === 'player') await backToLibrary(true); openDetail(event.detail); });
});
// The whole show for the Save offline picker, with the episodes already on this device marked. Null for a film.
async function saveEpisodes(ids) {
  const shows = (detailContext?.items || []).filter(item => item.kind === 'show');
  if (shows.length < 2 || !ids.every(id => shows.some(item => item.id === id))) return null;
  const unsaved = new Set(await api.offlineUnsaved(shows.map(item => item.id)));
  return [...shows].sort(compareEpisodes).map(item => ({ id: item.id, season: seasonKey(item), seasonName: seasonLabel(seasonKey(item)), code: code(item), name: episodeName(item), saved: !unsaved.has(item.id), saving: unsaved.has(item.id) && api.offlineState?.(item.id) === 'saving' }));
}
document.addEventListener('click', event => {
  const btn = event.target.closest('button'); if (!btn || btn.disabled) return;
  if (btn.dataset.markSeason || btn.dataset.markShow !== undefined) {
    const targets = markTargets(btn), watched = episodeWatcher(library.items, library.progress);
    return void attempt(() => markMany(targets, !targets.every(watched)));
  }
  void attempt(async () => {
    if (btn.dataset.offlineRemove) return titleActions.remove(btn.dataset.offlineRemove, displayName(selected));
    if (btn.dataset.findSubtitles) return findSubtitles(library.items.find(item => item.id === btn.dataset.findSubtitles));
    if (btn.dataset.titleSubtitle) return titleActions.addSubtitle(btn.dataset.titleSubtitle);
    if (btn.dataset.offlineSmart && api.offlineSmartOptions) {
      try { await api.offlineSmartOptions(btn.dataset.offlineSmart); }
      finally { restoreFocus(btn.getClientRects().length ? btn : btn.closest('.menu')?.querySelector('[data-menu]')); }
      return;
    }
    if (btn.dataset.offlineMany && api.offlineSaveMany) {
      const ids = await api.offlineUnsaved(btn.dataset.offlineMany.split(','));
      if (!ids.length) return toast('These episodes are already saved on this device.');
      const choices = await api.offlineSaveOptions(ids, await saveEpisodes(ids));
      if (!choices) return;
      toast(savingMany(choices.ids.length));
      try { await api.offlineSaveMany(choices.ids, choices); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
      return;
    }
    if (btn.dataset.offlineSave && api.offlineSave) {
      const id = btn.dataset.offlineSave;
      if (!(await api.offlineUnsaved([id])).length) return toast('This title is already saved on this device.');
      const choices = await api.offlineSaveOptions([id], await saveEpisodes([id]));
      if (!choices) return;
      const saving = library.items.find(item => item.id === id);
      const name = saving.kind === 'show' ? saving.title : meta(saving)?.title || saving.title;
      if (choices.ids.length !== 1 || choices.ids[0] !== id) {
        toast(savingMany(choices.ids.length));
        try { await api.offlineSaveMany(choices.ids, choices); } catch (error) { if (error.name !== 'AbortError') throw error; }
        return;
      }
      toast(savingOne(name));
      try { await api.offlineSave(id, choices); toast(readyTitle(name)); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
      return;
    }
    if (btn.dataset.complete) return markComplete(btn.dataset.complete);
    if (btn.dataset.removeContinue) return removeContinue(btn.dataset.removeContinue);
    if (btn.dataset.markerStart) { markerDraft = { type: btn.dataset.markerStart, start: offset + video.currentTime }; renderTracks(); return; }
    if (btn.dataset.markerSeek !== undefined) { const marker = library.markers?.[current.id]?.[Number(btn.dataset.markerSeek)]; if (marker) return seek(marker.start); return; }
    if (btn.dataset.markerRemove !== undefined) { const id = current.id, marker = library.markers[id][Number(btn.dataset.markerRemove)]; library.markers[id] = await api.removeMarker({ id, marker }); renderSegments(); renderTracks(); return; }
    if (btn.dataset.window) { btn.blur(); return api.window(btn.dataset.window); }
    if (btn.dataset.slot !== undefined) return reelPick(Number(btn.dataset.slot));
    if (btn.dataset.seasonTab) return showSeason(btn.dataset.seasonTab);
    if (btn.dataset.attachSeason) return attachSeasonEditions(btn.dataset.attachSeason);
    if (btn.dataset.moreToggle !== undefined) return toggleOverview(btn);
    if (btn.dataset.matchPick) return assignMatch(Number(btn.dataset.matchPick));
    if (btn.dataset.matchNone !== undefined) return assignMatch(null);
    if (btn.dataset.restart) { const id = btn.dataset.restart, old = library.progress[id]; if (old) applyProgress({ [id]: { ...old, position: 0, updated: Date.now() } }, true); return play(id, true); }
    if (btn.dataset.upgrade && api.canCompareEditions !== false) { await downloads.openUpgrade(btn.dataset.upgrade); goTab('downloads'); return; }
    // A file result plays that exact file and leaves the remembered edition alone.
    if (btn.dataset.playFile) return play(btn.dataset.playFile, true);
    if (btn.dataset.playEdition) return pickEdition(btn.dataset.playEdition);
    // Continue watching names the file to resume; only a fresh title goes through the edition choice.
    if (btn.dataset.play && btn.dataset.exact !== undefined) return play(btn.dataset.play, true);
    if (btn.dataset.play) return playOrAsk(btn.dataset.play);
    if (btn.dataset.detail) return openDetail(btn.dataset.detail, btn);
    if (btn.dataset.tab) return goTab(btn.dataset.tab);
    if (btn.dataset.themeMode) { window.matroTheme.set(btn.dataset.themeMode); return; }
    if (btn.hasAttribute('data-update-checks') && api.setUpdateChecks) {
      if (savingUpdateChecks) return;
      savingUpdateChecks = true;
      try {
        const enabled = await api.setUpdateChecks(library.checkForUpdates !== true);
        library.checkForUpdates = enabled;
        const control = $('[data-update-checks]');
        control?.classList.toggle('on', enabled);
        control?.setAttribute('aria-checked', String(enabled));
      } finally {
        savingUpdateChecks = false;
      }
      return;
    }
    if (btn.dataset.subtitleMode) {
      setTrackDefaults({ subtitles: btn.dataset.subtitleMode });
      document.querySelectorAll('[data-subtitle-mode]').forEach(chip => chip.setAttribute('aria-pressed', String(chip === btn)));
      $('#subtitle-language').hidden = btn.dataset.subtitleMode !== 'always'; return;
    }
    if (btn.dataset.motion) {
      library.preferences.motion = btn.dataset.motion; applyMotion(); await savePreferences({ motion: library.preferences.motion });
      document.querySelectorAll('[data-motion]').forEach(chip => chip.setAttribute('aria-pressed', String(chip.dataset.motion === btn.dataset.motion)));
      reel.hover = null; updateReel(); return;
    }
    if (btn.dataset.nearEnd !== undefined) {
      const previous = library.preferences.nearEndMinutes;
      const value = nearEndMinutes({ nearEndMinutes: Number(btn.dataset.nearEnd) });
      library.preferences.nearEndMinutes = value;
      try { await savePreferences({ nearEndMinutes: value }); }
      catch (error) {
        if (library.preferences.nearEndMinutes === value) library.preferences.nearEndMinutes = previous;
        throw error;
      }
      if (library.preferences.nearEndMinutes === value) {
        document.querySelectorAll('[data-near-end]').forEach(chip => chip.setAttribute('aria-pressed', String(Number(chip.dataset.nearEnd) === value)));
      }
      return;
    }
    if (btn.dataset.statusFilter) {
      browseOptions.set(tab, { ...browseOptions.get(tab), status: btn.dataset.statusFilter }); renderLibrary(); navHistory.replace();
      root.querySelector('[data-status-filter="' + btn.dataset.statusFilter + '"]')?.focus({ preventScroll: true, focusVisible: event.detail === 0 });
      return;
    }
    if (btn.dataset.collection || btn.dataset.fold) return setCollection(btn.dataset.collection || null, event.detail === 0);
    if (btn.dataset.folder !== undefined) { closeSettingsQuietly(); const prevScroll = $('.shell')?.scrollTop || 0; folderFilter = library.folders[Number(btn.dataset.folder)]; openCollection = null; tab = 'home'; renderLibrary(); $('.shell')?.scrollTo(0, 0); navHistory.push(prevScroll); return; }
    if (btn.dataset.removeFolder !== undefined) {
      const folder = library.folders[Number(btn.dataset.removeFolder)];
      if (!await confirmDialog({ title: 'Remove folder from the library?', body: 'Files on disk will be kept.', action: 'Remove' })) return;
      library = await api.removeFolder(folder); renderLibrary(); return;
    }
    if (btn.dataset.audio && savedAsset && canSwitchSavedAudio()) { audio = Number(btn.dataset.audio); rememberTracks(['audio']); updateMetadata(); renderTracks(); applySavedAudio(); return; }
    if (btn.dataset.audio) { const position = offset + video.currentTime, playing = playIntent; audio = Number(btn.dataset.audio); rememberTracks(['audio']); updateMetadata(); renderTracks(); const token = ++generation; await loadStream(position, playing, token); return; }
    if (btn.dataset.quality) { if (btn.dataset.quality === api.quality()) return; api.setQuality(btn.dataset.quality); discardPrepared(); renderTracks(); await restartStream(); return; }
    if (btn.dataset.panel) { showView(btn.dataset.panel); return; }
    // defaultPlaybackRate is what load() restores after a seek or track change.
    if (btn.dataset.speed) { video.defaultPlaybackRate = video.playbackRate = Number(btn.dataset.speed); renderTracks(); return; }
    if (btn.dataset.sleep) { setSleepTimer(btn.dataset.sleep); return; }
    if (btn.dataset.unfold) { const language = btn.dataset.unfold; if (!unfolded.delete(language)) unfolded.add(language); $('#subtitle-list').innerHTML = subtitleList(); $(`#subtitle-list [data-unfold="${CSS.escape(language)}"]`)?.focus({ preventScroll: true }); return; }
    if (btn.dataset.subtitle) return pickSubtitle(btn.dataset.subtitle);
    if (btn.dataset.subPosition) { setSubtitlePosition(SUBTITLE_PRESETS[btn.dataset.subPosition] || SUBTITLE_PRESETS.Bottom); return; }
    if (btn.dataset.subStyle) { const [key, value] = btn.dataset.subStyle.split(':'); const style = subStyle(); setSubStyle({ [key]: ['bold', 'italic'].includes(key) ? !style[key] : value }); return; }
    if (btn.dataset.chapter !== undefined) { await seek(info.chapters[Number(btn.dataset.chapter)].start); renderTracks(); return; }
    const action = actions[btn.dataset.action]; if (action) { btn.classList.add('busy'); try { await action(); } finally { btn.classList.remove('busy'); } }
  });
});
document.addEventListener('matro:refresh', () => void attempt(refreshLibrary));
document.addEventListener('matro:devices', () => { openDevices(); });
// Menus (the Save split pill): a tap on the toggle opens or closes it; a tap anywhere else, choosing an item or Escape closes it.
const closeMenus = keep => document.querySelectorAll('.menu.open').forEach(open => { if (open !== keep) { open.classList.remove('open'); open.querySelector('[data-menu]').setAttribute('aria-expanded', 'false'); } });
const setMenu = (owner, open) => { closeMenus(open ? owner : null); owner.querySelector('[data-menu]').setAttribute('aria-expanded', String(open)); owner.classList.toggle('open', open); };
document.addEventListener('click', event => {
  const toggle = event.target.closest('[data-menu]'), owner = toggle?.closest('.menu');
  if (owner) setMenu(owner, !owner.classList.contains('open')); else closeMenus();
});
// A split pill's menu: ArrowDown on its toggle opens it on the first item; arrows, Home and End move between items.
document.addEventListener('keydown', event => {
  const owner = event.target.closest?.('.split'), items = owner ? [...owner.querySelectorAll('[role=menuitem]:not(:disabled):not([hidden])')] : [], at = items.indexOf(event.target);
  if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || (at < 0 && !(event.target.matches('[data-menu]') && event.key === 'ArrowDown'))) return;
  event.preventDefault(); setMenu(owner, true);
  items[event.key === 'Home' || at < 0 ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
});
document.addEventListener('change', event => {
  const pick = event.target.closest?.('[data-edition-pick]'); if (!pick?.value) return;
  const item = library.items.find(i => i.id === pick.value); if (!item) return;
  setEdition(item);
  if (detailId && $('#detail-overlay')) { detail(detailId, false); $(`#detail-overlay [data-edition-pick="${CSS.escape(pick.dataset.editionPick)}"]`)?.focus(); }
});
document.addEventListener('change', event => { const select = event.target.closest?.('[data-track-default]'); if (select) setTrackDefaults({ [select.dataset.trackDefault]: select.value }); });
document.addEventListener('keydown', event => {
  const open = document.querySelector('.menu.open'); if (event.key !== 'Escape' || !open) return;
  event.stopPropagation(); closeMenus(); open.querySelector('[data-menu]').focus();
}, true);
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open] .remote-device')) return;
  // A dropdown trigger or its list takes the arrow keys and typed letters itself.
  const typing = event.target.closest?.('.dd-trigger, .dd-list') || /INPUT|TEXTAREA|SELECT/.test(event.target.tagName) && (event.target.type !== 'range' || event.target.dataset.subPositionAxis);
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); void attempt(actions.files); return; }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && view === 'library' && stateLoaded) {
    if ($('dialog[open]')) return;
    event.preventDefault(); const closed = closeSettingsQuietly();
    // Closing a layer records no step of its own: when Search is already showing, the entry that still says "settings" is brought up to date.
    if (tab !== 'search') { focusWanted = true; goTab('search'); } else { if (selected) closeDetail(); focusSearch(true); if (closed) navHistory.replace(); }
    return;
  }
  if (event.key === 'Escape') { if ($('dialog[open]')) return; if (view === 'player' && sidePanel) { const back = $('#tracks .panel-back'); if (back) showView(back.dataset.panel); else closePanel(); return; } if (fullscreenActive) { void api.window('fullscreen'); return; } if (selected) { if (justLeftPlayer() || !document.querySelector('.web-layer') && mnemoUi.fold()) return; closeDetail(); } else if (openCollection && view === 'library') setCollection(null, true); else if (view === 'player') void attempt(backToLibrary); return; }
  if (typing || $('dialog[open]') || view !== 'player') return;
  // A panel's buttons and steppers keep their keys: no seeking, volume, fullscreen or mute from inside one.
  if (event.target.closest?.('#tracks')) return;
  // Enter takes a visible skip (intro, recap, outro) unless a control has focus and Enter belongs to it.
  if (event.key === 'Enter' && !$('#skip-segment')?.hidden && !event.target.closest('button, a, input, select, textarea')) { event.preventDefault(); void attempt(actions['skip-segment']); return; }
  if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); void attempt(actions.fullscreen); $('.stage')?.classList.remove('idle'); scheduleIdle(); }
});
// On the player these keys always drive playback, whatever has focus: a focused button, menu row or slider never takes
// them, so Space can't press the last clicked control again and arrows don't walk between controls. Text fields keep typing.
const PLAYER_KEYS = { ' ': () => toggle(), arrowleft: () => actions.backward(), arrowright: () => actions.forward(), arrowup: () => setVolume(currentVolume() + .05), arrowdown: () => setVolume(currentVolume() - .05), m: () => actions.mute(), c: () => toggleSubtitles() };
const typingIn = target => !!target?.closest?.('textarea, select, [contenteditable]:not([contenteditable=false])') || !!target?.matches?.('input') && !/^(range|checkbox|radio|button|submit)$/.test(target.type);
function playerKey(event) {
  const run = PLAYER_KEYS[event.key.toLowerCase()];
  if (!run || view !== 'player' || $('dialog[open]') || typingIn(event.target)) return null;
  // Modified keys stay the browser's and the OS's, except that a focused slider never moves on its own.
  if (event.ctrlKey || event.metaKey || event.altKey) { if (event.key.startsWith('Arrow') && event.target.matches?.('input[type=range]')) event.preventDefault(); return null; }
  event.preventDefault(); event.stopImmediatePropagation();
  return event.repeat && !event.key.startsWith('Arrow') ? null : run;
}
document.addEventListener('keydown', event => {
  // Space is the player's, so Enter flips a focused checkbox (Auto-skip) instead.
  if (event.key === 'Enter' && view === 'player' && event.target.matches?.('input[type=checkbox]')) { event.preventDefault(); event.target.click(); return; }
  const run = playerKey(event); if (!run) return; void attempt(run); $('.stage')?.classList.remove('idle'); scheduleIdle(); }, true);
// A focused button activates on Space's keyup; the player has already used the key.
document.addEventListener('keyup', playerKey, true);
// A pointer press leaves no control holding focus: it returns to the stage without a ring, so the next key is the player's.
document.addEventListener('pointerup', event => {
  if (view !== 'player' || !event.target.closest?.('.player-layout button, .player-layout input[type=range]')) return;
  setTimeout(() => { const active = document.activeElement; if (!typingIn(active) && (active === document.body || $('.player-layout')?.contains(active))) $('.stage')?.focus({ preventScroll: true }); });
});
let dragDepth = 0;
document.addEventListener('dragenter', event => { event.preventDefault(); if (!event.dataTransfer.types.includes('Files')) return; if (++dragDepth === 1) { const el = document.createElement('div'); el.id = 'drop-overlay'; el.className = 'drop-overlay'; el.textContent = 'Drop your files. Settle in.'; document.body.append(el); } });
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('dragleave', event => { event.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('#drop-overlay')?.remove(); } });
document.addEventListener('drop', event => { event.preventDefault(); dragDepth = 0; $('#drop-overlay')?.remove(); const files = Array.from(event.dataTransfer.files); void attempt(async () => { const before = new Set(library.items.map(i => i.id)); library = await api.importDrop(files); const item = library.items.find(i => !before.has(i.id)); if (item) await play(item.id); else toast('No new supported media files found. Use Add folder for directories.'); }); });
window.addEventListener('beforeunload', () => { remember(true); void save({ keepalive: true }).catch(() => {}); });
window.addEventListener('pagehide', () => { if (video) { void api.playbackHeartbeat?.(false); releaseBuffer(video); } discardPrepared(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { remember(); void attempt(save); } });
// Closing the window waits for the latest position to be written before the app quits.
api?.onClosing?.(async () => { try { remember(true); await save(); } finally { void api.window('close'); } });
api?.onFullscreen(active => { fullscreenActive = active; fullscreenQueueOpen = false; document.body.classList.toggle('fullscreen', active); hidePreview(); updateFullscreenButton(); if (sidePanel) anchorPanel($('#tracks .tracks-panel')); if (view === 'player') { renderQueue(); $('.stage')?.classList.remove('idle'); scheduleIdle(); } });
api?.onDownloads?.(state => {
  library = { ...library, ...state };
  if (state.items) library.progress = reconcileProgress(library.progress, library.items);
  if (state.metadata) metadata = state.metadata;
  renderLibraryScanStatus(state.scanStatus);
  if (state.items || state.folders || state.metadata) rerender();
  // A download that lands during playback joins Up next (and the Next button) straight away.
  if (state.items && view === 'player') renderQueue();
});
api?.onMetadata?.(update => { metadata = update || {}; rerender(); });
api?.onSegments(update => {
  if (update.scanner) { scannerSummary = update.scanner; renderScannerStatus(); }
  if (update.markers) acceptMarkers(update.id, update.markers);
  if (update.stage === 'resource-mode' && current) { segmentStatus = update.scanner.playback ? 'Scanner keeps working gently while video has priority.' : 'Background scan running at normal speed.'; renderSegments(); renderTracks(); return; }
  if (current?.id !== update.id) return;
  segmentStatus = update.stage === 'decoding' ? `Scanning ${update.scanTitle} · ${update.percent}%${scannerSummary?.playback ? ' · Video has priority' : ''}` : update.stage === 'done' ? 'Markers saved. Background scanning continues through your library.' : update.stage === 'error' ? `Detection unavailable: ${plainNotice(update.message)}` : update.stage === 'fingerprint' ? 'Scanning this episode…' : update.stage === 'unavailable' ? `Episode unavailable: ${plainNotice(update.message)}. Continuing with other episodes…` : update.stage === 'started' ? (update.mode === 'quick' ? 'Checking opening and ending first…' : 'Checking full episode for more matches…') : `Compared ${update.completed} of ${update.total} season episodes. ${library.markers?.[update.id]?.length || 0} markers available; scanning continues…`;
  renderSegments(); renderTracks();
});
// "Open with Matro": a file handed over at launch, or by a second launch while this window is open.
let openReady = false;
async function playRequested() {
  if (!openReady || !api.takeOpen) return;
  const id = await api.takeOpen(); if (!id) return;
  library.items = (await api.load()).items; await play(id, true);
}
api?.onOpen?.(() => void attempt(playRequested));
if (!api) { root.innerHTML = '<main class="page"><h1 class="page-title">Open Matro in its desktop app.</h1><p class="page-sub">Run npm start from the project folder.</p></main>'; }
else libraryLoad = start();
async function applyHistory(state, withoutPush) {
  if (state.player && library.items.some(item => item.id === state.player)) {
    playerIdx = state.idx ?? 0;
    // Not awaited: Back must work while the stream is still starting. `false` leaves this entry as it is.
    if (view !== 'player' || current?.id !== state.player) { void attempt(() => play(state.player, false, undefined, true)); return false; }
    return;
  }
  const fromPlayer = view === 'player', exitedId = current?.id;
  let page = returnPage; returnPage = null;
  if (fromPlayer) {
    await backToLibrary(true);
    if (view === 'player') return;
    page = titlePageId(exitedId);
    // The title is gone from the library: its page's entry would be a Back that does nothing.
    if (!page && state.detail && !titlePageId(state.detail)) { history.back(); return false; }
    // Chrome can skip entries. A Back that landed below the title's page steps forward onto it.
    const past = playerIdx - 1 - (state.idx ?? 0);
    if (page && past > 0) { returnPage = page; history.go(past); return false; }
  } else generation++; // a play still starting must not open over the page being shown
  // Next, previous and autoplay may have moved on from the title whose page was put under the player.
  if (page && state.detail && titlePageId(state.detail) !== page) state = { ...state, detail: page, season: null };
  withoutPush(() => {
    const nextTab = api.hiddenTabs?.includes(state.tab) || (state.tab === 'movie-requests' && !api.movieRequests) ? 'home' : (state.tab || 'home');
    const nextFolder = state.folder && library.folders.includes(state.folder) ? state.folder : null;
    const prevFolder = folderFilter;
    folderFilter = nextFolder;
    const nextCollection = (nextTab === 'movie' || nextTab === 'home') && state.collection && collectionShelves(groups('movie'), meta).some(shelf => shelf.id === state.collection) ? state.collection : null;
    folderFilter = prevFolder;
    const nextQuery = nextTab === 'search' && typeof state.query === 'string' ? state.query : query;
    const nextSettings = !!state.settings;
    const prevCollection = openCollection, prevTab = tab;
    const viewChanged = fromPlayer || nextTab !== tab || nextCollection !== openCollection || nextFolder !== folderFilter || (nextTab === 'search' && nextQuery !== query) || (state.filters && JSON.stringify(state.filters) !== JSON.stringify(filtersOf(nextTab)));
    if (viewChanged) {
      for (const key of ['movie', 'show', 'audio', 'search']) if (nextTab === key && state.filters) browseOptions.set(key, { ...state.filters });
      tab = nextTab; openCollection = nextCollection; folderFilter = nextFolder;
      if (nextTab === 'search') query = nextQuery;
      if (selected) { $('#detail-overlay')?.remove(); selected = null; }
      renderLibrary();
      if ($('.shell')) $('.shell').scrollTop = state.scroll || 0;
      if (prevCollection && !nextCollection && (nextTab === 'movie' || nextTab === 'home')) root.querySelector(`[data-collection="${CSS.escape(prevCollection)}"]`)?.focus({ preventScroll: true });
    } else {
      if (typeof state.scroll === 'number' && $('.shell') && !state.detail && !selected) $('.shell').scrollTop = state.scroll;
    }
    // Layers that are leaving close first (title, history, settings), then the ones that are entering open (settings, history, title), so the
    // page that ends up on top takes focus and remembers the right opener. Back closes a layer, Forward opens it again.
    const hadLayer = !!document.querySelector('.web-layer');
    const detailItem = state.detail ? library.items.find(item => item.id === state.detail) : null;
    if (!detailItem && selected) closeDetail(true);
    if (!state.history && historyView.isOpen()) historyView.close(true);
    if (state.watch !== watchPage.visit()) watchPage.close(true);
    if (!nextSettings && settingsPage?.layer.isConnected) settingsPage.close();
    if (nextSettings && !settingsPage?.layer.isConnected) openSettings();
    if (state.history && !historyView.isOpen()) historyView.open();
    if (state.watch && !watchPage.isOpen()) watchPage.open({ visit: state.watch });
    if (viewChanged && !state.detail && !state.watch && (hadLayer || (nextTab === 'search' && prevTab !== 'search'))) landFocus(false);
    if (detailItem) {
      const season = state.season !== null && state.season !== undefined ? String(state.season) : null;
      detailSeason = season !== null ? { key: titleKey(detailItem), season } : null;
      if (selected?.id !== detailItem.id) openDetail(detailItem.id);
      else if (season !== null) showSeason(season);
    }
  });
  // Something waiting for the player to be left runs after this step is recorded.
  if (fromPlayer && afterPlayer) { setTimeout(afterPlayer); afterPlayer = null; }
}
const navHistory = createHistory({
  capture: () => ({
    tab, collection: openCollection, folder: folderFilter,
    detail: selected?.id || null, player: view === 'player' ? current?.id || null : null,
    settings: !!settingsPage?.layer.isConnected, history: historyView.isOpen(), watch: watchPage.visit(), query: tab === 'search' ? query : '', filters: ['movie', 'show', 'audio', 'search'].includes(tab) ? filtersOf(tab) : null,
    season: selected?.kind === 'show' && detailSeason?.key === titleKey(selected) ? detailSeason.season : null
  }),
  apply: applyHistory,
  getScroll: () => $('.shell')?.scrollTop || 0
});
root.addEventListener('scroll', event => { if (event.target.classList?.contains('shell')) navHistory.noteScroll(); }, true);
// A failed load offers Try again; nothing is drawn or saved until the saved state has been read.
async function start() {
  root.innerHTML = loadingMarkup();
  try {
    library = await api.load();
    appVersion ||= library.appVersion || '';
    scannerSummary = library.scanner || await api.scannerStatus();
    const original = library.progress;
    const restored = await recovery.restore(original, library.items.map(item => item.id)); library.progress = normalizeProgress(restored.progress); stateLoaded = true;
    if (api.savePreferences && restored.recovered) for (const [id, entry] of Object.entries(restored.progress)) if (entry !== original[id]) pendingProgress.set(id, library.progress[id]);
    metadata = library.metadata || {}; metadataEnabled = !!library.metadataEnabled;
    library.markers ||= {};
    api.remote?.attach({ playback: remotePlayback, receive: receiveRemote });
    if (api.movieRequests?.openOnLoad) tab = 'movie-requests';
    applyMotion(); renderLibrary(); await navHistory.init(!api.movieRequests?.openOnLoad); if (restored.recovered) void attempt(save);
    openReady = true;
  } catch (error) { showLoadError(root, error, () => { libraryLoad = start(); }); return; }
  await attempt(async () => { await playRequested(); await openDeepLink(); });
}
