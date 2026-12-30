// window.matro for the browser: the desktop renderer calls this object where Electron would call its main process.
// Everything here turns those calls into requests to the server.
import { ApiError, get, post, put, del, api } from './http.js';
import { h, say, dialog, languageSelect } from './dom.js';
import { KIND, accountScope, createOffline, mergeProgress, networkLost } from './offline.js';
import { newRequestId, resumable, toVtt } from './offline-store.js';
import { mountMovieRequests } from './movie-requests.js';
import { alertsOn, notify } from './alerts.js';
import { SAVED_COPY, SUBTITLE_UPLOAD_COPY } from '../../../packages/core/client/offline-copy.js';
import { searchText } from '../../../packages/core/client/library-browse.js';
import { formatBytes } from '../../../packages/core/client/media-text.js';
import { dismissedProgress, isCompleted, isContinueDismissed, playedLength } from '../../../packages/core/client/watch-progress.js';
import { KEEP_CHOICES } from '../../../packages/core/client/smart-plan.js';
import { describePlayback, savedPlayback as savedDiagnostics } from '../../../packages/core/client/playback-info.js';

import { qualityPreference, streamQuality, titleQualities } from '../../../packages/core/client/quality.js';
import { saveDialog } from './save-dialog.js';
import { matchOfflineTrack, multiAudioServer } from '../../../packages/core/client/offline-rules.js';
import { choiceFor, initialTracks, mergePreferences, offlineStart, offlineTrackPatch, tracksForServer } from '../../../packages/core/client/track-preferences.js';
import { normalizeSavedWebSubtitles, sidecarSubtitleIndex, subtitleRouteKey, uploadSubtitleIndex } from '../../../packages/core/client/subtitle-index.js';
import { failure } from '../../../packages/core/client/playback-status.js';

// The matcher stores artwork as `artwork/<name>`; on the server those files live behind the API.
const artwork = value => typeof value === 'string' ? (value.startsWith('artwork/') ? `/api/${value}` : value) : Array.isArray(value) ? value.map(artwork) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, artwork(v)])) : value;

export function createAdapter(session, remote = null) {
  const noop = () => () => {};
  const watchers = new Set();
  const accountId = session.user.id;
  const stateRequest = (method, url, body, options) => api(method, url, body, { ...options, accountId });
  let updates = Promise.resolve();
  const updateState = (body, options) => {
    const write = () => {
      if (!session.offline) return stateRequest('PUT', '/api/state', body, options);
    };
    const update = updates.catch(() => {}).then(write);
    updates = update;
    return update;
  };
  // False when there is no connection to send them over. The deadline lets later picks through when an answer never comes.
  const saveTracks = async tracks => navigator.onLine && !!await updateState({ preferences: { tracks } }, { deadline: true });
  // The device keeps a track pick at once, so it holds without a connection and through a reload, and sends it when it can.
  async function savePreferences(preferences) {
    const { tracks } = preferences;
    if (tracks) {
      try { return await offline.savePicks(tracks); }
      catch (error) { if (error instanceof ApiError) throw error; } // Nothing can be stored here: straight to the server.
      return void await saveTracks(tracksForServer(tracks));
    }
    await offline.rememberPreferences(preferences).catch(() => {});
    return updateState({ preferences });
  }
  // The renderer holds the same preferences object, so what changes here has to change in it.
  function applyPreferences(patch) {
    if (latest?.preferences) Object.assign(latest.preferences, mergePreferences(latest.preferences, patch));
  }
  const scope = accountScope(session.user), offline = createOffline(session.user, {
    inspect: inspectRemote, subtitlePath, sendSubtitle, saveTracks, onChosen: applyPreferences, onSmartSaved: () => { void refreshOfflineSmart().catch(error => say(error.message)); },
  });
  function checkAccount(data) {
    if (accountScope(data.user) === scope) return;
    location.reload();
    throw new Error('The signed-in account changed.');
  }
  const playerSession = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
  const playbackState = value => {
    if (session.offline) return;
    const state = typeof value === 'object' ? value : { playing: !!value };
    return stateRequest('POST', '/api/playback/state', { ...state, session: playerSession }, { keepalive: !state.playing }).catch(() => {});
  };
  let polling = 0;
  const unsupported = what => () => Promise.reject(new Error(`${what} is a desktop feature.`));
  const headOnly = (message = 'Only the head account can add or remove media.') => { if (session.user.role !== 'admin') throw new Error(message); };
  const download = async (route, value) => {
    headOnly('Only the head account can manage downloads.');
    const url = `/api/admin/downloads/${route}`;
    return (value === undefined ? await get(url) : await post(url, value)).result;
  };
  const details = new Map();
  let quality = qualityPreference((() => { try { return localStorage.getItem('matro-quality'); } catch { return null; } })());
  let latest = null, offlineSync, smartProgress = {};
  const refreshOfflineSmart = () => !session.offline && latest
    ? offline.reconcileSmart({ ...latest, progress: smartProgress }) : Promise.resolve();
  function acceptOfflineProgress(patch) {
    if (!latest || !patch) return;
    const previous = smartProgress;
    smartProgress = mergeProgress(previous, patch);
    if (Object.keys(patch).some(id => isCompleted(previous[id]) !== isCompleted(smartProgress[id]))) {
      void refreshOfflineSmart().catch(error => say(error.message));
    }
  }

  // `strict`: an explicit refresh reports a failed request instead of swapping in the saved library.
  async function load({ strict = false } = {}) {
    if (session.offline) return latest = await offline.library();
    const picks = await offline.picks().catch(() => null);
    let data;
    try { data = await stateRequest('GET', '/api/library'); }
    catch (error) {
      if (strict || !networkLost(error)) throw error;
      latest = await offline.library();
      session.offline = true;
      return latest;
    }
    checkAccount(data);
    // Not for long: what the server has not taken is put over its library below.
    await Promise.race([offline.sendPicks({ loading: true }).catch(() => {}), new Promise(resolve => setTimeout(resolve, 5000))]);
    if (await offline.sync(body => stateRequest('PUT', '/api/state', body)).catch(() => false)) {
      data = await stateRequest('GET', '/api/library');
      checkAccount(data);
    }
    if (offlineSync) await offlineSync.catch(() => {});
    data.metadata = artwork(data.metadata);
    data.preferences = await offline.withQueued(data.preferences, picks).catch(() => data.preferences);
    await offline.remember(data).catch(() => {});
    acceptLibrary(data);
    offlineSync = offline.flushSubtitles().catch(() => {});
    void offline.resume().catch(error => say(error.message));
    return data;
  }
  const toldRequests = new Set();
  const answer = update => `${update.title} ${update.outcome === 'ready' ? 'is ready to watch.' : 'was declined.'}`;
  // A request the viewer made has been answered: say so once per tab until they open the requests page.
  function tellRequests(updates) {
    const fresh = (updates || []).filter(update => !toldRequests.has(update.id));
    for (const update of fresh) { toldRequests.add(update.id); void notify('Matro', answer(update)); }
    if (fresh.length) say(fresh.length > 1 ? `${fresh.length} of your requests have an answer.` : answer(fresh[0]));
  }
  function acceptLibrary(data) {
    session.user = data.user; latest = data;
    // The renderer updates its copy optimistically while playback is running.
    smartProgress = { ...data.progress };
    void refreshOfflineSmart().catch(error => say(error.message));
    tellRequests(data.requestUpdates);
    if (data.metadataEnabled) follow();
  }
  function watchDownloads(callback) {
    let closed = false, checking = false;
    const check = async () => {
      const before = latest;
      if (session.offline || closed || checking || (document.hidden && !alertsOn()) || !before?.catalogRevision) return;
      checking = true;
      try {
        const { catalogRevision, scanStatus, requestUpdates } = await stateRequest('GET', '/api/library/revision');
        if (closed || latest !== before) return;
        tellRequests(requestUpdates);
        if (JSON.stringify(scanStatus) !== JSON.stringify(before.scanStatus)) {
          latest.scanStatus = scanStatus;
          callback({ scanStatus });
        }
        if (catalogRevision === before.catalogRevision) return;
        const data = await stateRequest('GET', '/api/library');
        if (closed || latest !== before) return;
        checkAccount(data);
        data.metadata = artwork(data.metadata);
        data.preferences = before.preferences; // The renderer keeps using its own, which has every pick made here.
        acceptLibrary(data);
        void offline.remember(data).catch(() => {});
        callback({ items: data.items, folders: data.folders, metadata: data.metadata, scanStatus: data.scanStatus });
      } catch { /* Check again after a temporary outage. */ }
      finally { checking = false; }
    };
    const timer = setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
    return () => { closed = true; clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }
  // TMDB matching runs on the server in the background; keep asking for a short while so posters appear as they arrive.
  function follow() {
    const run = ++polling; let quiet = 0, last = JSON.stringify(latest.metadata);
    (async () => {
      while (run === polling && quiet < 12) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        if (run !== polling) return;
        try {
          const { metadata } = await get('/api/metadata'), fixed = artwork(metadata), signature = JSON.stringify(fixed);
          if (signature !== last) { last = signature; quiet = 0; latest.metadata = fixed; for (const cb of watchers) cb(fixed); } else quiet++;
        } catch { quiet++; }
      }
    })();
  }
  const savedPlayback = id => offline.playback(id).then(normalizeSavedWebSubtitles, () => null);
  // Online, the server's info lists every track; the player decides with savedServes whether the saved copy has them.
  async function inspect(id) {
    const saved = await savedPlayback(id);
    if (saved && session.offline) return { ...saved.info, qualities: [] };
    if (session.offline) throw new Error('This title is not saved on this device.');
    try { return await inspectRemote(id); }
    catch (error) {
      const fallback = saved || await savedPlayback(id);
      if (fallback) return { ...fallback.info, qualities: [] };
      throw error;
    }
  }
  // A short deadline, so a slow server does not hold up a saved copy, and shorter still when what was last heard can stand in.
  const inspectOnline = async id => {
    if (session.offline) return null;
    try { return await inspectRemote(id, { signal: AbortSignal.timeout(details.has(id) ? 1000 : 4000), deadline: true }); }
    catch (error) { if (details.has(id)) return details.get(id); throw error; }
  };
  async function inspectRemote(id, { signal, deadline } = {}) {
    const info = await api('GET', `/api/items/${id}/info`, undefined, { signal, deadline });
    const result = { duration: info.duration, bitrate: info.bitrate, video: info.video, audio: info.audio, chapters: info.chapters, directPlay: info.directPlay, hdrDirectMime: info.hdrDirectMime, hdrToneMap: info.hdrToneMap, qualities: titleQualities(info.video, quality),
      subtitles: [...info.embedded, ...info.uploaded.map(u => track(u)), ...(info.files || []).map(f => ({ index: sidecarSubtitleIndex(f.id), language: f.language, title: f.title, codec: f.codec, text: true, bitmap: false, sidecar: true, forced: f.forced, sdh: f.sdh }))] };
    details.set(id, result);
    await offline.keepUploads(id, info.uploaded.map(u => u.id)).catch(() => {});
    return result;
  }
  async function forgetSubtitle(uploadId) {
    details.clear();
    await offline.forgetUpload(uploadId);
  }
  const track = u => ({ index: uploadSubtitleIndex(u.id), language: u.language, title: u.found ? u.name : `${u.name}${KIND[u.kind] || ''}`, ...(u.found ? { found: true } : {}), codec: 'vtt', text: true, bitmap: false, sidecar: true, uploaded: true, uploadId: u.id, addedBy: u.addedBy, forced: u.kind === 'forced', sdh: u.kind === 'sdh' });
  function sendSubtitle({ id, query, body }) {
    return stateRequest('POST', `/api/items/${id}/subtitles?${query}`, body);
  }

  // Subtitle files any signed-in person can add to a title, with the name and language everyone will see.
  async function loadSubtitle(id) {
    const file = h('input', { type: 'file', name: 'file', accept: '.srt,.vtt,.ass,.ssa', required: true });
    const name = h('input', { name: 'name', maxLength: 60, required: true, placeholder: 'e.g. English (fan-timed)', autocomplete: 'off' });
    const language = languageSelect('en');
    const kind = h('select', { name: 'kind' }, [['full', 'Full'], ['forced', 'Forced only'], ['sdh', 'SDH / captions']].map(([v, l]) => h('option', { value: v }, l)));
    const status = h('p', { class: 'web-status', role: 'status' });
    file.addEventListener('change', () => { if (!name.value && file.files[0]) name.value = file.files[0].name.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').slice(0, 60); });
    const submit = h('button', { class: 'pill primary', type: 'submit' }, 'Add subtitles');
    const form = h('form', { onsubmit: async e => {
      e.preventDefault(); submit.disabled = true; status.textContent = 'Uploading…';
      try {
        const q = new URLSearchParams({ name: name.value, lang: language.value, kind: kind.value, filename: file.files[0].name });
        const local = file.files[0];
        let uploaded;
        if (!session.offline) {
          try { uploaded = await sendSubtitle({ id, query: q, body: local }); }
          catch (error) { if (!networkLost(error)) throw error; }
        }
        if (!uploaded) {
          if (local.size > 4 * 1024 * 1024) throw new Error('Subtitle files must be smaller than 4 MB.');
          const text = toVtt(await local.text(), local.name);
          const index = -Number(crypto.getRandomValues(new Uint32Array(1))[0]) - 1;
          const track = { index, title: name.value, language: language.value, codec: 'vtt', text: true, sidecar: true };
          q.set('queued', '1');
          await offline.queueSubtitle(id, track, text, local, q.toString());
          box.close({ queued: { text, track: text ? track : undefined, warning: SUBTITLE_UPLOAD_COPY.queued } });
          return;
        }
        box.close(uploaded.subtitle);
      } catch (error) { status.textContent = failure(error); submit.disabled = false; }
    } }, h('p', { class: 'muted' }, 'Everyone who watches this title can pick these subtitles. You and the head account can change or remove them later from your profile.'),
    h('div', { class: 'ssh-fields web-fields' }, h('label', { class: 'ssh-wide' }, 'Subtitle file (SRT, VTT, ASS or SSA)', file), h('label', { class: 'ssh-wide' }, 'Name shown to everyone', name), h('label', {}, 'Language', language), h('label', {}, 'Type', kind)),
    status, h('div', { class: 'show-actions' }, submit, h('button', { class: 'pill', type: 'button', onclick: () => box.close(null) }, 'Cancel')));
    const box = dialog('Add subtitles', form);
    const subtitle = await box.done;
    if (!subtitle) return null;
    if (subtitle.queued) { details.delete(id); return subtitle.queued; }
    const uploadedTrack = track({ ...subtitle, addedBy: session.user.username });
    const text = await fetchSubtitles({ id, index: uploadedTrack.index });
    await offline.store.addSubtitle(id, uploadedTrack.index, uploadedTrack, text).catch(() => {});
    return { text, track: uploadedTrack };
  }
  async function subtitles(options) {
    const { id, index } = options;
    const text = async () => normalizeSavedWebSubtitles(await offline.store.meta(id).catch(() => null))?.subtitles?.[index];
    const saved = await text();
    if (saved !== undefined || session.offline) return saved || '';
    try { return await fetchSubtitles(options); }
    catch (error) {
      const fallback = await text();
      if (fallback !== undefined) return fallback;
      throw error;
    }
  }
  function subtitlePath(id, index) {
    return `/api/items/${id}/subtitles/${subtitleRouteKey(index)}`;
  }
  async function fetchSubtitles({ id, index, signal }) {
    const res = await fetch(subtitlePath(id, index), { credentials: 'same-origin', signal });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not load subtitles.');
    return res.text();
  }

  // Direct play when the browser can handle the file as-is; otherwise a transcode that starts at `offset`.
  async function stream({ id, offset = 0, audio = null, bitmapSubtitle = null, subtitleDelay = 0, audioDelay = 0, preload = false, forceTranscode = false, hdr = false, channels = 2 }) {
    const local = async (fallback = false) => {
      const saved = await savedPlayback(id);
      // Online, an audio delay needs the server's transcode; a saved copy plays the file as it is.
      if (!saved || (!fallback && (bitmapSubtitle !== null || (audioDelay && !session.offline) || (audio !== null && audio !== saved.info.audio[0]?.index)))) return null;
      return { url: preload && offset > 0 ? `${saved.url}#t=${offset}` : saved.url, offset: 0, diagnostics: savedDiagnostics };
    };
    const saved = await local();
    if (saved) return saved;
    if (session.offline) throw new Error('This title or track is unavailable offline.');
    let d;
    try { d = details.get(id) || await inspectRemote(id); }
    catch (error) {
      const fallback = await local(true);
      if (fallback) return fallback;
      throw error;
    }
    const first = d.audio[0];
    const selectedQuality = streamQuality(quality, d, location.hostname, navigator.connection?.downlink);
    const tier = selectedQuality === 'original' ? null : selectedQuality;
    const q = new URLSearchParams({ session: playerSession });
    if (preload) q.set('preload', '1');
    const directHDR = hdr && !!d.hdrDirectMime;
    if (!tier && !audioDelay && !forceTranscode && (d.directPlay || directHDR) && bitmapSubtitle === null && (audio === null || !first || audio === first.index)) return { url: `/api/items/${id}/direct?${q}${offset > 0 ? `#t=${offset}` : ''}`, offset: 0, progressive: true, diagnostics: describePlayback(d, { direct: true, audio }) };
    const start = Math.floor(offset * 10) / 10;
    q.set('t', String(start));
    if (audio !== null) q.set('audio', audio);
    if (tier) q.set('quality', tier);
    if (audioDelay) q.set('adelay', audioDelay);
    if (channels === 6) q.set('channels', '6');
    if (bitmapSubtitle !== null) { q.set('burn', bitmapSubtitle); q.set('delay', subtitleDelay); }
    return { url: `/api/items/${id}/transcode?${q}`, offset, diagnostics: describePlayback(d, { audio, offset: start, burn: bitmapSubtitle, force: forceTranscode, quality: tier, channels, audioDelay, toneMap: d.hdrToneMap }) };
  }

  // Adding media is for the head account: a folder on the server, or files sent from this browser.
  async function chooseFolder() {
    const body = h('div', { class: 'web-picker' }); let box;
    async function open(path) {
      try {
        const d = await get(`/api/admin/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`);
        body.replaceChildren(h('p', { class: 'mono wrap dim' }, d.path), h('div', { class: 'picker' }, d.parent ? h('button', { type: 'button', class: 'file-row', onclick: () => open(d.parent) }, '← ..') : null,
          d.dirs.map(n => h('button', { type: 'button', class: 'file-row', onclick: () => open(d.path.replace(/[\\/]$/, '') + (d.path.includes('\\') ? '\\' : '/') + n) }, h('span', { class: 'mono' }, n)))),
        h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'button', onclick: () => box.close(d.path) }, 'Add this folder')));
      } catch (error) { say(error.message); }
    }
    box = dialog('Choose a folder on the server', body); open('');
    return box.done;
  }
  async function choosePrelude(groupId) {
    const items = latest?.items || [];
    const showItems = items.filter(i => i.kind === 'show' && i.groupId === groupId);
    const current = showItems.find(i => i.prelude);
    const regular = showItems.filter(i => !i.prelude);
    const regularCounts = new Map();
    for (const item of items) {
      if (item.kind === 'show' && !item.prelude) regularCounts.set(item.groupId, (regularCounts.get(item.groupId) || 0) + 1);
    }
    const showTitle = latest?.metadata?.[groupId]?.title || regular[0]?.group || showItems[0]?.group || 'show';
    const labelFor = item => {
      if (item.kind === 'show') {
        const name = latest?.metadata?.[item.groupId]?.title || item.group;
        return `${name} · ${item.prelude ? 'Prelude' : `S${item.season} E${item.episode}`} · ${item.format}`;
      }
      return ['Movie', item.editionLabel, item.format].filter(Boolean).join(' · ');
    };
    const candidates = items
      .filter(item => item.kind !== 'audio'
        && !(item.prelude && item.groupId !== groupId)
        && !(item.kind === 'show' && !item.prelude && (regularCounts.get(item.groupId) || 0) <= 1))
      .sort((a, b) => Number(b.id === current?.id) - Number(a.id === current?.id)
        || a.title.localeCompare(b.title, undefined, { numeric: true })
        || (a.path || '').localeCompare(b.path || '', undefined, { numeric: true }));
    const search = h('input', { type: 'search', placeholder: 'Filter videos…', 'aria-label': 'Filter videos', autocomplete: 'off' });
    const list = h('div', { class: 'picker' });
    let box;
    const render = () => {
      const query = search.value.trim().toLowerCase();
      const matches = query ? candidates.filter(item => {
        const metadata = latest?.metadata?.[item.kind === 'show' ? item.groupId : item.editionGroup || item.id];
        return searchText([item], metadata).includes(query);
      }) : candidates;
      list.replaceChildren(...(matches.length ? matches.map(item => h('button', {
        type: 'button', class: 'match-row history-row', onclick: () => box.close(item.id)
      }, h('span', { class: 'min', style: { flex: '1' } }, h('strong', {}, item.title), h('small', {}, labelFor(item))),
      item.id === current?.id ? h('span', { class: 'match-current' }, 'Current') : null))
        : [h('p', { class: 'muted' }, candidates.length ? 'No matching videos in the library.' : 'No other videos are available in the library.')]));
    };
    search.addEventListener('input', render);
    const body = h('div', { class: 'web-picker' },
      h('p', { class: 'muted' }, 'Pick any video in the library to play before episode 1.'),
      h('div', { class: 'search-field small' }, search),
      list,
      h('div', { class: 'show-actions' }, h('button', { class: 'pill', type: 'button', onclick: () => box.close(null) }, 'Cancel')));
    render();
    box = dialog(`Choose a prelude for ${showTitle}`, body);
    search.focus();
    return box.done;
  }
  async function setPrelude({ key, clear } = {}) {
    headOnly('Only the head account can set a show prelude.');
    if (session.offline) throw new Error('Reconnect to change preludes.');
    if (clear) {
      await del(`/api/admin/shows/${encodeURIComponent(key)}/prelude`);
      return load();
    }
    const itemId = await choosePrelude(key);
    if (!itemId) return null;
    await put(`/api/admin/shows/${encodeURIComponent(key)}/prelude`, { itemId });
    return load();
  }
  async function attachSeasonEditions({ key, label, attachments } = {}) {
    headOnly('Only the head account can rename and attach episode editions.');
    if (session.offline) throw new Error('Reconnect to attach episode editions.');
    await post(`/api/admin/shows/${encodeURIComponent(key)}/attach-editions`, { label, attachments });
    return load();
  }
  const send = (file, folder = '') => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/admin/upload?path=${encodeURIComponent([folder, file.name].filter(Boolean).join('/'))}`);
    xhr.setRequestHeader('x-matro', '1');
    xhr.timeout = 30 * 60 * 1000;
    xhr.upload.onprogress = e => { if (e.lengthComputable && e.total > 0) say(`Uploading ${file.name} · ${Math.round(e.loaded / e.total * 100)}% of ${formatBytes(file.size)}`); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { resolve(); return; }
      let message;
      try { message = JSON.parse(xhr.responseText)?.error; } catch { /* Proxies may send HTML or plain text. */ }
      reject(new Error(typeof message === 'string' && message ? message : `Could not upload ${file.name} (HTTP ${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error(`Upload of ${file.name} failed (connection lost).`));
    xhr.onabort = () => reject(new Error(`Upload of ${file.name} was canceled.`));
    xhr.ontimeout = () => reject(new Error(`Upload of ${file.name} timed out.`));
    xhr.send(file);
  });
  async function upload(files) {
    headOnly();
    for (const file of files) await send(file);
    say(`Added ${files.length} file${files.length === 1 ? '' : 's'}.`);
    return load();
  }
  async function pickFiles() {
    headOnly();
    const input = h('input', { type: 'file', multiple: true, accept: 'video/*,.mkv,.avi,.ts,.m2ts,.wmv,.flv' });
    const files = await new Promise(resolve => { input.addEventListener('change', () => resolve([...input.files])); input.addEventListener('cancel', () => resolve([])); input.click(); });
    return files.length ? upload(files) : load();
  }

  async function saveOffline(ids, choices) {
    if (session.offline) throw new Error(SAVED_COPY.reconnect);
    const data = latest, items = new Map(data.items.map(item => [item.id, item]));
    const unique = [...new Set(ids)], first = items.get(unique[0]);
    const batch = unique.length > 1 ? newRequestId() : undefined;
    const batchLabel = batch && (data.metadata[first?.groupId || first?.group]?.title || first?.group || 'Offline batch');
    // Each episode's own tracks come from its /inspect: a few at a time, so a whole show does not fire hundreds at once.
    const entries = new Array(unique.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, unique.length) }, async () => {
      while (next < unique.length) {
        const at = next++, id = unique[at], item = items.get(id);
        if (!item) throw new Error('That title is no longer in the library.');
        entries[at] = { id, title: item.kind === 'show' ? item.title : data.metadata[id]?.title || item.title, choice: await choices?.forTitle(id), batch, batchLabel };
      }
    }));
    await offline.enqueue(entries);
  }

  async function updateOfflineSmart(change) {
    await offline.updateSmart(change);
    await refreshOfflineSmart();
  }
  async function offlineSmartOptions(id) {
    if (session.offline) return;
    const item = latest.items.find(item => item.id === id && item.kind === 'show');
    if (!item) return;
    const key = item.groupId || item.group, { rules } = await offline.store.smartSettings(), rule = rules[key];
    const removeWatched = h('input', { type: 'checkbox', checked: rule?.removeWatched, disabled: !rule });
    const keep = h('select', { onchange: () => { removeWatched.disabled = keep.value === '0'; } },
      [0, ...KEEP_CHOICES].map(n => h('option', { value: n, selected: n === (rule?.keep || 0) }, n ? String(n) : 'Off')));
    const form = h('form', { onsubmit: event => {
      event.preventDefault();
      const count = Number(keep.value);
      box.close({ rule: count ? { keep: count, removeWatched: removeWatched.checked } : null });
    } },
    h('p', {}, latest.metadata[key]?.title || item.group),
    h('p', { class: 'muted' }, SAVED_COPY.smartBody),
    h('label', { class: 'player-setting' }, SAVED_COPY.smartKeep, keep),
    h('label', { class: 'player-setting' }, SAVED_COPY.smartRemoveWatched, removeWatched),
    h('div', { class: 'show-actions' }, h('button', { class: 'pill primary', type: 'submit' }, 'Save settings')));
    const box = dialog(SAVED_COPY.smartTitle, form);
    const picked = await box.done;
    if (picked) await updateOfflineSmart({ key, rule: picked.rule });
  }

  async function changeProgress(id, change, localProgress = {}) {
    if (!session.offline) {
      try {
        const { progress } = await stateRequest('PATCH', `/api/items/${encodeURIComponent(id)}/progress`, change);
        acceptOfflineProgress(progress);
        return progress;
      }
      catch (error) { if (!networkLost(error)) throw error; }
    }
    const cached = await offline.cachedProgress(), progress = { ...cached.progress, ...localProgress };
    const item = cached.items.find(item => item.id === id);
    const siblings = item?.kind === 'show' ? cached.items.filter(other =>
      other.kind === 'show' && (other.groupId || other.group) === (item.groupId || item.group)) : [{ id }];
    const checkpoint = change.checkpoint || progress[id];
    const updated = Math.max(Date.now(), (checkpoint?.updated || 0) + 1);
    const changes = change.dismiss ? dismissedProgress(siblings, progress, progress) : { [id]: {
      ...checkpoint, position: checkpoint?.position ?? 0, duration: playedLength(item, checkpoint) || (await offline.store.meta(id))?.info?.duration || 0,
      completed: change.completed, hidden: item?.kind === 'show' && (!!checkpoint?.hidden || isContinueDismissed(siblings, progress)), manual: true, updated,
    } };
    await offline.queue({ progress: changes });
    return changes;
  }

  // `episodes` lists the whole show for the picker; `ids` are the ones ticked when it opens.
  async function offlineSaveOptions(ids, episodes = null) {
    const id = ids[0], first = await inspect(id);
    const selected = latest.items.find(item => item.id === id);
    const key = selected?.groupId || selected?.group, tracks = choiceFor(latest.preferences, key, id);
    const start = offlineStart(first, tracks, latest.preferences), wanted = initialTracks(first, tracks, latest.preferences).subtitle;
    const bitmaps = first.subtitles.filter(track => track.bitmap), text = first.subtitles.filter(track => track.text && !track.bitmap);
    const library = new Map(latest.items.map(item => [item.id, item])); // the size estimate looks episodes up on every tick
    const picked = await saveDialog({ title: 'Save offline', info: first, start, wanted, ids, episodes, lookup: itemId => library.get(itemId), multiAudio: multiAudioServer(latest) });
    if (!picked) return null;
    const { ids: chosen, ...choice } = picked;
    // Tracks picked for the save become the title's choice, so streaming it later plays the same audio and subtitles.
    const patch = key && offlineTrackPatch(first, start, choice, id);
    if (patch) {
      applyPreferences({ tracks: { [key]: patch } });
      void savePreferences({ tracks: { [key]: patch } }).catch(() => {});
    }
    const firstAudio = [choice.audio, ...choice.extraAudio].map(index => first.audio.find(track => track.index === index)).filter(Boolean), firstBurn = bitmaps.find(track => track.index === choice.burn);
    const firstText = (choice.subtitles || []).map(index => text.find(track => track.index === index)).filter(Boolean);
    return {
      ids: chosen,
      async forTitle(itemId) {
        if (itemId === id) return choice;
        const info = await inspect(itemId), others = info.subtitles.filter(track => track.text && !track.bitmap);
        const subtitles = choice.subtitles && [...new Set(firstText.map(track => matchOfflineTrack(others, track)?.index).filter(index => index != null))];
        const [audio = null, ...extraAudio] = [...new Set(firstAudio.map(track => matchOfflineTrack(info.audio, track)?.index).filter(index => index != null))];
        return { audio, extraAudio, burn: matchOfflineTrack(info.subtitles.filter(track => track.bitmap), firstBurn)?.index ?? null, quality: info.video ? choice.quality : 'original', subtitles };
      }
    };
  }
  const titleKey = key => encodeURIComponent(key);
  // Mnemo and what-to-watch. All of it is server-side; offline there is nothing to ask.
  const mnemo = {
    title: key => stateRequest('GET', `/api/mnemo/title/${titleKey(key)}`),
    // The whole ratings object of one title or season: { overall, story, acting, ending, enjoyment }, null for unrated.
    rate: (key, rating) => stateRequest('PUT', `/api/ratings/${titleKey(key)}`, rating),
    resolve: key => stateRequest('GET', `/api/resolve/${titleKey(key)}`),
    // Opening asks for the picks the server prepared; `another` makes it think again, which can be cancelled with `signal`.
    whatToWatch: (exclude, another, signal) => stateRequest('POST', '/api/what-to-watch', another ? { exclude, another: true } : { exclude }, { signal })
  };
  const outcome = task => task.catch(error => ({ failure: { reason: error.code ?? null, message: error.message, resetAt: error.resetAt ?? null } }));
  async function addFound({ id, token }) {
    const { subtitle, quota } = await stateRequest('POST', `/api/items/${id}/subtitle-search`, { token });
    const saved = track(subtitle), text = await subtitles({ id, index: saved.index });
    // A copy saved on this device gets it too, and the next look at the title lists it.
    await offline.store.addSubtitle(id, saved.index, saved, text).catch(() => {});
    details.delete(id);
    return { text, track: saved, quota };
  }
  let requestPrefill = null;
  const matro = {
    remote,
    recoveryScope: scope,
    get isOffline() { return !!session.offline; },
    load, inspect, inspectOnline, prepare: inspect, savedPlayback, subtitles, loadSubtitle, stream,
    quality: () => quality, setQuality: id => { quality = qualityPreference(id); try { localStorage.setItem('matro-quality', quality); } catch { /* The choice only lasts for this visit. */ } },
    get subtitleSearchStatus() { return session.offline ? null : () => get('/api/subtitle-search'); },
    // These two resolve to { failure: { reason, message, resetAt } } when they do not work, as on desktop.
    findSubtitles: ({ id, language, title }) => outcome(get(`/api/items/${id}/subtitle-search?${new URLSearchParams({ language, ...(title ? { title } : {}) })}`)),
    addFoundSubtitle: options => outcome(addFound(options)),
    // The head account's own OpenSubtitles login.
    subtitleSearchSettings: () => outcome(get('/api/admin/subtitle-search')),
    signInSubtitleSearch: login => outcome(stateRequest('PUT', '/api/admin/subtitle-search/account', login)),
    signOutSubtitleSearch: () => outcome(stateRequest('DELETE', '/api/admin/subtitle-search/account')),
    offlineSaveOptions,
    offlineState: id => saveStates.get(id) ?? null,
    onOfflineChange: callback => { stateListeners.add(callback); return () => stateListeners.delete(callback); },
    version: typeof __MATRO_VERSION__ === 'string' ? __MATRO_VERSION__ : '',
    get offlineSmartOptions() { return session.offline ? null : offlineSmartOptions; },
    setOfflineRule: (key, rule) => updateOfflineSmart({ key, rule }),
    setOfflineCap: capBytes => updateOfflineSmart({ capBytes }),
    refreshOfflineSmart,
    async offlineRemove(ids) {
      const saved = new Set((await offline.store.list()).filter(record => record.complete).map(record => record.id));
      for (const id of ids) if (saved.has(id)) await offline.remove(id);
      await refreshOfflineSmart();
    },
    async offlineUnsaved(ids) {
      const saved = new Set((await offline.store.list()).filter(record => record.complete).map(record => record.id));
      return ids.filter(id => !saved.has(id));
    },
    get offlineSave() { return session.offline ? null : (id, choices) => saveOffline([id], choices); },
    get offlineSaveMany() { return session.offline ? null : saveOffline; },
    dismissContinue: (id, progress) => changeProgress(id, { dismiss: true }, progress),
    setCompleted: (id, completed, checkpoint) => changeProgress(id, { completed, checkpoint }),
    async setCompletedMany(ids, completed) {
      if (session.offline) return null;
      try {
        const { progress } = await stateRequest('PATCH', '/api/progress', { ids, completed });
        acceptOfflineProgress(progress);
        return progress;
      }
      catch (error) { if (!networkLost(error)) throw error; return null; }
    },
    savePreferences,
    save: async ({ progress }, { keepalive = false } = {}) => {
      const body = { progress };
      // Keepalive has a small shared in-flight byte quota. Reserve it for exit;
      // ordinary overlapping checkpoints must not consume that quota.
      if (session.offline) return offline.queue(body);
      try {
        const result = await stateRequest('PUT', '/api/state', body, { keepalive: keepalive && new Blob([JSON.stringify(body)]).size < 60000 });
        acceptOfflineProgress(result?.progress || progress);
        return result;
      } catch (error) {
        if (!networkLost(error)) throw error;
        return offline.queue(body);
      }
    },
    stop: async (keepUrl, { background = false } = {}) => {
      offline.release(keepUrl);
      if (session.offline) return;
      const stop = stateRequest('POST', '/api/playback/stop', { session: playerSession, keepPreload: !!keepUrl && new URL(keepUrl, location.origin).searchParams.get('preload') === '1' });
      if (background) void stop.catch(() => {});
      else await stop.catch(error => { if (!networkLost(error)) throw error; });
    }, playbackState, playbackHeartbeat: playbackState,
    preview: async ({ id, time, hover }) => `/api/items/${id}/frame?t=${Math.max(0, Number(time) || 0)}&w=${hover ? 320 : 480}`,
    segments: async ({ id, force }) => (await stateRequest('POST', `/api/items/${id}/segments`, { force })).markers,
    saveMarkers: async edits => (await stateRequest('POST', '/api/segments/manual', edits)).markers,
    removeMarker: async ({ id, marker }) => (await stateRequest('POST', `/api/items/${id}/segments/remove`, { marker })).markers,
    scannerStatus: async () => (await get('/api/segments')).scanner,
    rescan: async () => {
      if (session.user.role !== 'admin') return load();
      const { results } = await post('/api/admin/rescan');
      return { ...await load(), warnings: results.filter(result => !result.ok).map(({ folder, error }) => folder ? `${folder}: ${error}` : error) };
    },
    addFolder: async () => { headOnly(); const path = await chooseFolder(); if (path) { const r = await post('/api/admin/folders', { path }); say(r.ok ? `Added. Found ${r.items} video${r.items === 1 ? '' : 's'}.` : r.error); } return load(); },
    openFiles: pickFiles, importDrop: files => upload(Array.from(files)),
    removeFolder: async root => { headOnly(); const { folders } = await get('/api/admin/folders'); const folder = folders.find(f => f.path === root); if (folder) await del(`/api/admin/folders/${folder.id}`); return load(); },
    window: async action => { if (window.matroDesktop) return window.matroDesktop.window(action); if (action === 'fullscreen') { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen().catch(() => {}); } },
    onFullscreen: callback => {
      if (window.matroDesktop) { const remove = window.matroDesktop.onFullscreen(callback); void window.matroDesktop.fullscreen().then(callback); return remove; }
      const listener = () => callback(!!document.fullscreenElement); document.addEventListener('fullscreenchange', listener); return () => document.removeEventListener('fullscreenchange', listener);
    },
    onSegments: callback => {
      let closed = false, timer, previous = {};
      const poll = async () => {
        try {
          const update = await get('/api/segments');
          if (closed) return;
          callback({ scanner: update.scanner });
          for (const [id, markers] of Object.entries(update.markers)) {
            const key = JSON.stringify(markers);
            if (key !== previous[id]) { previous[id] = key; callback({ id, markers, stage: 'done', scanner: update.scanner }); }
          }
        } catch { /* Retry after transient connection failures. */ }
        if (!closed) timer = setTimeout(poll, 5000);
      };
      timer = setTimeout(poll, 1000);
      return () => { closed = true; clearTimeout(timer); };
    }, onDownloads: watchDownloads, onClosing: noop,
    onMetadata: callback => { watchers.add(callback); return () => watchers.delete(callback); },
    searchMetadata: async ({ kind, query, year }) => { headOnly('Only the head account can change TMDB matches.'); const q = new URLSearchParams({ kind, query }); if (year) q.set('year', year); return artwork((await get(`/api/admin/metadata/search?${q}`)).results); },
    assignMetadata: async ({ key, tmdbId }) => { headOnly('Only the head account can change TMDB matches.'); const { metadata } = await post('/api/admin/metadata/assign', { key, tmdbId }); latest.metadata = artwork(metadata); return latest.metadata; },
    setMetadataLanguage: async ({ key, language }) => { headOnly('Only the head account can change TMDB metadata.'); const { metadata } = await post('/api/admin/metadata/language', { key, language }); latest.metadata = artwork(metadata); return latest.metadata; },
    get mnemo() { return session.offline ? null : mnemo; },
    openTitlePage: async ({ site, type, tmdbId, imdbId }) => {
      if (site === 'mnemo') {
        // The address is built from the server's Mnemo site, never taken from the page.
        const web = latest?.mnemo?.webUrl, id = Number(tmdbId);
        let target = null;
        if (web && (type === 'movie' || type === 'tv') && Number.isInteger(id) && id > 0) { try { target = new URL(`${web.replace(/\/+$/, '')}/title/${type}/${id}`); } catch { /* A bad address opens nothing. */ } }
        if (target && /^https?:$/.test(target.protocol)) window.open(target.href, '_blank', 'noopener');
        return;
      }
      const url = site === 'imdb' && /^tt\d{5,12}$/.test(imdbId || '') ? `https://www.imdb.com/title/${imdbId}/` : site === 'tmdb' && Number.isInteger(Number(tmdbId)) ? `https://www.themoviedb.org/${type === 'tv' ? 'tv' : 'movie'}/${Number(tmdbId)}` : null;
      if (url) window.open(url, '_blank', 'noopener');
    },
    connectSSH: unsupported('SSH sources'), setPrelude, attachSeasonEditions,
    downloadHostOnly: true,
    get movieRequests() {
      if (session.offline) return null;
      const admin = session.user.role === 'admin';
      return {
        label: admin ? 'Movie requests' : 'Request a movie',
        withDownloads: admin,
        openOnLoad: session.openMovieRequests,
        prefill: value => { requestPrefill = value; },
        mount: (node, search) => { const prefill = requestPrefill; requestPrefill = null; return mountMovieRequests(node, { admin, search, prefill }); },
      };
    },
    hiddenTabs: ['folders'], // Folders lives in Settings -> Library, for the head account
    canCompareEditions: false,
    canEditMetadata: session.user.role === 'admin' && !session.offline,
    get canEditPrelude() { return session.user?.role === 'admin' && !session.offline; },
    get canAttachSeasonEditions() { return session.user?.role === 'admin' && !session.offline && latest?.features?.includes('attachEditions') === true; },
    downloadSeriesSearch: value => download('series-search', value), downloadSeriesReleases: value => download('series-releases', value),
    downloadSeriesSource: async id => { window.open(id === 'license' ? 'https://creativecommons.org/licenses/by-sa/4.0/' : `https://www.tvmaze.com/shows/${Number(id)}`, '_blank', 'noopener'); },
    downloadUpgrade: unsupported('Edition upgrades'), downloadFavorite: unsupported('Edition favorites'),
    downloadJobs: () => download('jobs'), downloadRetry: id => download('retry', { id }), downloadRemove: value => download('remove', value),
    downloadConfig: () => download('config'), downloadConfigure: value => download('configure', value),
    downloadDiscover: value => download('discover', value), downloadPreview: value => download('preview', value),
    downloadSearch: value => download('search', value), downloadAdd: value => download('add', value), downloadList: () => download('list')
  };
  // The title page asks synchronously whether something is saved, so keep that answer ready.
  let saveStates = new Map(), stateRun = 0;
  const stateListeners = new Set();
  async function refreshSaveStates() {
    const run = ++stateRun, records = await offline.store.list();
    if (run !== stateRun) return;
    const next = new Map(records.flatMap(record => record.complete ? [[record.id, 'saved']]
      : offline.jobs.has(record.id) || resumable(record) ? [[record.id, 'saving']] : []));
    if (next.size === saveStates.size && [...next].every(([id, value]) => saveStates.get(id) === value)) return;
    saveStates = next;
    for (const listener of stateListeners) listener();
  }
  const watchSaveStates = () => { refreshSaveStates().catch(() => {}); };
  offline.onChange(watchSaveStates);
  watchSaveStates();
  return { forgetSubtitle, matro, offline, state: () => latest };
}
