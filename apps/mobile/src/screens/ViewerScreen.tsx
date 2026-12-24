import { browseIdentity } from '../lib/browse-identity';
import { titleAfterPlayer } from '../lib/player-exit';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, AppState, BackHandler, Keyboard, Platform, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dismissalScope, showIndex } from '../lib/offline-view';
import { createEditionPicks } from '../../../../packages/core/client/edition-picks.js';
import { accountChanged, changeProgress, changeProgressMany, inspect, legacyServer, library, mediaHeaders, request, resolveTitle, ServerError, syncDismissal, updateWatchOptions, type DiscoverPick, type Item, type Library, type MnemoStatus, type MovieRequest, type RequestDraft, type TrackDefaults, type TrackPreference } from '../lib/server';
import { onPendingLink, takePendingLink } from '../lib/pending-link';
import type { TitleLink } from '../lib/mnemo';
import { WatchPage } from '../components/WatchPage';
import { whatToWatchAvailable } from '../lib/watch-session';
import type { RateProps } from '../components/TitleLinks';
import { cachedLibrary, progressRecovery, recoveryScope, rememberPreferences, rememberProgress } from '../lib/storage';
import { savesNeedingAttention } from '../lib/offline-storage';
import { chosenEdition, continueItems, editionKey, editionServer, episodeEditionServer, editionsOf, episodeWatched, groupLibrary, rememberEdition, metadataFor, nameFor, savedServes, titleKey, trackKey, choiceFor } from '../../../../packages/core/client/library';
import { failure, plainNotice } from '../lib/network-errors';
import { episodeKey, episodeWatcher, includeEpisodeEditions, markedProgress, normalizeProgress, playedLength, seasonOf } from '../../../../packages/core/client/watch-progress.js';
import { nextEpisode } from '../../../../packages/core/client/up-next.js';
import { multiAudioServer } from '../../../../packages/core/client/offline-rules.js';
import { applyDismissals } from '../../../../packages/core/client/recovery';
import { colors, dock, dockBottom, setSceneOverride, themed } from '../theme';
import { Pill, Row, Sheet, styles as t } from '../components/Matro';
import { BackContext } from '../components/BackRow';
import { pageLabel } from '../lib/page-labels';
import { mergePreferences } from '../../../../packages/core/client/track-preferences.js';
import { BottomFade, Dock, Grain, OfflinePill, Toast, TopFade, useKeyboardOpen, useNotice, type DockTab } from '../components/Shell';
import { Backdrop, GlassScope } from '../components/Glass';
import { plural } from '../lib/text';
import { createRequestTeller } from '../lib/request-notice';
import { uploadSession } from '../lib/upload-session';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addSubtitle, dropUnlisted, subtitleQueue } from '../lib/subtitle-uploads';
import { supportsFindSubtitles } from '../lib/find-subtitles';
import { SAVED_COPY, savingMany, savingOne } from '../../../../packages/core/client/offline-copy.js';
import { confirmUnwatched } from '../lib/confirm';
import NativePlayer, { type RemotePlayer } from './NativePlayer';
import TitleScreen from './TitleScreen';
import DownloadsScreen from './DownloadsScreen';
import { RemoteDevices } from '../components/RemoteDevices';
import { isAndroidTv } from '../components/TvFocus';
import { createRemote, type RemoteCommand, type RemotePlayback, type RemoteState } from '../../../../packages/core/client/remote';
import FoldersScreen from './FoldersScreen';
import OfflineScreen from './OfflineScreen';
import { ACCOUNT_COPY } from '../../../../packages/core/client/offline-copy.js';
import OfflineChoices from './OfflineChoices';
import MovieRequestsScreen from './MovieRequestsScreen';
import HistoryScreen from './HistoryScreen';
import ServerPage from './ServerPage';
import SettingsScreen from './SettingsScreen';
import { PasswordPage, PeoplePage, SubtitlesPage } from './SettingsPages';
import { HomeView, LibraryChips } from './LibraryScreens';
import { LibrarySkeleton } from '../components/LibrarySkeleton';
import { BrowseView } from './BrowseScreen';
import { SearchView, focusSearch } from './SearchScreen';
import { useMovieRequestAlerts } from '../lib/movie-request-alerts';
import { loadSmart, reconcileSmart, saveSmart } from '../lib/smart-offline';
import { NO_SMART, type SmartRule, type SmartSettings } from '../../../../packages/core/client/smart-plan.js';
import { activeDownloads, isSaved, offlineLibrary, removeOffline, resumeInterrupted, retryInterrupted, savedTitle, savedTitles, saveOffline, saveOfflineBatch, watchOffline, type SavedMedia } from '../lib/offline';

type Props = { base: string; onSignedOut: () => void; onChangeServer: () => void; onSwitchServer: (base: string) => Promise<void> };
type Nav = { tab: string; folder: string | null };
const friendly = (message: string) => /timed out/i.test(message) ? 'Can’t reach your server right now.' : plainNotice(message);
type RemoteStart = { run: number; confirm: (ok: boolean) => void };
const editionPicks = createEditionPicks();
export default function ViewerScreen({ base, onSignedOut, onChangeServer, onSwitchServer }: Props) {
  const [data, setData] = useState<(Library & { catalogIds?: string[]; catalog?: Item[] }) | null>(null), [headers, setHeaders] = useState<Record<string, string>>({});
  const dataRef = useRef(data); dataRef.current = data; const [error, setError] = useState('');
  // Dock tabs and chips replace each other; screens opened from them (Downloads, a folder) push onto `trail` so Back returns.
  const [nav, setNav] = useState<Nav>({ tab: 'home', folder: null }), [trail, setTrail] = useState<Nav[]>([]), { tab, folder } = nav;
  const { notice, show: notify, dismiss } = useNotice(), keyboard = useKeyboardOpen();
  const [requestSearch, setRequestSearch] = useState<MovieRequest | null>(null), [requestDraft, setRequestDraft] = useState<RequestDraft | null>(null);
  const [openSeason, setOpenSeason] = useState<number | undefined>(), [watchOpen, setWatchOpen] = useState(false), [linkChoices, setLinkChoices] = useState<{ groups: Item[][]; season?: number } | null>(null), [linkTick, setLinkTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null), [playing, setPlaying] = useState<{ item: Item; start?: number; saved?: SavedMedia; remoteStart?: RemoteStart } | null>(null);
  const [offline, setOffline] = useState(false), playRun = useRef(0);
  const [offlineChoices, setOfflineChoices] = useState<{ items: Item[]; wanted: Item[] } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const revision = useRef<string | undefined>(undefined), loading = useRef(false);
  const alerts = useMovieRequestAlerts(base, !offline && data?.movieRequestPushEnabled === true, data?.user.role === 'admin');
  const [remoteSheet, setRemoteSheet] = useState<{ item?: Item } | null>(null);
  const remoteSheetOpen = useRef(false); remoteSheetOpen.current = !!remoteSheet;
  const [remoteState, setRemoteState] = useState<RemoteState>({ enabled: false, devices: [], error: '' });
  const remotePlayer = useRef<RemotePlayer | null>(null), receiveRemote = useRef<(command: RemoteCommand) => Promise<void>>(async () => {});
  const registerRemote = useCallback((player: RemotePlayer | null) => { remotePlayer.current = player; }, []);
  const remote = useMemo(() => Platform.OS === 'android' ? createRemote({
    post: (path, body, timeout) => request(base, path, { method: 'POST', body, accountId: dataRef.current?.user.id }, timeout),
    playback: () => remotePlayer.current?.playback() || null,
    receive: command => receiveRemote.current(command),
    changed: state => { if (remoteSheetOpen.current) setRemoteState(state); },
  }) : null, [base]);
  useEffect(() => {
    if (!remote) return;
    const active = (state: string | null) => remote.setActive(!offline && state === 'active');
    active(AppState.currentState);
    const subscription = AppState.addEventListener('change', active);
    return () => { subscription.remove(); remote.setActive(false); };
  }, [offline, remote]);
  const openedAlerts = useRef(0), kept = useRef<React.ReactNode>(null);
  const insets = useSafeAreaInsets();
  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    const accountId = dataRef.current?.user.id;
    setRefreshing(true); setError('');
    try {
      const next = await library(base, accountId), auth = await mediaHeaders(base);
      revision.current = next.catalogRevision;
      setData({ ...next, progress: normalizeProgress(next.progress) }); setHeaders(auth); setOffline(false);
    }
    catch (e) {
      if (accountChanged(e) || e instanceof ServerError && e.status === 403) { onSignedOut(); return; }
      const cached = await offlineLibrary(base).catch(() => null);
      if (cached && (accountId === undefined || cached.user.id === accountId)) { setData({ ...cached, progress: normalizeProgress(cached.progress) }); setHeaders({}); setOffline(true); }
      else setError(failure(e, 'Could not load the library.'));
    }
    finally { loading.current = false; setRefreshing(false); }
  }, [base, onSignedOut]);
  useEffect(() => { revision.current = undefined; void load(); }, [load]);
  useEffect(() => {
    let closed = false, checking = false;
    const check = async () => {
      const before = revision.current;
      if (closed || checking || AppState.currentState !== 'active' || (!offline && !before)) return;
      checking = true;
      try {
        if (offline) {
          const status = await request(base, '/api/status', {}, 4000);
          if (closed || typeof status?.setup !== 'boolean') return;
          if (status.user) await load();
          else onSignedOut();
          return;
        }
        const user = dataRef.current?.user;
        if (!user) return;
        const { catalogRevision, scanStatus, requestUpdates } = await request(base, '/api/library/revision', { accountId: user.id });
        if (closed || revision.current !== before) return;
        void retryInterrupted(base, user)?.catch(() => {});
        flushUploads(user);
        // A request can be answered without the catalog changing.
        setData(current => current && JSON.stringify(current.requestUpdates) !== JSON.stringify(requestUpdates) ? { ...current, requestUpdates } : current);
        if (catalogRevision === before) {
          setData(current => current && JSON.stringify(current.scanStatus) !== JSON.stringify(scanStatus) ? { ...current, scanStatus } : current);
          return;
        }
        const next = await library(base, user.id);
        if (closed || revision.current !== before) return;
        revision.current = next.catalogRevision;
        setData(current => current && { ...current, items: next.items, folders: next.folders, metadata: next.metadata, scanner: next.scanner, scanStatus: next.scanStatus, requestUpdates: next.requestUpdates, catalogRevision: next.catalogRevision });
      } catch (error) {
        if (!closed && accountChanged(error)) onSignedOut();
      } finally { checking = false; }
    };
    const timer = setInterval(check, 5000);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void load(); });
    return () => { closed = true; clearInterval(timer); subscription.remove(); };
  }, [base, load, offline, onSignedOut]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (playing) return false;
      if (selected) { setSelected(null); return true; }
      if (back()) return true;
      if (folder || tab !== 'home') { jump('home'); return true; }
      return false;
    }); return () => sub.remove();
  }, [playing, selected, tab, folder, trail, load]);
  // Errors raised after the library is on screen (progress, saves) become a short toast instead of a stuck banner.
  useEffect(() => { if (error && data) { notify(friendly(error)); setError(''); } }, [error, data]);
  // shortcut: the episode editions follow the remembered choice and the progress at load; a later watch changes them on the next reload.
  const allGroups = useMemo(() => groupLibrary(data?.items || [], data && episodeEditionServer(data) ? data : undefined), [data?.items, data?.preferences.editions]);
  const folderGroups = useMemo(() => allGroups.filter(items => items[0].root === folder), [allGroups, folder]);
  const featured = useMemo(() => data ? [...allGroups].sort((a, b) => {
    const recent = (items: Item[]) => Math.max(0, ...items.map(i => data.progress[i.id]?.hidden ? 0 : data.progress[i.id]?.updated || 0));
    return recent(b) - recent(a) || (b[0].added || 0) - (a[0].added || 0);
  }) : [], [allGroups, data?.progress]);
  const continues = useMemo(() => data ? continueItems(data, allGroups) : [], [data, allGroups]);
  // Titles opened from the Saved tab show only the episodes that are on this device.
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set()), [savingIds, setSavingIds] = useState<Set<string>>(new Set()), [savedOnly, setSavedOnly] = useState(false), [saving, setSaving] = useState(0);
  const [unavailableIds, setUnavailableIds] = useState<Set<string>>(new Set()), [cappedIds, setCappedIds] = useState<Set<string>>(new Set());
  const offlineUser = data?.user;
  useEffect(() => {
    setSavedIds(new Set()); setCappedIds(new Set());
    setSaving(0);
    setOfflineChoices(null);
    if (!offlineUser) return;
    let run = 0;
    const refresh = () => {
      const current = ++run;
      void savedTitles(base, data.user).then(list => {
        if (current !== run) return;
        setSavedIds(new Set(list.filter(isSaved).map(record => record.id)));
        // Downloads that are running, waiting or paused: their pills read "Saving…".
        const jobs = activeDownloads(base, data.user);
        setSavingIds(new Set([...list.filter(record => !record.complete && !record.unreadable).map(record => record.id), ...jobs.map(job => job.id)]));
        setUnavailableIds(new Set(list.filter(record => record.unreadable).map(record => record.id)));
        // Smart downloads held back by the storage cap are still "saving", but the save dialog lets the viewer take them over.
        setCappedIds(new Set(list.filter(record => record.capped && !record.complete && !record.unreadable).map(record => record.id)));
        setSaving(savesNeedingAttention(list, jobs));
      }).catch(() => {});
    };
    refresh();
    const stop = watchOffline(refresh);
    return () => { run++; stop(); };
  }, [base, data?.user.id]);
  // "Keep the next episodes saved": settings per account, applied whenever the server's library arrives or something is watched.
  const user = data?.user;
  const smartScope = user ? recoveryScope(base, user) : null;
  const [loadedSmart, setLoadedSmart] = useState<{ scope: string; settings: SmartSettings } | null>(null);
  const [smartResult, setSmartResult] = useState<{ scope: string; capped: number } | null>(null);
  const smartReady = loadedSmart !== null && loadedSmart.scope === smartScope;
  const smart = smartReady ? loadedSmart.settings : NO_SMART;
  const capped = smartResult?.scope === smartScope ? smartResult?.capped ?? 0 : 0;
  useEffect(() => {
    setLoadedSmart(null);
    setSmartResult(null);
    const currentUser = dataRef.current?.user;
    if (!currentUser || !smartScope) return;
    let active = true;
    void loadSmart(base, currentUser).then(settings => {
      if (active) setLoadedSmart({ scope: smartScope, settings });
    });
    return () => { active = false; };
  }, [base, smartScope]);
  const watchedMarker = data ? JSON.stringify(Object.entries(data.progress).filter(([, entry]) => entry.completed).map(([key]) => key).sort()) : '';
  useEffect(() => {
    const current = dataRef.current;
    if (!current || !smartScope || offline || !Object.keys(smart.rules).length) { setSmartResult(null); return; }
    let active = true;
    void reconcileSmart(base, current, smart, () => active).then(result => {
      if (active) setSmartResult({ scope: smartScope, capped: result.capped });
    }).catch(() => {});
    return () => { active = false; };
  }, [base, smartScope, data?.items, watchedMarker, offline, smart]);
  const changeSmart = (next: SmartSettings) => {
    if (!user || !smartReady || !smartScope) return;
    setLoadedSmart({ scope: smartScope, settings: next });
    void saveSmart(base, user, next).catch(() => {});
  };
  const keepRule = (items: Item[], rule: SmartRule | null) => {
    const rules = { ...smart.rules }, key = titleKey(items[0]);
    if (rule) rules[key] = rule; else delete rules[key];
    changeSmart({ ...smart, rules });
  };
  const found = allGroups.find(items => titleKey(items[0]) === selected);
  // Saved view: only saved files exist, so the edition collapse and the resume choice are made among them.
  const savedData = savedOnly && data ? { ...data, items: data.items.filter(item => savedIds.has(item.id)) } : undefined;
  const detail = savedData ? groupLibrary(savedData.items, episodeEditionServer(savedData) ? savedData : undefined).find(items => titleKey(items[0]) === selected) : found;
  const art = { base, headers, offline };
  const [profileWriting, setProfileWriting] = useState(false), profileWrite = useRef(false);
  const changeProfile = async (preferences: { trackDefaults?: TrackDefaults; spoilerSafe?: boolean; nearEndMinutes?: number; tracks?: null }) => {
    if (!data || offline || profileWrite.current) return;
    profileWrite.current = true;
    setProfileWriting(true);
    try {
      await updateWatchOptions(base, data, { preferences });
      setData(latest => latest?.user.id === data.user.id ? { ...latest, preferences: mergePreferences(latest.preferences, preferences) } : latest);
      if (preferences.tracks === null) notify('Forgot remembered tracks. They will be picked up again as you watch.');
    } catch (error) {
      if (accountChanged(error)) onSignedOut();
      else notify('Could not save this setting. Check the connection.');
    } finally {
      profileWrite.current = false;
      setProfileWriting(false);
    }
  };
  // Tracks picked for a save, or a subtitle just added, become the title's choice.
  const rememberTracks = (key: string, patch: TrackPreference) => {
    if (!data) return;
    setData(latest => latest?.user.id === data.user.id ? { ...latest, preferences: mergePreferences(latest.preferences, { tracks: { [key]: patch } }) } : latest);
    if (offline) void rememberPreferences(base, data.user, { tracks: { [key]: patch } }).catch(() => {});
    else void updateWatchOptions(base, data, { preferences: { tracks: { [key]: patch } } }).catch(error => { if (accountChanged(error)) onSignedOut(); });
  };
  const updateProgress = async (item: Item, dismiss: boolean) => {
    if (!data) return;
    const checkpoint = data.progress[item.id], scope = recoveryScope(base, data.user);
    try {
      if (dismiss) {
        // The list shows one file per episode; the dismissal covers every edition that was watched.
        const siblings = includeEpisodeEditions(dismissalScope(data, item, allGroups.find(items => titleKey(items[0]) === titleKey(item)) || [item]), data.catalog ?? data.items);
        const operation = { id: item.id, at: siblings.reduce((at, sibling) => Math.max(at, data.progress[sibling.id]?.updated || 0), Date.now()) };
        await progressRecovery.dismiss(scope, operation);
        setData(latest => latest?.user.id === data.user.id ? { ...latest, progress: applyDismissals(siblings, latest.progress, { [item.id]: operation }) } : latest);
        if (!offline) {
          const resolved = normalizeProgress(await syncDismissal(base, data.user, operation));
          setData(latest => {
            if (latest?.user.id !== data.user.id) return latest;
            const patch = Object.fromEntries(Object.entries(resolved).filter(([id, entry]) => entry.updated >= (latest.progress[id]?.updated || 0)));
            return { ...latest, progress: { ...latest.progress, ...patch } };
          });
        }
        return;
      }
      if (item.episodeEditionGroup && episodeWatched(data, item)) { await markMany([item], false, true); return true; }
      if (offline) {
        const duration = playedLength(item, checkpoint) || (await savedTitle(base, data.user, item.id))?.info.duration || 0;
        const entry = { ...checkpoint, position: checkpoint?.position || 0, duration, completed: !checkpoint?.completed, manual: true, updated: Math.max(Date.now(), (checkpoint?.updated || 0) + 1) };
        await progressRecovery.write(scope, item.id, entry);
        setData(latest => latest?.user.id === data.user.id ? { ...latest, progress: { ...latest.progress, [item.id]: entry } } : latest);
        return;
      }
      const { progress } = await changeProgress(base, data.user.id, item.id, { completed: !checkpoint?.completed, checkpoint });
      const resolved = normalizeProgress(progress);
      setData(latest => latest?.user.id === data.user.id && latest.progress[item.id] === checkpoint ? { ...latest, progress: { ...latest.progress, ...resolved } } : latest);
      await rememberProgress(base, data.user, resolved);
      if (checkpoint) await progressRecovery.confirm(scope, { [item.id]: checkpoint }, resolved);
      return true;
    } catch (e) {
      if (accountChanged(e)) onSignedOut();
      else setError(failure(e, 'Could not save progress.'));
      return false;
    }
  };
  const removeContinue = (item: Item) => void updateProgress(item, true);
  const startPlayback = async (item: Item, start?: number) => {
    if (!data) return;
    const run = ++playRun.current;
    let saved = await savedTitle(base, data.user, item.id).catch(() => undefined);
    // Online, the saved copy only has the first audio track and text subtitles: stream when the chosen tracks need more.
    if (saved && !offline) {
      // A short deadline: when the server is slow to answer, the saved copy plays instead of waiting.
      const full = await inspect(base, item.id, undefined, 4000).catch(() => null);
      // What the server no longer lists leaves the saved copy before it plays.
      if (full) {
        await dropUnlisted(base, data.user, item.id, full).catch(() => {});
        saved = await savedTitle(base, data.user, item.id).catch(() => saved);
      }
      if (saved && full && !savedServes(saved.info, full, choiceFor(data.preferences, trackKey(item), item.id), data.preferences)) saved = undefined;
    }
    if (run !== playRun.current) return;
    if (offline && !saved) { setError('This title is not saved on this device.'); return; }
    setPlaying({ item, start, saved });
  };
  // The edition picked on purpose becomes the default for its title.
  const chooseEdition = (item: Item) => {
    const key = editionKey(item);
    if (!data || !key) return;
    const patch = rememberEdition(item), scoped = recoveryScope(base, data.user) + ':' + key;
    const token = editionPicks.start(scoped, dataRef.current?.preferences.editions?.[key]);
    setData(latest => latest?.user.id === data.user.id ? { ...latest, preferences: mergePreferences(latest.preferences, patch) } : latest);
    // Writes queue per account. A failure rolls back to the last value the server acknowledged, and only when no later pick is waiting.
    updateWatchOptions(base, data, { preferences: patch }).then(() => void editionPicks.settle(scoped, token, item.id), error => {
      if (accountChanged(error)) { editionPicks.settle(scoped, token, undefined); return onSignedOut(); }
      const { rollback, to } = editionPicks.settle(scoped, token, undefined);
      if (rollback) setData(latest => {
        if (latest?.user.id !== data.user.id) return latest;
        const { [key]: _, ...rest } = latest.preferences.editions ?? {};
        return { ...latest, preferences: { ...latest.preferences, editions: to ? { ...rest, [key]: to } : rest } };
      });
      notify('Could not save the edition. Check the connection.');
    });
  };
  const play = (item: Item, start?: number) => {
    if (!data) return;
    void startPlayback(item, start);
  };
  // Title-level Play (a title found by id): the edition the title plays, or its page when none is chosen yet. Exact files go through play().
  const playTitle = (item: Item) => {
    if (!data) return;
    const on = !offline && (item.kind === 'show' ? episodeEditionServer(data) : editionServer(data));
    const all = on && editionKey(item) ? editionsOf(data.items, item) : [];
    if (all.length < 2) return play(item);
    const choice = chosenEdition(all, data.preferences, data.progress);
    if (choice.ask) setSelected(titleKey(item)); else play(choice.item);
  };
  async function continueHere({ itemId, position }: Pick<RemotePlayback, 'itemId' | 'position'>) {
    const current = dataRef.current, item = current?.items.find(item => item.id === itemId);
    if (offline || !current || !item) throw new Error('That title is unavailable on this device.');
    const run = ++playRun.current;
    if (isAndroidTv) setSelected(null); // phones keep the open title under the player
    await new Promise<void>((resolve, reject) => {
      const confirm = (ok: boolean) => {
        clearTimeout(timer);
        if (ok && run === playRun.current) resolve();
        else reject(new Error('Could not start playback here.'));
      };
      // Leave time for command delivery and acknowledgement within the server's 60-second window.
      const timer = setTimeout(() => confirm(false), 55_000);
      setPlaying({ item, start: position, remoteStart: { run, confirm } });
    });
  }
  receiveRemote.current = async command => {
    if (command.action === 'start') {
      await continueHere(command);
      setRemoteSheet(null);
    } else {
      if (!remotePlayer.current) throw new Error('No title is playing on this device.');
      remotePlayer.current.receive(command);
    }
  };
  // Subtitle files picked offline go up as soon as the server answers again; ones left waiting are retried after later probes.
  const flushUploads = (user: Library['user']) => void uploadSession.retry.run(() => subtitleQueue(base, user).flush())
    .then(result => { if (result?.sent) notify(`${plural(result.sent, 'subtitle file')} uploaded.`); }).catch(() => {});
  // Signing out, switching server or account stops uploads started under the old session.
  useEffect(() => () => uploadSession.end(), [base, offlineUser?.id, offlineUser?.accountKey]);
  useEffect(() => {
    if (!offlineUser || offline) return;
    uploadSession.retry.reset();
    flushUploads(offlineUser);
  }, [base, offline, offlineUser?.id, offlineUser?.accountKey]);
  // An upload moves its choice from the temporary id to the server's in the saved library; the open one follows.
  useEffect(() => {
    if (!offlineUser) return;
    return subtitleQueue(base, offlineUser).onChange(() => void cachedLibrary(base).then(cached => {
      if (cached) setData(latest => latest?.user.id === cached.user.id ? { ...latest, preferences: { ...latest.preferences, tracks: cached.preferences.tracks } } : latest);
    }).catch(() => {}));
  }, [base, offlineUser?.id, offlineUser?.accountKey]);
  const saveName = (item: Item) => data && item.kind !== 'show' ? nameFor(data, item) : item.title;
  useEffect(() => {
    if (!offlineUser) return;
    const resume = () => void resumeInterrupted(base, offlineUser, { online: !offline }).catch(() => {});
    resume();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') resume(); });
    return () => subscription.remove();
  }, [base, offline, offlineUser]);
  const savedLink = { label: 'View', run: () => push('offline') };
  const teller = useMemo(() => data ? createRequestTeller(AsyncStorage, `matro:requests-told:${recoveryScope(base, data.user)}`) : null, [base, data?.user.id, data?.user.accountKey]);
  useEffect(() => {
    void teller?.(data?.requestUpdates).then(message => { if (message) notify(message, { label: 'View', run: () => push('movie-requests') }); }).catch(() => {});
  }, [teller, data?.requestUpdates]);
  const resumeSave = (item: Item) => {
    if (!data) return;
    if (offline) return notify(SAVED_COPY.reconnect);
    void saveOffline(base, data.user, item, saveName(item)).catch(error => notify(`Couldn’t save “${saveName(item)}”. ${friendly(error.message)}`));
    notify(savingOne(saveName(item)), savedLink);
  };
  // `list`: every file the dialog can offer; `wanted`: what starts ticked.
  const openOfflineChoices = (list: Item[], wanted = list) => {
    // A show's dialog also holds Smart Keep, so it opens even when every episode is saved; a film that is saved has nothing to choose.
    if (list[0].kind === 'show' || list.some(item => !savedIds.has(item.id))) setOfflineChoices({ items: list, wanted });
    else Alert.alert('Already saved', 'These titles are saved on this device.');
  };
  // Marks a season, a whole show or earlier episodes in one request (or one local change when offline).
  const markMany = async (list: Item[], done: boolean, confirmed = false) => {
    // Unmarking clears every edition of an episode; marking is complete as soon as one edition is.
    const pool = done || !dataRef.current ? list : includeEpisodeEditions(list, dataRef.current.items);
    if (!done && !confirmed && pool.some(item => dataRef.current?.progress[item.id]?.completed) && !await confirmUnwatched()) return;
    const current = dataRef.current, watched = current && episodeWatcher(current.catalog ?? current.items, current.progress);
    const todo = pool.filter(item => done ? !!watched && !watched(item) : !!current?.progress[item.id]?.completed);
    if (!current || !todo.length) return;
    try {
      const episodesOf = showIndex(current);
      const resolved = offline ? markedProgress(todo, current.progress, done, { episodesOf }) : normalizeProgress((await changeProgressMany(base, current.user.id, todo.map(item => item.id), done, legacyServer(current))).progress);
      setData(latest => {
        if (latest?.user.id !== current.user.id) return latest;
        const patch = Object.fromEntries(Object.entries(resolved).filter(([id, entry]) => entry.updated >= (latest.progress[id]?.updated || 0)));
        return { ...latest, progress: { ...latest.progress, ...patch } };
      });
      if (offline) {
        const scope = recoveryScope(base, current.user);
        await Promise.all(Object.entries(resolved).map(([id, entry]) => progressRecovery.write(scope, id, entry)));
      } else await rememberProgress(base, current.user, resolved);
    } catch (e) {
      if (accountChanged(e)) onSignedOut();
      else setError(failure(e, 'Could not save progress.'));
      return;
    }
    const count = new Set(todo.map(episodeKey)).size;
    notify(count === 1 ? (done ? 'Marked as watched.' : 'Marked as unwatched.') : `Marked ${plural(count, 'episode')} ${done ? 'watched' : 'unwatched'}.`);
  };
  const removeSaved = (list: Item[]) => Alert.alert('Remove from this device?', 'The saved files are deleted. They stay in your library on the server.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => void Promise.all(list.filter(item => savedIds.has(item.id)).map(item => removeOffline(base, data!.user, item.id))).then(() => { setSelected(null); setSavedOnly(false); }).catch(e => setError(failure(e))) },
  ]);
  const resetView = () => { setSavedOnly(false); setSelected(null); setRequestSearch(null); setRequestDraft(null); };
  const jump = (value: string) => { if (value === 'search' && tab === 'search') return focusSearch(); resetView(); setTrail([]); setNav({ tab: value, folder: null }); };
  const push = (value: string, next: string | null = null) => { resetView(); setTrail(list => [...list, nav]); setNav({ tab: value, folder: next }); };
  const back = () => { const previous = trail[trail.length - 1]; if (!previous) return false; resetView(); setTrail(list => list.slice(0, -1)); setNav(previous); return true; };
  // Library pages replace each other like the chips; everything else opens on top, with Back to where it came from.
  const go = (value: string) => ['home', 'movie', 'show'].includes(value) ? jump(value) : push(value);
  const backTo = trail.length ? { label: pageLabel(trail[trail.length - 1]), onBack: () => { back(); } } : null;
  useEffect(() => {
    if (playing || !alerts.supported || alerts.opened === openedAlerts.current) return;
    openedAlerts.current = alerts.opened;
    push('movie-requests');
  }, [alerts.opened, alerts.supported, playing]);
  useEffect(() => () => setSceneOverride(null), []);
  // A remote start can arrive mid-typing: the hidden search field would keep the keyboard over the player and take Back.
  useEffect(() => { if (playing) Keyboard.dismiss(); }, [!!playing]);
  setSceneOverride(playing && data ? 'dark' : null); // the player draws over video, dark in both themes
  const openDevices = remote && !offline && data && !legacyServer(data) ? (item?: Item) => { setRemoteState(remote.state()); setRemoteSheet({ item }); } : undefined;
  const remoteSheetItem = remoteSheet?.item;
  const remoteDialog = remote && data && !offline ? <RemoteDevices visible={!!remoteSheet} onClose={() => setRemoteSheet(null)} remote={remote} state={remoteState}
    continueHere={continueHere} title={id => { const item = data.items.find(item => item.id === id); return item && nameFor(data, item); }}
    outgoing={remoteSheetItem ? {
      label: 'Play on selected device',
      snapshot: () => ({ itemId: remoteSheetItem.id, position: data.progress[remoteSheetItem.id]?.completed ? 0 : data.progress[remoteSheetItem.id]?.position || 0 }),
    } : playing ? {
      label: 'Continue on selected device',
      snapshot: () => {
        const player = remotePlayer.current, playback = player?.playback();
        return player && playback ? { ...playback, pause: async () => { if (remotePlayer.current === player) await player.pause(); } } : null;
      },
    } : undefined} /> : null;
  // NativePlayer's back handler can hold an older closePlayer, so the open title is read through a ref.
  const selectedRef = useRef(selected); selectedRef.current = selected;
  // Every way out of the player lands on the played title's page; the tab underneath stays, so Back returns there.
  const closePlayer = () => {
    const key = data && playing ? titleAfterPlayer(data.items, playing.item) : null;
    playRun.current++; setPlaying(null);
    if (key && key !== selectedRef.current) { setSavedOnly(false); setOpenedId(undefined); setOpenSeason(undefined); setSelected(key); }
    void load();
  };
  const player = playing && data ? <View style={StyleSheet.absoluteFill}><StatusBar style="light" /><NativePlayer onRememberTracks={rememberTracks} onNotice={text => notify(text, undefined, true)} key={`${playing.item.id}:${playing.start ?? 'resume'}:${playing.remoteStart?.run ?? 'local'}`} {...art} item={playing.item} data={data} initialPosition={playing.start}
    onDevices={openDevices ? () => openDevices() : undefined} registerRemote={remote ? registerRemote : undefined} confirmRemoteStart={playing.remoteStart?.confirm}
    saved={playing.saved} offline={offline} onComplete={item => updateProgress(item, false)} onPreferences={patch => setData(current => current && { ...current, preferences: { ...current.preferences, ...patch } })} onBack={closePlayer} onSelect={item => void startPlayback(item)} onNext={() => {
      const next = nextEpisode(data.items, playing.item.id, { preferences: data.preferences, progress: data.progress });
      if (next && data.preferences.autoplay !== false) void startPlayback(next);
      else closePlayer();
    }} /></View> : null;
  const admin = !offline && data?.user.role === 'admin', layout = { top: insets.top + (offline ? 44 : 0), bottom: insets.bottom };
  const libraryTab = ['home', 'movie', 'show'].includes(tab);
  const requestsLabel = !offline && data?.movieRequestsEnabled ? (data.user.role === 'admin' ? 'Movie requests' : 'Request a movie') : undefined;
  const dockTab: DockTab = tab === 'search' ? 'search' : tab === 'offline' ? 'offline' : ['settings', 'server', 'password', 'subtitles', 'people', 'folders', 'downloads', 'movie-requests', 'history'].includes(tab) ? 'settings' : 'home';
  // One check for the pill and the open page: going offline or the server turning the feature off closes it.
  const watchable = whatToWatchAvailable(data, offline), watchPill = useRef<View>(null);
  useEffect(() => { if (!watchable) setWatchOpen(false); }, [watchable]);
  // Closed with Back: TalkBack goes back to the pill that opened it, once the page has faded.
  const watchClosed = (back: boolean) => { setWatchOpen(false); if (back) setTimeout(() => { if (watchPill.current) AccessibilityInfo.sendAccessibilityEvent(watchPill.current, 'focus'); }, 450); };
  const chips = data && libraryTab && !folder ? <LibraryChips tab={tab} onPick={jump} onWhatToWatch={watchable ? () => setWatchOpen(true) : undefined} watchRef={watchPill} /> : null;
  const [openedId, setOpenedId] = useState<string>();
  // `opened` is the file the person chose (a history row); Play falls back to it when nothing is in progress.
  const open = (items: Item[], opened?: Item) => { setOpenSeason(undefined); setOpenedId(opened?.id); setSelected(titleKey(items[0])); };
  // matro://title/<type>/<tmdbId>[/sN] from Mnemo: find the library title(s) behind the TMDB id. Several (separate copies) get a choice; none gets a plain message.
  const groupsRef = useRef(allGroups); groupsRef.current = allGroups;
  // `opened`: the file to play when nothing is in progress, e.g. the edition or episode What to watch suggested.
  const showTitle = (items: Item[], season?: number, opened?: string) => {
    const missing = season !== undefined && !items.some(item => seasonOf(item) === season);
    setSavedOnly(false); setWatchOpen(false); setOpenedId(opened); setOpenSeason(missing ? undefined : season); setSelected(titleKey(items[0]));
    if (missing) notify(`Season ${season} isn’t in your library. Showing the whole show.`);
  };
  // A resolve that is still out when a newer link arrives, or when the person goes somewhere else, must not open its title afterwards.
  const linkRun = useRef(0);
  useEffect(() => { linkRun.current++; }, [nav, selected, watchOpen, !!playing]);
  useEffect(() => () => { linkRun.current++; }, []);
  const openLink = async (link: TitleLink) => {
    const current = dataRef.current, run = ++linkRun.current;
    if (!current) return;
    if (offline) { notify('Reconnect to open titles from Mnemo.'); return; }
    try {
      const { itemIds } = await resolveTitle(base, current.user.id, link.key);
      if (run !== linkRun.current) return;
      const groups = [...new Map(itemIds.flatMap(id => { const group = groupsRef.current.find(items => items.some(item => item.id === id)); return group ? [[titleKey(group[0]), group] as const] : []; })).values()];
      if (!groups.length) notify('That title isn’t in your library.');
      else if (groups.length === 1) showTitle(groups[0], link.season);
      else setLinkChoices({ groups, season: link.season });
    } catch (e) {
      if (run !== linkRun.current) return;
      if (accountChanged(e)) onSignedOut(); else notify(`Couldn’t open that title. ${friendly(e instanceof Error ? e.message : '')}`.trim());
    }
  };
  useEffect(() => onPendingLink(() => setLinkTick(n => n + 1)), []);
  // A link that arrived before sign-in, during startup or while playing waits until the library is on screen.
  useEffect(() => {
    if (!data || playing) return;
    const link = takePendingLink(base);
    if (link) void openLink(link);
  }, [!!data, !!playing, linkTick]);
  const searchPick = (pick: DiscoverPick) => {
    push('downloads');
    const [type, id] = pick.key.split(':');
    setRequestSearch({ id: 0, title: pick.title, year: pick.year, kind: type === 'tv' ? 'series' : 'movie', season: null, tmdbId: Number(id), status: 'pending', groupId: null, isNew: false, created: Date.now(), requester: null });
  };
  const requestPick = (pick: DiscoverPick) => {
    push('movie-requests');
    const [type, id] = pick.key.split(':');
    setRequestDraft({ title: pick.title, year: pick.year ? String(pick.year) : undefined, kind: type === 'tv' ? 'series' : 'movie', tmdbId: Number(id) });
  };
  const setMnemo = (mnemo: MnemoStatus) => setData(latest => latest && { ...latest, mnemo });
  const rate: RateProps | undefined = data && data.ratings && !offline && !savedOnly ? {
    accountId: data.user.id, status: data.mnemo, ratings: data.ratings, notify, onStatus: setMnemo,
    onRating: (key, rating) => setData(latest => {
      if (!latest) return latest;
      const ratings = { ...latest.ratings }; if (rating) ratings[key] = rating; else delete ratings[key];
      return { ...latest, ratings };
    }),
  } : undefined;
  const top = (node: React.ReactNode) => <View style={{ flex: 1, paddingTop: layout.top + 16 }}>{node}</View>;
  const common = { ...art, layout, refreshing, onRefresh: () => void load(), onOpen: open };
  const screen = !data ? (refreshing || !error ? <LibrarySkeleton layout={layout} /> : <View style={[s.center, { padding: 24 }]}><Text style={t.heading}>Your library</Text><Text style={[t.muted, { marginVertical: 16 }]}>{error || 'Could not load your library.'}</Text><View style={{ gap: 10, alignItems: 'flex-start' }}><Pill label="Try again" onPress={() => void load()} /><Pill label="Change server" onPress={onChangeServer} /><Pill label="Sign out" onPress={() => Alert.alert(ACCOUNT_COPY.signOutTitle, ACCOUNT_COPY.signOutBody, [{ text: 'Cancel', style: 'cancel' }, { text: ACCOUNT_COPY.signOut, style: 'destructive', onPress: onSignedOut }], { cancelable: true })} /></View></View>)
    : tab === 'offline' ? <View style={{ flex: 1, paddingTop: offline ? 44 : 0 }}><OfflineScreen {...art} data={data} offline={offline} smart={{ settings: smart, capped, onCap: capBytes => changeSmart({ ...smart, capBytes }), onStop: key => { const rules = { ...smart.rules }; delete rules[key]; changeSmart({ ...smart, rules }); } }}
      onOpenTitle={items => { setSavedOnly(true); setOpenedId(undefined); setSelected(titleKey(items[0])); }}
      onResume={id => { const item = data.items.find(item => item.id === id); if (item) resumeSave(item); }}
      onRemoved={() => { if (offline) void load(); }} /></View>
    : tab === 'movie-requests' && !offline && data.movieRequestsEnabled ? top(<MovieRequestsScreen key={alerts.opened} {...art} admin={data.user.role === 'admin'} legacy={legacyServer(data)} alerts={alerts} onSearch={request => { push('downloads'); setRequestSearch(request); }} draft={requestDraft} />)
    : tab === 'history' ? <HistoryScreen {...art} data={data} layout={layout} onOpen={item => open(allGroups.find(items => items.some(i => i.id === item.id)) || [item], item)} />
    : tab === 'password' && !offline ? <PasswordPage base={base} layout={layout} onPasswordChanged={async () => setHeaders(await mediaHeaders(base))} notify={notify} />
    : tab === 'subtitles' && !offline && !legacyServer(data) ? <SubtitlesPage base={base} user={data.user} layout={layout} admin={admin} notify={notify} />
    : tab === 'people' && admin ? <PeoplePage base={base} layout={layout} accountId={data.user.id} host={!legacyServer(data)} findSubtitles={supportsFindSubtitles(data)} notify={notify} />
    : tab === 'downloads' && admin ? top(<DownloadsScreen {...art} initialRequest={requestSearch} />)
    : tab === 'folders' && !offline ? top(<FoldersScreen base={base} data={data} notify={notify} onRefresh={load} onBrowse={path => push('home', path)} />)
    : tab === 'search' ? <SearchView {...common} data={data} groups={allGroups} onPlay={play} />
    : tab === 'server' ? <ServerPage base={base} data={data} offline={offline} layout={layout} onGo={go} onBrowseFolder={path => push('home', path)} onRefresh={load} onChangeServer={onChangeServer} onSwitchServer={onSwitchServer} notify={notify} />
    : tab === 'settings' ? <SettingsScreen base={base} data={data} offline={offline} admin={admin} layout={layout} requests={requestsLabel} busy={profileWriting} focused={!detail} onGo={go} onRefresh={() => void load()} onSignOut={onSignedOut} onDevices={openDevices} onMnemo={setMnemo} notify={notify}
      onTrackDefaults={trackDefaults => void changeProfile({ trackDefaults })} onSpoilers={spoilerSafe => void changeProfile({ spoilerSafe })} onNearEnd={nearEndMinutes => void changeProfile({ nearEndMinutes })} onForget={() => void changeProfile({ tracks: null })} />
    : folder ? <BrowseView key={browseIdentity(tab, folder || '')} {...common} data={data} groups={folderGroups} title={folder.split(/[\\/]/).filter(Boolean).pop()} chips={null} folder={{ path: folder, continues: continueItems(data, folderGroups), onPlay: play, onRemove: removeContinue, onAll: admin ? () => { if (trail[trail.length - 1]?.tab === 'folders') back(); else push('folders'); } : undefined }} />
    : ['movie', 'show'].includes(tab) ? <BrowseView key={browseIdentity(tab, folder || '')} {...common} data={data} kind={tab} title={tab === 'movie' ? 'Movies' : 'Shows'} groups={allGroups.filter(items => items[0].kind === tab)} chips={chips} collections={tab === 'movie'} />
    : <HomeView {...common} data={data} groups={allGroups} featured={featured} continues={continues} chips={chips} onPlay={play} onRemoveContinue={removeContinue} onSeeAll={jump} onAddFolder={() => push('folders')} />;
  const overlay = !!(detail && data), toastBottom = overlay || keyboard ? insets.bottom + 24 : dockBottom(insets.bottom) + dock.height + 18;
  const shell = <View style={s.fill}>
    <View style={s.fill} importantForAccessibility={overlay ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={overlay}>
      {/* What the dock and sheets blur. The fades belong to the content, so the glass blurs them too. */}
      <Backdrop style={s.fill}>{screen}<TopFade />{!keyboard && <BottomFade />}</Backdrop>
      {offline && data && <OfflinePill onReconnect={() => void load()} />}
      <Dock active={dockTab} onChange={jump} saving={saving} hidden={keyboard} />
    </View>
    {/* The title page is an overlay, so the list underneath stays mounted and keeps its scroll position. */}
    {detail && data && <View style={s.overlay}><TitleScreen key={`${selected}:${openSeason ?? ''}`} {...art} subtitles={{ send: (item, file, label) => addSubtitle(base, data.user, offline, item.id, file, label, trackKey(item)), notify, remember: rememberTracks }} rate={rate} initialSeason={openSeason} opened={openedId} data={savedData ?? data} items={detail} onBack={() => setSelected(null)} onPlay={play} onEdition={offline || savedOnly || !editionServer(data) ? undefined : chooseEdition} onMark={(list, done) => void markMany(list, done)} online={offline || savedOnly ? undefined : { admin, tmdb: data.metadataEnabled === true, notify, onMetadata: metadata => setData(latest => latest && { ...latest, metadata }) }} onSave={offline || savedOnly ? undefined : item => openOfflineChoices([item])} onSaveMany={offline || savedOnly ? undefined : openOfflineChoices} onRemoveSaved={savedOnly ? removeSaved : undefined} savedIds={savedIds} savingIds={savingIds} unavailableIds={unavailableIds} /></View>}
    <Grain />
    <Toast notice={notice} bottom={toastBottom} onDismiss={dismiss} />
  </View>;
  // The player covers the library instead of replacing it, so scroll, tab, season and filters survive. The library is not
  // re-rendered meanwhile: nothing under the player needs updating, and it would pick up the player's dark palette.
  if (!player) kept.current = shell;
  return <BackContext.Provider value={backTo}><GlassScope>
    <View style={player ? s.hidden : s.fill} pointerEvents={player ? 'none' : 'auto'} importantForAccessibility={player ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={!!player}>
      {/* Android TV still swaps screens: React Native cannot keep D-pad focus out of views under the player. */}
      {player && isAndroidTv ? null : kept.current}
    </View>
    {!player && <>
      {!offline && data && offlineChoices && <OfflineChoices base={base} items={offlineChoices.items} wanted={offlineChoices.wanted} data={data} savedIds={savedIds} savingIds={savingIds} cappedIds={cappedIds} smart={offlineChoices.items[0].kind !== 'show' || savedOnly || !smartReady ? undefined : { rule: smart.rules[titleKey(offlineChoices.items[0])], onChange: rule => keepRule(offlineChoices.items, rule) }} legacy={legacyServer(data)} multiAudio={multiAudioServer(data)} close={() => setOfflineChoices(null)} onTracks={rememberTracks}
        save={async (picked, choices) => {
          // `fresh` re-checks each pick inside the queue edit: one that Smart Keep or another save got to first is left alone.
          const already: string[] = [], skipped = (await saveOfflineBatch(base, data.user, picked, saveName, { choices, fresh: true, skipped: already })).length, started = picked.length - skipped - already.length;
          notify([started ? savingMany(started) : '', skipped ? `${plural(skipped, 'title')} can’t be saved on this version.` : '', already.length ? `${plural(already.length, 'title')} already saving or saved, left as ${already.length === 1 ? 'it is' : 'they are'}.` : ''].filter(Boolean).join(' '), savedLink);
        }} />}
      {data && <WatchPage {...art} visible={watchOpen && watchable} onClose={watchClosed} data={data} onOpen={id => { const group = allGroups.find(items => items.some(item => item.id === id)); if (group) showTitle(group, undefined, id); }}
        onSearch={admin ? searchPick : undefined} onRequest={data.movieRequestsEnabled ? requestPick : undefined} />}
      {data && <Sheet visible={!!linkChoices} onClose={() => setLinkChoices(null)} title="Which one?">
        <Text style={[t.muted, { marginBottom: 8 }]}>Your library has more than one title for this.</Text>
        {linkChoices?.groups.map((items, index) => <Row key={titleKey(items[0])} icon="play" label={nameFor(data, items[0])} detail={[metadataFor(data, items[0]).year, items[0].root?.split(/[\/]/).filter(Boolean).pop()].filter(Boolean).join(' · ') || undefined} last={index === linkChoices.groups.length - 1}
          onPress={() => { const choice = linkChoices; setLinkChoices(null); showTitle(items, choice.season); }} />)}
      </Sheet>}
    </>}
    {remoteDialog}
  </GlassScope>{player}{player && notice?.overPlayer && <Toast notice={notice} bottom={insets.bottom + 120} onDismiss={dismiss} />}</BackContext.Provider>;
}
const s = themed(() => StyleSheet.create({ fill: { flex: 1, backgroundColor: colors.ground }, center: { flex: 1, justifyContent: 'center' }, overlay: { ...StyleSheet.absoluteFill, zIndex: 50, elevation: 24, backgroundColor: colors.ground }, hidden: { flex: 1, opacity: 0 } }));
