import { useEffect, useRef, useState } from 'react';
import { Alert, Animated, AppState, BackHandler, Platform, StatusBar, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isPictureInPictureSupported, VideoView } from 'expo-video';
import { LinearGradient } from 'expo-linear-gradient';
import { setStatusBarHidden } from 'expo-status-bar';
import { NavigationBar } from 'expo-navigation-bar';
import type { Item, Library, Preferences, TrackPreference } from '../lib/server';
import { episodeCode, episodeName, metadataFor, nameFor } from '../../../../packages/core/client/library';
import { usePlayback } from '../player/usePlayback';
import { usePinchToFill } from '../player/usePinchToFill';
import { useSubtitlePosition } from '../player/SubtitlePositionControls';
import { subtitleOffset } from '../player/subtitlePosition';
import { Transport, UtilityRow } from '../player/PlayerControls';
import { PlayerStatus } from '../player/PlayerStatus';
import { SeekBar } from '../player/SeekBar';
import { chrome, motion } from '../player/playerTheme';
import { captionLift, movieFacts, remainingTime, timePair } from '../player/playerView';
import { useGlide } from '../player/useMotion';
import { DOUBLE_TAP_SECONDS, showCreditsNext } from '../player/playerTools';
import { hidesSpoilers } from '../lib/episodes';
import { nextEpisode, previousEpisode, showRun, upNext } from '../../../../packages/core/client/up-next.js';
import { parseSubtitleStyle, subtitleTextStyle } from '../player/subtitleStyle';
import { useBackgroundAudio } from '../player/useBackgroundAudio';
import { orientation } from '../player/nativeOrientation';
import { useNextPreload } from '../player/useNextPreload';
import { PlayerSheets, type PlayerPanel } from '../player/PlayerSheets';
import { usePlayerGestures } from '../player/usePlayerGestures';
import { useSkipEditing } from '../player/useSkipEditing';
import { useSleepTimer } from '../player/useSleepTimer';
import { Icon, IconButton, Pill, ProgressBar } from '../components/Matro';
import { useMarkWatched } from '../player/useMarkWatched';
import { boostBadge } from '../player/volume';
import type { ArtProps } from '../components/LibraryParts';
import { colors, fonts } from '../theme';
import type { SavedMedia } from '../lib/offline';
import type { RemoteCommand, RemotePlayback } from '../../../../packages/core/client/remote';

export type RemotePlayer = { playback: () => RemotePlayback | null; receive: (command: RemoteCommand) => void; pause: () => Promise<void> };
type Props = ArtProps & { item: Item; data: Library; initialPosition?: number; saved?: SavedMedia; offline?: boolean; onBack: () => void; onSelect: (item: Item) => void; onNext: () => void; onPreferences: (patch: Partial<Preferences>) => void; onComplete: (item: Item) => void | Promise<void | boolean>;
  onDevices?: () => void; onRememberTracks: (key: string, patch: TrackPreference) => void; /** Says what must outlive this player, which autoplay replaces. */ onNotice: (text: string) => void; registerRemote?: (player: RemotePlayer | null) => void; confirmRemoteStart?: (ok: boolean) => void };

export default function NativePlayer({ base, headers, item, data, initialPosition, saved, offline, onBack, onSelect, onNext, onPreferences, onComplete, onDevices, registerRemote, confirmRemoteStart, onRememberTracks, onNotice }: Props) {
  // The timer ends playback at the end of the episode or after a set time. It reads the player lazily because the player is created after it.
  const sleep = useSleepTimer(() => { if (p.playing) p.toggle(); setControls(true); });
  const [background, setBackground] = useBackgroundAudio();
  const [supportsPiP] = useState(() => Platform.OS === 'android' && isPictureInPictureSupported());
  const videoView = useRef<VideoView>(null);
  // One episode sequence for transport, autoplay, preload and Up next: the remembered edition of each episode.
  const run = { preferences: data.preferences, progress: data.progress };
  const episodes = showRun(data.items, item.id, run);
  const upcoming = upNext(data.items, item.id, run);
  const previous = previousEpisode(data.items, item.id, run);
  const next = nextEpisode(data.items, item.id, run);
  const hasPrevious = !!previous, hasNext = !!next;
  const p = usePlayback({ base, data, item, initialPosition, saved, offline, background, supportsPiP, onEnd: () => {
    if (sleep.stopAtEnd()) return;
    p.keepPreload.current = !!next && data.preferences.autoplay !== false && preloaded(next.id);
    onNext();
  } });
  const playback = useRef(p);
  playback.current = p;
  useEffect(() => {
    if (!registerRemote) return;
    registerRemote({
      playback: () => {
        const player = playback.current;
        return player.info && !player.error ? { itemId: item.id, position: player.position, playing: player.playing } : null;
      },
      receive: command => {
        const player = playback.current;
        if (command.itemId !== item.id || !player.info || player.error) throw new Error('This device changed titles.');
        if (command.action === 'seek') player.seek(command.position);
        else player.setPlaybackPlaying(command.action === 'play');
      },
      pause: async () => { playback.current.setPlaybackPlaying(false); await playback.current.persist(); },
    });
    return () => registerRemote(null);
  }, [item.id, registerRemote]);
  useEffect(() => {
    if (!confirmRemoteStart) return;
    if (p.error) confirmRemoteStart(false);
    else if (!p.busy && p.player.playing) confirmRemoteStart(true);
  }, [confirmRemoteStart, p.busy, p.error, p.player, p.playing]);
  useEffect(() => () => confirmRemoteStart?.(false), [confirmRemoteStart]);
  const [controls, setControls] = useState(true), [sheet, setSheet] = useState<PlayerPanel | null>(null), [scrub, setScrub] = useState<number | null>(null);
  const tapRef = useRef(() => {});
  const bitmap = !!p.info?.embedded.some(track => track.index === p.subtitle && track.bitmap);
  const { fit, indicator, stageTouches } = usePinchToFill(!!p.info?.video, bitmap, () => tapRef.current());
  const insets = useSafeAreaInsets(), { width, height } = useWindowDimensions(), landscape = width > height;
  // Portrait shows the status bar again, but the inset measured while landscape hid it can stay 0 (seen after closing a panel
  // and rotating back), so the bar's own height is the floor. Landscape keeps the bar hidden and uses the cutout inset.
  const topInset = landscape ? insets.top : Math.max(insets.top, StatusBar.currentHeight ?? 0);
  const [subtitlePosition, setSubtitlePosition] = useSubtitlePosition();
  const [captionSize, setCaptionSize] = useState({ width: 0, height: 0 });
  const [floating, setFloating] = useState(false), [headerEnd, setHeaderEnd] = useState(0), [controlsTop, setControlsTop] = useState<number | null>(null);
  const duration = p.info?.duration || 0, spoilerSafe = hidesSpoilers(data, item);
  const preloaded = useNextPreload({ base, data, next, enabled: p.settings.autoplay !== false && sleep.mode !== 'episode',
    online: p.online, position: p.position, duration, markers: p.markers, session: p.session });
  const segment = p.markers.find(m => p.position >= m.start && p.position < m.end);
  const title = item.kind === 'show' ? episodeName(data, item) : nameFor(data, item);
  const leave = async () => { await p.persist(false, false, true).catch(() => {}); p.player.pause(); onBack(); };
  const toggleFullscreen = () => {
    setControls(true);
    orientation.toggle(landscape);
  };
  useEffect(() => {
    const update = () => { setStatusBarHidden(landscape, 'fade'); if (Platform.OS === 'android') NavigationBar.setHidden(landscape); };
    update();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') update(); });
    return () => { subscription.remove(); setStatusBarHidden(false, 'fade'); if (Platform.OS === 'android') NavigationBar.setHidden(false); };
  }, [landscape]);
  useEffect(() => {
    orientation.enter();
    return () => orientation.leave();
  }, []);
  useEffect(() => {
    orientation.syncWindow(landscape);
  }, [landscape]);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (landscape && !isAndroidTv) toggleFullscreen(); else void leave(); return true; });
    return () => sub.remove();
  }, [landscape, p.persist]);
  useEffect(() => { if (isAndroidTv || !p.playing || p.busy || sheet || scrub !== null || !controls) return; const timer = setTimeout(() => setControls(false), 3200); return () => clearTimeout(timer); }, [p.playing, p.busy, controls, sheet, scrub]);
  useEffect(() => { if (!p.playing || p.busy || p.error) setControls(true); }, [p.playing, p.busy, p.error]);
  const select = async (next: Item) => { setSheet(null); await p.persist(false, false, true).catch(() => {}); p.player.pause(); p.keepPreload.current = preloaded(next.id); onSelect(next); };
  const skip = (delta: number) => { setControls(true); p.seek(p.position + delta); };
  const enterPictureInPicture = async () => {
    const view = videoView.current;
    if (!view) return;
    p.pictureInPicture.request();
    try { await view.startPictureInPicture(); }
    catch {
      p.pictureInPicture.failed();
      Alert.alert('Picture-in-picture unavailable', 'Check the picture-in-picture permission in Android settings.');
    }
  };
  const gestures = usePlayerGestures({ stage: stageTouches, width, height, onTap: () => setControls(visible => !visible), seekBy: delta => p.seek(p.position + delta), volume: () => playback.current.volume, setVolume: value => { playback.current.setVolume(value); }, maxVolume: p.maxVolume, brightnessAllowed: !floating && !p.error });
  tapRef.current = gestures.tap;
  useEffect(() => { sleep.check(); }, [p.position, sleep.check]);
  const editing = useSkipEditing({ base, item, episodes, markers: p.markers, position: p.position, duration: p.info?.duration || 0, applyMarkers: p.applyMarkers });
  const creditsNext = showCreditsNext(p.markers, p.position, p.info?.duration || 0, hasNext && item.kind === 'show');
  const subStyle = parseSubtitleStyle(p.settings.subtitles), styled = p.settings.subtitles ? subtitleTextStyle(subStyle) : null;
  const changeSubtitleStyle = (change: Partial<typeof subStyle>) => setPreference({ subtitles: { ...(typeof p.settings.subtitles === 'object' ? p.settings.subtitles : {}), ...subStyle, ...change } });
  const setPreference = (patch: Partial<Preferences>) => { p.setPreference(patch); onPreferences(patch); };
  const videoAspect = p.info?.video?.width && p.info.video.height ? p.info.video.width / p.info.video.height : 16 / 9;
  const pictureHeight = fit === 'cover' ? height : Math.min(height, width / videoAspect);
  // Captions and the Skip pill keep one place. They rise only when the controls (or the pills) would cover them, and glide on the player's curve.
  const controlsHeight = controlsTop !== null ? height - controlsTop : insets.bottom + 100;
  const pills = (segment ? 1 : 0) + (creditsNext ? 1 : 0), skipBottom = controlsHeight + 12, skipTop = height - skipBottom - pills * 50 - (pills > 1 ? 8 : 0);
  const captionTop = Math.max(topInset + 12, controls ? headerEnd + 8 : 0);
  const pictureBottom = (height - pictureHeight) / 2 + pictureHeight * .06;
  const captionBottom = Math.max(insets.bottom + 16, pictureBottom);
  const captionLeft = insets.left + 12, captionRight = insets.right + 12;
  const captionWidth = Math.max(0, width - captionLeft - captionRight), captionHeight = Math.max(0, height - captionTop - captionBottom);
  const captionLineHeight = Math.min(27 * subStyle.size, Math.max(16, captionHeight / 2));
  const captionY = subtitleOffset(subtitlePosition.y, captionHeight, captionSize.height);
  const lift = captionLift(captionTop + captionY + captionSize.height, [controls && controlsTop !== null ? controlsTop - 8 : null, pills ? skipTop - 8 : null]);
  const captionShift = useGlide(-lift, motion.base), fade = useGlide(controls ? 1 : 0, motion.quick);
  const open = (panel: PlayerPanel) => { setControls(true); setSheet(current => current?.split('/')[0] === panel ? null : panel); };
  const watched = useMarkWatched({ item, data, p, onComplete });
  const meta = metadataFor(data, item);
  const subtitle = item.kind === 'show' ? `${nameFor(data, item)} · ${episodeCode(item)}` : movieFacts({ year: meta.year, runtime: meta.runtime, duration, kind: item.kind });
  return <View style={s.fill}>
    <VideoView ref={videoView} player={p.player} nativeControls={false} contentFit={fit} fullscreenOptions={{ enable: false }} focusable={isAndroidTv ? false : undefined} style={StyleSheet.absoluteFill}
      allowsPictureInPicture={p.allowPiP} startsPictureInPictureAutomatically={p.autoPiP}
      onPictureInPictureStart={() => { p.pictureInPicture.started(); setFloating(true); setSheet(null); }}
      onPictureInPictureStop={() => { p.pictureInPicture.stopped(); setFloating(false); setControls(true); }} />
    {isAndroidTv ? (!controls && <View style={[s.showControls, { bottom: Math.max(16, insets.bottom) }]}><Pill label="Show controls" compact preferredFocus onPress={() => setControls(true)} /></View>)
      : <Pressable style={StyleSheet.absoluteFill} {...gestures.bind} accessibilityLabel="Show or hide playback controls" />}
    {p.caption && captionHeight >= captionLineHeight + 4 && <Animated.View pointerEvents="none" style={[s.captionArea, { top: captionTop, bottom: captionBottom, left: captionLeft, right: captionRight, transform: [{ translateY: captionShift }] }]}>
      <Text onLayout={({ nativeEvent: { layout } }) => setCaptionSize({ width: layout.width, height: layout.height })}
        numberOfLines={Math.floor((captionHeight - 4) / captionLineHeight)} style={[s.caption, styled, {
          transform: [{ translateX: subtitleOffset(subtitlePosition.x, captionWidth, captionSize.width) }, { translateY: captionY }],
          maxWidth: Math.min(captionWidth, width * (landscape ? .8 : .92)), fontSize: captionLineHeight * 20 / 27, lineHeight: captionLineHeight,
        }]}>{p.caption.trim()}</Text>
    </Animated.View>}
    {(!isAndroidTv || controls) && <Animated.View pointerEvents={controls ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, { opacity: isAndroidTv ? 1 : fade }]}>
      <LinearGradient pointerEvents="none" colors={[chrome.fadeStart, 'transparent']} style={[s.topFade, { height: topInset + 120 }]} />
      <View onLayout={({ nativeEvent: { layout } }) => setHeaderEnd(layout.y + layout.height)} style={[s.top, { top: landscape ? 8 : topInset + 12, left: Math.max(14, insets.left), right: Math.max(14, insets.right) }]}>
        <IconButton name="back" label="Back" onPress={() => void leave()} />
        <View style={s.heading}><Text numberOfLines={1} style={s.playerTitle}>{title}</Text><Text numberOfLines={1} style={s.playerSubtitle}>{subtitle}</Text></View>
        {onDevices && <IconButton name="devices" label="Connected devices" onPress={() => { setControls(true); onDevices(); }} />}
        {!offline && <IconButton label={watched.completed ? 'Marked complete. Mark unwatched' : 'Mark complete'} disabled={watched.busy} onPress={() => { setControls(true); watched.toggle(); }}>
          {watched.completed ? <View style={s.done}><Icon name="check" size={18} color={colors.onPrimary} stroke={2} /></View> : <Icon name="check" />}
        </IconButton>}
        <IconButton name="more" label="Playback settings" active={sheet?.startsWith('settings')} onPress={() => open('settings')} />
        {isAndroidTv && <Pill label="Hide controls" compact onPress={() => setControls(false)} />}
      </View>
      {!p.busy && !p.error ? <View pointerEvents="box-none" style={s.center}>
        <Transport playing={p.playing} hasPrevious={hasPrevious} hasNext={hasNext} landscape={landscape} onPrevious={() => { if (previous) void select(previous); }} onNext={() => { if (next) void select(next); }} onSkip={skip} onToggle={() => { setControls(true); p.toggle(); }} />
      </View> : null}
      {!p.busy || p.error ? <>
      <LinearGradient pointerEvents="none" colors={['transparent', chrome.fadeEnd]} style={[s.bottomFade, { height: (landscape ? 120 : 150) + insets.bottom }]} />
      <View onLayout={({ nativeEvent }) => setControlsTop(nativeEvent.layout.y)} style={[s.controls, { left: Math.max(14, insets.left), right: Math.max(14, insets.right), bottom: landscape ? Math.max(6, insets.bottom) : insets.bottom + 8 }]}>
        {isAndroidTv ? <View style={s.tvSeek}>
          <Pill label={`−${DOUBLE_TAP_SECONDS} s`} compact disabled={!duration} onPress={() => skip(-DOUBLE_TAP_SECONDS)} />
          <Text style={{ color: colors.muted, fontFamily: fonts.mono }}>{timePair(p.position, duration, spoilerSafe)}</Text><View style={{ flex: 1 }}><ProgressBar onArt value={duration ? p.position / duration : 0} /></View>
          {!spoilerSafe && <Text style={{ color: colors.muted, fontFamily: fonts.mono }}>{remainingTime(duration, p.position)}</Text>}
          <Pill label={`+${DOUBLE_TAP_SECONDS} s`} compact disabled={!duration} onPress={() => skip(DOUBLE_TAP_SECONDS)} />
        </View> : <SeekBar duration={duration} position={p.position} buffered={p.buffered} scrub={scrub} chapters={p.info?.chapters} markers={p.markers} hideDuration={spoilerSafe} frames={!spoilerSafe && !offline && p.info?.video ? { base, headers, id: item.id } : null}
          onScrubStart={() => setControls(true)} onScrub={setScrub} onSeek={p.seek} />}
        <UtilityRow panel={sheet} landscape={landscape} showUpNext={item.kind === 'show'} boost={boostBadge(p.volume, p.muted)} muted={p.muted} onPanel={open}
          onFullscreen={isAndroidTv ? undefined : toggleFullscreen} onPiP={p.allowPiP ? enterPictureInPicture : undefined} pipDisabled={p.busy || !!p.error} />
      </View></> : null}
    </Animated.View>}
    <PlayerStatus busy={p.busy} error={p.error} notice={p.notice} onRetry={p.retry} onCancel={() => void leave()} />
    {indicator || gestures.label ? <View pointerEvents="none" style={[s.fitIndicator, { top: landscape ? 62 : topInset + 68 }]}>
      <Text accessibilityLiveRegion="polite" style={s.indicatorLabel}>{indicator || gestures.label}</Text>
    </View> : null}
    {pills ? <View style={{ position: 'absolute', right: Math.max(18, insets.right), bottom: skipBottom, gap: 8, alignItems: 'flex-end' }}>
      {creditsNext && next ? <Pill label="Next episode" primary onPress={() => void select(next)} /> : null}
      {segment ? <Pill label={`Skip ${segment.type}`} onPress={() => { setControls(true); p.seek(segment.end); }} /> : null}
    </View> : null}
    <PlayerSheets base={base} headers={headers} panel={sheet} show={setSheet} close={() => setSheet(null)} landscape={landscape} width={width} height={height}
      data={data} item={item} episodes={upcoming} p={p} offline={offline} bitmap={bitmap} subtitlePosition={subtitlePosition} setSubtitlePosition={setSubtitlePosition}
      subStyle={subStyle} changeSubtitleStyle={changeSubtitleStyle} editing={editing} sleep={sleep} background={background} setBackground={setBackground}
      setPreference={setPreference} onSelect={entry => void select(entry)} onComplete={onComplete} onRememberTracks={onRememberTracks} onNotice={onNotice} />
  </View>;
}
const s = StyleSheet.create({
  fill: { flex: 1, backgroundColor: chrome.video }, topFade: { position: 'absolute', top: 0, left: 0, right: 0 }, top: { position: 'absolute', flexDirection: 'row', alignItems: 'flex-start', gap: 4 },
  // The title's first line sits on the back arrow's line, at the arrow's size; the facts hang below it.
  heading: { flex: 1, minWidth: 0, paddingTop: 11, paddingLeft: 4, gap: 2 }, playerTitle: { color: colors.text, fontFamily: fonts.medium, fontSize: 17, lineHeight: 22, letterSpacing: -.3 }, playerSubtitle: { color: colors.dim, fontFamily: fonts.regular, fontSize: 12 },
  done: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  showControls: { position: 'absolute', alignSelf: 'center', zIndex: 2 },
  tvSeek: { flexDirection: "row", alignItems: "center", gap: 12 },
  bottomFade: { position: 'absolute', bottom: 0, left: 0, right: 0 }, controls: { position: 'absolute' }, center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  fitIndicator: { position: 'absolute', alignSelf: 'center', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: chrome.glass, borderWidth: 1, borderColor: chrome.glassLine }, indicatorLabel: { color: colors.text, fontFamily: fonts.regular, fontSize: 14 },
  captionArea: { position: 'absolute', overflow: 'hidden' }, caption: { position: 'absolute', top: 0, left: 0, color: colors.primary, fontFamily: fonts.medium, backgroundColor: colors.inputFill, textAlign: 'center', includeFontPadding: false, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 3, textShadowColor: colors.ground, textShadowRadius: 3 },
});
