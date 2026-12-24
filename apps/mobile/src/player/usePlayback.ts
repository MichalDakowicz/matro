import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useVideoPlayer } from 'expo-video';
import { inspect, legacyServer, mediaHeaders, playbackState, stopPlayback, updateWatchOptions, type Info, type Item, type Library, type Preferences, type Track, type TrackPreference } from '../lib/server';
import { addedPatch, choiceFor, initialTracks, pickedPatch, savedServes, subtitleTracks, trackKey } from '../../../../packages/core/client/library';
import { subtitleRouteKey } from '../../../../packages/core/client/subtitle-index.js';
import { reachedPlaybackEnd, savedDuration } from '../../../../packages/core/client/watch-progress.js';
import { createAutoSkip } from '../../../../packages/core/client/auto-skip.js';
import { parseVtt, type Cue } from '../../../../packages/core/client/subtitles';
import { downloadPlayback } from './diskBuffer';
import { createPictureInPictureLifecycle } from './pictureInPicture';
import { saveQuality } from '../lib/storage';
import { loadStreamSettings, onMeteredNetwork } from '../lib/stream-settings';
import { titleQualities } from '../../../../packages/core/client/quality.js';
import { savedCaption, savedTitle, type SavedMedia } from '../lib/offline';
import { rememberPreferences } from '../lib/storage';
import { mergePreferences } from '../../../../packages/core/client/track-preferences.js';
import { describePlayback, savedPlayback } from '../../../../packages/core/client/playback-info.js';
import { usePlaybackPreferenceWrites } from './usePlaybackPreferenceWrites';
import { usePlaybackProgress } from './usePlaybackProgress';
import { useSeasonScan } from './useSeasonScan';
import { PROGRESS_INTERVAL_MS } from './progressCadence';
import { initialTiming, streamSource } from './streamSource';
import { clampVolume } from './volume';
import { plainNotice } from '../lib/network-errors';
import { seekSettled } from './playerTools';
import { maxVolume, releaseBoost, setBoost } from './volumeBoost';

export function usePlayback({ base, data, item, initialPosition, saved, offline = false, background = false, supportsPiP, onEnd }: { base: string; data: Library; item: Item; initialPosition?: number; saved?: SavedMedia; offline?: boolean; background?: boolean; supportsPiP?: boolean; onEnd: () => void }) {
  const initial = initialPosition ?? (data.progress[item.id]?.completed ? 0 : data.progress[item.id]?.position || 0);
  const pref = data.preferences.tracks?.[trackKey(item)];
  // A server up to 0.7.12 ignores quality and audio delay, so the stream stays original and in sync as sent.
  const legacy = legacyServer(data);
  const [info, setInfo] = useState<Info | null>(null), [busy, setBusy] = useState(true), [error, setError] = useState(''), [position, setPosition] = useState(initial), [buffered, setBuffered] = useState(initial), [playing, setPlaying] = useState(false), [caption, setCaption] = useState('');
  const [savedCopy, setSavedCopy] = useState(saved), [notice, setNotice] = useState(''), [attempt, setAttempt] = useState(0);
  const [audio, setAudio] = useState<number | null>(null), [subtitle, setSubtitle] = useState<number | null>(null), [delay, setDelayValue] = useState(initialTiming(pref).delay), [audioDelay, setAudioDelayValue] = useState(legacy ? 0 : initialTiming(pref).audioDelay), [rate, setRate] = useState(1);
  const [muted, setMuted] = useState(false);
  const [volume, setVolumeValue] = useState(() => clampVolume(data.preferences.volume ?? .72, maxVolume));
  const [session] = useState(() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
  const choices = useRef({ audio, subtitle, delay, audioDelay, quality: 'auto' }), [quality, setQualityValue] = useState('auto'), prefChanges = useRef<TrackPreference>({}), dataRef = useRef(data), infoRef = useRef<Info | null>(null), endRef = useRef(onEnd);
  const sourceReady = useRef(false), advanced = useRef(false), sampledPlayback = useRef(false), playbackStart = useRef<number | null>(null);
  const pendingStart = useRef<{ time: number; since: number } | null>(null);
  const replacement = useRef<Promise<void>>(Promise.resolve()), localSource = useRef(false);
  const offlineRef = useRef(offline), recovering = useRef(false);
  const disk = useRef<{ uri: string; offset: number; audio: number | null; burn: number | null; delay: number; audioDelay: number; quality: string; diagnostics: typeof savedPlayback } | null>(null), cancelDownload = useRef<(() => void) | null>(null);
  dataRef.current = data; endRef.current = onEnd; offlineRef.current = offline;
  const at = useRef(initial), offset = useRef(0), direct = useRef(false), replacing = useRef(true), mounted = useRef(true), intent = useRef(true), generation = useRef(0), subtitleRun = useRef(0), retries = useRef(0), moved = useRef(Date.now()), forceTranscode = useRef(false), mkvAllowed = useRef(true), mkvDirect = useRef(false), cues = useRef<Cue[]>([]), prefTimer = useRef<ReturnType<typeof setTimeout> | null>(null), bitmapTimer = useRef<ReturnType<typeof setTimeout> | null>(null), rateRef = useRef(1);
  const player = useVideoPlayer(null, p => {
    p.timeUpdateEventInterval = .25;
    p.keepScreenOnWhilePlaying = true;
    p.staysActiveInBackground = false;
    p.bufferOptions = { preferredForwardBufferDuration: 60, minBufferForPlayback: 2, maxBufferBytes: 64 * 1024 * 1024, waitsToMinimizeStalling: true };
    p.volume = Math.min(1, volume);
  });
  const [markers, setMarkers] = useState(data.markers?.[item.id] || []);
  const [diagnostics, setDiagnostics] = useState<typeof savedPlayback | null>(null);
  const markersRef = useRef(markers), seekRef = useRef<(value: number, automatic: boolean) => void>(() => {}), autoSkip = useRef<ReturnType<typeof createAutoSkip> | null>(null), backgroundRef = useRef(background);
  autoSkip.current ??= createAutoSkip();
  markersRef.current = markers; backgroundRef.current = background;
  const [settings, setSettings] = useState<Preferences>(data.preferences), settingsRef = useRef(settings);
  useEffect(() => { setBoost(player, muted ? 0 : volume * 100); }, [player, volume, muted]);
  useEffect(() => releaseBoost, [player]);
  // Background audio keeps the decoder alive with the screen off and shows a media notification. Both need the expo-video plugin option.
  useEffect(() => { player.staysActiveInBackground = background; player.showNowPlayingNotification = background; }, [player, background]);
  const applyMarkers = (next: typeof markers) => { markersRef.current = next; setMarkers(next); };
  const online = !offline && !savedCopy;
  const scan = useSeasonScan(base, item, data.user.id, !online, applyMarkers);
  const { persist, markWatched } = usePlaybackProgress({
    base, item, data: dataRef, at, info: infoRef, markers: markersRef, sampled: sampledPlayback, offline: offlineRef,
    onRecoveryError: () => { if (mounted.current) setError('Could not save playback recovery on this device. Check available storage.'); },
  });
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((message: string, ms = 5000) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(plainNotice(message));
    noticeTimer.current = setTimeout(() => { if (mounted.current) setNotice(''); }, ms);
  }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);
  // A download may have finished after playback was opened. A copy without the chosen tracks is used only when the
  // server cannot be reached, with a notice.
  const trySavedCopy = useCallback(async (run: number, unreachable = false) => {
    if (savedCopy) return false;
    const copy = await savedTitle(base, dataRef.current.user, item.id).catch(() => undefined);
    if (!mounted.current || run !== generation.current) return true;
    if (!copy) return false;
    const full = infoRef.current, { preferences } = dataRef.current;
    const serves = !full || savedServes(copy.info, full, choiceFor(preferences, trackKey(item), item.id), preferences);
    if (!serves && !unreachable) return false;
    setSavedCopy(copy);
    if (!serves) {
      showNotice('The server can’t be reached, so the saved copy is playing. Its audio or subtitles differ from your choice.', 8000);
    }
    return true;
  }, [base, item.id, savedCopy, showNotice]);
  const flushPreferences = useCallback(() => {
    prefTimer.current = null;
    const changes = prefChanges.current;
    prefChanges.current = {};
    if (!offline && Object.keys(changes).length) void updateWatchOptions(base, dataRef.current, { preferences: { tracks: { [trackKey(item)]: changes } } }).catch(() => {});
  }, [base, item, offline]);
  const keepPreload = useRef(false);
  const reportsActivity = !offline && !savedCopy;
  const reportsActivityRef = useRef(reportsActivity);
  reportsActivityRef.current = reportsActivity;
  const reportActivity = useCallback((playing: boolean, buffering = false) => {
    if (reportsActivityRef.current) void playbackState(base, session, playing, buffering).catch(() => {});
  }, [base, session]);
  const pictureInPicture = useMemo(() => createPictureInPictureLifecycle(
    (leaving = false) => { void persist(false, false, leaving).catch(() => {}); },
    () => { intent.current = false; player.pause(); reportActivity(false); },
  ), [persist, player, reportActivity]);
  const allowPiP = !!supportsPiP && !!info?.video;
  const autoPiP = allowPiP && Number(Platform.Version) >= 31 && playing && !busy && !error;
  const autoPiPRef = useRef(autoPiP); autoPiPRef.current = autoPiP;
  const remember = (patch: TrackPreference) => {
    const preferences = dataRef.current.preferences, key = trackKey(item);
    preferences.tracks = mergePreferences(preferences, { tracks: { [key]: patch } }).tracks;
    // The saved library has it at once; the server gets it after the pause.
    void rememberPreferences(base, dataRef.current.user, { tracks: { [key]: patch } }).catch(() => {});
    if (offline) return;
    const added = { ...prefChanges.current.added, ...patch.added };
    Object.assign(prefChanges.current, patch, Object.keys(added).length ? { added } : {});
    if (prefTimer.current) clearTimeout(prefTimer.current);
    prefTimer.current = setTimeout(flushPreferences, 400);
  };
  const choice = (track?: Track) => track ? { language: track.language, title: track.title, codec: track.codec, ...(track.channels ? { channels: track.channels } : {}) } : null;
  const loadText = useCallback(async (index: number | null) => {
    const run = ++subtitleRun.current; cues.current = []; setCaption('');
    if (index === null || infoRef.current?.embedded.find(t => t.index === index)?.bitmap) return;
    if (savedCopy) { const parsed = parseVtt(await savedCaption(savedCopy, index)); if (mounted.current && run === subtitleRun.current) cues.current = parsed; return; }
    const headers = await mediaHeaders(base), route = subtitleRouteKey(index);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${base}/api/items/${encodeURIComponent(item.id)}/subtitles/${route}`, { headers, signal: controller.signal });
      if (!response.ok) throw Error('Could not load the selected subtitles.');
      const parsed = parseVtt(await response.text());
      if (mounted.current && run === subtitleRun.current) cues.current = parsed;
    } finally { clearTimeout(timer); }
  }, [base, item.id, savedCopy]);
  const load = useCallback(async (position: number, shouldPlay = intent.current) => {
    const details = infoRef.current; if (!details) return;
    playbackStart.current = null;
    let mkvOnly = false;
    const run = ++generation.current; replacing.current = true; sourceReady.current = false; advanced.current = false; intent.current = shouldPlay; at.current = position; setPosition(position); setCaption(''); setBusy(true); setError(''); moved.current = Date.now();
    player.pause();
    if (!disk.current) { cancelDownload.current?.(); cancelDownload.current = null; }
    try {
      const headers = savedCopy ? undefined : await mediaHeaders(base);
      const { audio, delay: subtitleDelay, audioDelay } = choices.current;
      const stream = savedCopy ? null : streamSource({ base, item, info: details, position, choice: choices.current, session,
        platform: Platform.OS, mkv: mkvAllowed.current, force: forceTranscode.current });
      const { source, burn, quality, compatible } = stream ?? { source: { path: '', start: position, offset: 0 }, burn: null, quality: 'original', compatible: details };
      if (!mounted.current || run !== generation.current) return;
      const diskCopy = disk.current;
      const local = savedCopy ? { uri: savedCopy.uri, offset: 0, diagnostics: savedPlayback } : diskCopy && position >= diskCopy.offset && diskCopy.audio === audio && diskCopy.burn === burn && diskCopy.delay === subtitleDelay && diskCopy.audioDelay === audioDelay && diskCopy.quality === quality ? diskCopy : null;
      const sourceDirect = source.path.split('?')[0].endsWith('/direct');
      const description = local?.diagnostics ?? describePlayback(details, { direct: sourceDirect, audio, burn, offset: source.offset, quality, audioDelay, toneMap: details.hdrToneMap, force: compatible !== details && (details.directPlay || !!details.mkvDirect) });
      // An MKV played as stored: only ExoPlayer decides whether it can decode it, so a failure falls back to the transcode below.
      mkvOnly = sourceDirect && !local && !details.directPlay;
      const start = local ? position - local.offset : source.start;
      if (!local) { cancelDownload.current?.(); cancelDownload.current = null; disk.current = null; }
      // Native source replacements cannot be cancelled. Let an in-flight one
      // finish, then apply only the latest requested source and its timeline.
      const apply = replacement.current.catch(() => {}).then(async () => {
        if (!mounted.current || run !== generation.current) return;
        offset.current = local ? local.offset : source.offset; direct.current = !!local || sourceDirect; localSource.current = !!local; mkvDirect.current = mkvOnly;
        setDiagnostics(description);
        await player.replaceAsync({ uri: local?.uri || base + source.path, headers: local ? undefined : headers, contentType: 'progressive', metadata: { title: item.title, artist: item.group } });
        // The app draws subtitles itself; ExoPlayer would also show a default-flagged track inside the MKV.
        if (mkvOnly) player.subtitleTrack = null;
        if (!mounted.current || run !== generation.current) return;
        pendingStart.current = { time: start, since: Date.now() };
        player.currentTime = start; player.playbackRate = rateRef.current; replacing.current = false; sourceReady.current = true;
        if (intent.current && (AppState.currentState === 'active' || pictureInPicture.isFloating() || backgroundRef.current)) player.play(); else { player.pause(); setBusy(false); }
      });
      replacement.current = apply;
      await apply;
      if (!mounted.current || run !== generation.current) return;
      if (!local && headers && source.path.includes('/transcode?')) cancelDownload.current = downloadPlayback(base + source.path, headers, file => {
        if (!mounted.current || run !== generation.current) return;
        const saved = { uri: file, offset: source.offset, audio, burn, delay: subtitleDelay, quality, audioDelay, diagnostics: description };
        disk.current = saved; setBuffered(details.duration);
        // Keep the current decoder running. Use the completed copy on the next
        // seek/retry instead of interrupting playback when a download finishes.
      });
    } catch (e) {
      if (mkvOnly && !forceTranscode.current && mounted.current && run === generation.current) { forceTranscode.current = true; void load(position, intent.current); return; }
      if (mounted.current && run === generation.current && !await trySavedCopy(run, true)) {
        replacing.current = false; setBusy(false); setError(e instanceof Error ? e.message : 'Could not play this file.');
      }
    }
  }, [base, item.id, player, savedCopy, session, trySavedCopy, pictureInPicture]);
  const recover = useCallback(async () => {
    if (!mounted.current || !intent.current || recovering.current) return;
    recovering.current = true;
    try {
      if (await trySavedCopy(generation.current) || !intent.current) return;
      if (retries.current++ >= 2) {
        if (await trySavedCopy(generation.current, true)) return;
        setBusy(false); setError(savedCopy ? 'Could not play the saved file.' : 'The media service stopped responding. Check the connection, then try again.'); return;
      }
      if (player.status === 'error') { forceTranscode.current = true; disk.current = null; cancelDownload.current?.(); cancelDownload.current = null; }
      await load(at.current, true);
    } finally { recovering.current = false; }
  }, [load, player, savedCopy, trySavedCopy]);
  useEffect(() => {
    mounted.current = true;
    const run = generation.current;
    void (async () => {
      try {
        const details = savedCopy ? { ...savedCopy.info, duration: savedDuration(item, savedCopy) } : await inspect(base, item.id); if (!mounted.current || run !== generation.current) return;
        const stream = legacy ? { quality: 'original', mkv: false } : await loadStreamSettings(); const startQuality = stream.quality; mkvAllowed.current = stream.mkv; if (!mounted.current || run !== generation.current) return;
        choices.current.quality = startQuality; setQualityValue(startQuality);
        infoRef.current = details; setInfo(details);
        const preferences = dataRef.current.preferences;
        const { audio: a, subtitle: sub } = initialTracks({ audio: details.audio, subtitles: subtitleTracks(details) }, choiceFor(preferences, trackKey(item), item.id), preferences);
        choices.current = { ...choices.current, audio: a, subtitle: sub }; setAudio(a); setSubtitle(sub);
        await loadText(sub).catch(e => { if (mounted.current) setError(e.message); });
        if (mounted.current && run === generation.current) await load(details.duration > 0 ? Math.min(at.current, Math.max(0, details.duration - .1)) : at.current, intent.current);
      } catch (e) {
        if (mounted.current && run === generation.current && !await trySavedCopy(run, true)) {
          setBusy(false); setError(e instanceof Error ? e.message : 'Could not read this file.');
        }
      }
    })();
    return () => {
      mounted.current = false; generation.current++; subtitleRun.current++;
      cancelDownload.current?.(); cancelDownload.current = null; disk.current = null;
      if (bitmapTimer.current) clearTimeout(bitmapTimer.current);
      if (prefTimer.current) { clearTimeout(prefTimer.current); flushPreferences(); }
      void persist().catch(() => {});
    };
  }, [base, item.id, load, loadText, persist, flushPreferences, savedCopy, trySavedCopy, attempt]);
  useEffect(() => () => { void persistRef.current(false, false, true).catch(() => {}); }, []);
  useEffect(() => {
    if (reportsActivity) return () => { void stopPlayback(base, session, keepPreload.current).catch(() => {}); };
  }, [base, reportsActivity, session]);
  useEffect(() => {
    const sample = (currentTime: number) => {
      if (replacing.current) return;
      // Keep the requested position until that seek has actually landed.
      if (pendingStart.current !== null) {
        if (!seekSettled(pendingStart.current, currentTime, player.playing, rateRef.current)) return;
        pendingStart.current = null;
      }
      const next = Math.min(infoRef.current?.duration || Infinity, offset.current + currentTime);
      if (sourceReady.current && currentTime > .1) advanced.current = true;
      if (sourceReady.current && player.playing) {
        playbackStart.current ??= currentTime;
        if (currentTime > playbackStart.current + .03) sampledPlayback.current = true;
      } else playbackStart.current = null;
      if (Math.abs(next - at.current) > .05) moved.current = Date.now();
      if (settingsRef.current.autoSkip === true && sourceReady.current && player.playing) {
        const skipTo = autoSkip.current?.target(markersRef.current, next, infoRef.current?.duration || 0);
        if (skipTo != null) { seekRef.current(skipTo, true); return; }
      }
      at.current = next; setPosition(next); setBuffered(disk.current ? infoRef.current?.duration || 0 : offset.current + Math.max(0, player.bufferedPosition));
      const subtitleTime = next - choices.current.delay;
      setCaption(cues.current.filter(cue => cue.start <= subtitleTime && cue.end > subtitleTime).map(cue => cue.text).join('\n'));
      void persist(true).catch(() => {});
    };
    // An event can still be queued from before a seek or source replacement.
    // Read the live native clock so old payloads cannot rewind subtitles/progress.
    const time = player.addListener('timeUpdate', () => sample(player.currentTime));
    const checkpoint = setInterval(() => { if (sourceReady.current && player.playing) sample(player.currentTime); }, PROGRESS_INTERVAL_MS);
    const status = player.addListener('statusChange', event => {
      setBusy(event.status === 'loading');
      if (event.status === 'loading' && intent.current && (AppState.currentState === 'active' || pictureInPicture.isFloating() || backgroundRef.current)) reportActivity(true, true);
      if (event.status === 'readyToPlay') {
        setError(''); moved.current = Date.now();
        // An MKV without Cues ignores seeks and starts at 0 silently; fall back to the transcode once.
        if (mkvDirect.current && !replacing.current && !forceTranscode.current && pendingStart.current && pendingStart.current.time > 5 && player.currentTime < 1) {
          forceTranscode.current = true;
          void load(at.current, intent.current);
        }
      }
      if (event.status === 'error' && !replacing.current) recover();
    });
    // Without a pinned track ExoPlayer may start the loudest audio track of an MKV, not the one the app shows and reports.
    // A saved copy holds its kept audio tracks in the order its info lists them, so the one in use is pinned by position.
    const audioTracks = player.addListener('availableAudioTracksChange', ({ availableAudioTracks: tracks }) => {
      const kept = infoRef.current?.audio;
      if (tracks.length < 2 || tracks.length !== kept?.length || !(mkvDirect.current || localSource.current)) return;
      const wanted = tracks[mkvDirect.current ? 0 : Math.max(0, kept.findIndex(t => t.index === choices.current.audio))];
      if (player.audioTrack?.id !== wanted.id) player.audioTrack = wanted;
    });
    const playing = player.addListener('playingChange', event => {
      if (!event.isPlaying) playbackStart.current = null;
      setPlaying(event.isPlaying);
      const active = AppState.currentState === 'active' || pictureInPicture.isFloating() || backgroundRef.current;
      const buffering = active && intent.current && !event.isPlaying && player.status === 'loading';
      reportActivity((active && event.isPlaying) || buffering, buffering);
    });
    // A saved copy of a file the library no longer has runs as long as it measures.
    const loaded = player.addListener('sourceLoad', event => {
      if (!savedCopy || !infoRef.current) return;
      const duration = savedDuration(item, savedCopy, event.duration);
      if (duration !== infoRef.current.duration) { infoRef.current = { ...infoRef.current, duration }; setInfo(infoRef.current); }
    });
    const end = player.addListener('playToEnd', () => {
      // A player constructed with a null source can emit end before inspect /
      // replaceAsync finishes. It must never navigate away or mark a movie watched.
      if (!sourceReady.current || replacing.current || pendingStart.current !== null || !advanced.current || !infoRef.current) return;
      const duration = infoRef.current.duration;
      if (!reachedPlaybackEnd(Math.max(at.current, offset.current + player.currentTime), duration)) { recover(); return; }
      intent.current = false; at.current = duration || at.current; reportActivity(false);
      void persist(false, false, true).catch(() => {}).then(() => endRef.current());
    });
    const appState = AppState.addEventListener('change', state => {
      if (state !== 'active' && backgroundRef.current) void persist().catch(() => {});
      pictureInPicture.appState(state === 'active' || backgroundRef.current, autoPiPRef.current);
    });
    const timer = setInterval(() => { if ((AppState.currentState === 'active' || pictureInPicture.isFloating() || backgroundRef.current) && intent.current && (player.playing || player.status === 'loading') && Date.now() - moved.current > 25000) { moved.current = Date.now(); recover(); } }, 2000);
    const heartbeat = setInterval(() => {
      const buffering = player.status === 'loading';
      // A paused player still holds its prepared stream, so it keeps renewing the lease.
      if ((AppState.currentState === 'active' || pictureInPicture.isFloating() || backgroundRef.current) && intent.current && (player.playing || buffering)) reportActivity(true, buffering);
      else reportActivity(false);
    }, 20000);
    return () => { clearInterval(heartbeat); clearInterval(checkpoint); time.remove(); loaded.remove(); status.remove(); audioTracks.remove(); playing.remove(); end.remove(); appState.remove(); pictureInPicture.dispose(); clearInterval(timer); };
  }, [player, persist, recover, load, pictureInPicture, reportActivity, savedCopy, item]);
  const seek = useCallback((value: number, automatic = false) => {
    const duration = infoRef.current?.duration || 0; if (!duration) return;
    playbackStart.current = null;
    const target = Math.max(0, Math.min(duration - .1, value));
    if (!automatic) autoSkip.current?.seek(target);
    at.current = target; setPosition(target); setCaption(''); moved.current = Date.now();
    if (direct.current && !replacing.current && (!disk.current || localSource.current) && target >= offset.current) { pendingStart.current = { time: target - offset.current, since: Date.now() }; player.currentTime = target - offset.current; }
    else void load(target, intent.current);
    void persist().catch(() => {});
  }, [player, load, persist]);
  seekRef.current = seek;
  const setPlaybackPlaying = (shouldPlay: boolean) => { intent.current = shouldPlay; setPlaying(shouldPlay); moved.current = Date.now(); if (shouldPlay && !replacing.current) player.play(); else { player.pause(); void persist().catch(() => {}); } };
  const toggle = () => setPlaybackPlaying(replacing.current ? !intent.current : !player.playing);
  const chooseAudio = (index: number) => {
    choices.current.audio = index; setAudio(index); remember({ audio: choice(infoRef.current?.audio.find(t => t.index === index)) });
    // A saved copy already holds every track it offers: switch in place instead of reloading the file.
    const kept = infoRef.current?.audio, tracks = player.availableAudioTracks;
    if (localSource.current && !replacing.current && kept && tracks.length > 1 && tracks.length === kept.length) { player.audioTrack = tracks[Math.max(0, kept.findIndex(t => t.index === index))]; return; }
    void load(at.current);
  };
  // `added`: the track was just added to this film or episode, which leaves the show's own choice as it is.
  const chooseSubtitle = (index: number | null, added = false) => {
    const previousBurn = infoRef.current?.embedded.find(t => t.index === choices.current.subtitle && t.bitmap)?.index ?? null;
    choices.current.subtitle = index; setSubtitle(index);
    const track = infoRef.current && subtitleTracks(infoRef.current).find(t => t.index === index);
    if (!added) remember({ subtitle: choice(track ?? undefined), off: index === null, ...pickedPatch(item.id, track) });
    else if (track) remember(addedPatch(item.id, track));
    const nextBurn = infoRef.current?.embedded.find(t => t.index === index && t.bitmap)?.index ?? null;
    const text = loadText(index);
    if (previousBurn !== nextBurn) void load(at.current);
    return text;
  };
  const setDelay = (value: number) => {
    const next = Math.max(-60, Math.min(60, Math.round(value * 10) / 10)); choices.current.delay = next; setDelayValue(next); remember({ delay: next });
    if (infoRef.current?.embedded.find(t => t.index === choices.current.subtitle)?.bitmap) { if (bitmapTimer.current) clearTimeout(bitmapTimer.current); bitmapTimer.current = setTimeout(() => void load(at.current), 400); }
  };
  // The sound offset is applied by the server's transcode, so a change reloads the stream (debounced while the buttons are tapped).
  const setAudioDelay = (value: number) => {
    const next = Math.max(-10, Math.min(10, Math.round(value * 10) / 10)); choices.current.audioDelay = next; setAudioDelayValue(next); remember({ audioDelay: next });
    if (bitmapTimer.current) clearTimeout(bitmapTimer.current); bitmapTimer.current = setTimeout(() => void load(at.current), 400);
  };
  // Re-check the current network so a mid-playback handoff to mobile data never overwrites the Wi-Fi quality.
  const chooseQuality = (id: string) => {
    if (id === choices.current.quality) return;
    choices.current.quality = id; setQualityValue(id);
    void onMeteredNetwork().then(metered => { if (!metered && choices.current.quality === id) void saveQuality(id); }).catch(() => {});
    void load(at.current);
  };
  const setVolume = (value: number) => { const next = clampVolume(value, maxVolume); player.volume = Math.min(1, next); player.muted = false; setMuted(false); setVolumeValue(next); return next; };
  const toggleMute = () => { player.muted = !player.muted; setMuted(player.muted); };
  /** `choose: false` only lists what was added, for a sheet closed before it arrived. */
  const reloadSubtitles = async (index: number, choose = true) => {
    // A saved copy offers only what is on the phone, so its own list is read again.
    const kept = savedCopy && await savedTitle(base, data.user, item.id);
    if (savedCopy && kept) Object.assign(savedCopy, { info: kept.info, text: kept.text });
    const details = savedCopy ? { ...savedCopy.info, duration: savedDuration(item, savedCopy) } : await inspect(base, item.id);
    if (!mounted.current) return;
    infoRef.current = details;
    setInfo(details);
    if (choose) await chooseSubtitle(index, true);
    if (mounted.current) showNotice(choose ? 'Subtitles saved.' : 'Subtitles added.');
  };
  const setSpeed = (next: number) => { rateRef.current = next; player.playbackRate = next; setRate(next); };
  const writePreference = usePlaybackPreferenceWrites(base, dataRef, offlineRef);
  const setPreference = (patch: Partial<Preferences>) => {
    settingsRef.current = { ...settingsRef.current, ...patch };
    setSettings(settingsRef.current);
    writePreference(patch);
  };
  return { player, session, keepPreload, info, notice, showNotice, reloadSubtitles, scan, online, markWatched, diagnostics, markers, applyMarkers, settings, setPreference, busy, error, playing: replacing.current && !error ? intent.current : playing, position, buffered, caption, audio, subtitle, delay, audioDelay, muted, toggleMute, volume, maxVolume, setVolume, rate, quality, qualities: savedCopy || legacy ? [] : titleQualities(info?.video, quality), chooseQuality, persist, toggle, setPlaybackPlaying, seek, chooseAudio, chooseSubtitle, setDelay, setAudioDelay: savedCopy || legacy ? undefined : setAudioDelay, setSpeed, allowPiP, autoPiP, pictureInPicture, retry: () => { retries.current = 0; intent.current = true; if (infoRef.current) void load(at.current, true); else { setError(''); setBusy(true); setAttempt(value => value + 1); } } };
}
