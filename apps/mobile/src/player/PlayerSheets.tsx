import { useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { File } from 'expo-file-system';
import { addedPatch, episodeCode, nameFor, subtitleTracks, trackKey } from '../../../../packages/core/client/library';
import { uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';
import { SubtitleSheet } from '../components/TitleSheets';
import type { ArtProps } from '../components/LibraryParts';
import { subtitleSearchEnabled, uploadSubtitle } from '../lib/admin';
import type { Item, Library, Preferences, TrackPreference } from '../lib/server';
import { supportsFindSubtitles, type AddedTrack } from '../lib/find-subtitles';
import { keepOnPhone } from '../lib/subtitle-uploads';
import { PlaybackSheet, settingsTitles, type SettingsView } from './PlaybackSheet';
import { pickSubtitleFile } from './pickSubtitleFile';
import { PlayerSheet } from './PlayerSheet';
import { SubtitleSearch } from './SubtitleSearch';
import { TimingSheet } from './TimingSheet';
import { TracksSheet } from './TracksSheet';
import { Pad } from './sheetParts';
import { UpNextSheet } from './UpNextSheet';
import { VolumeControl } from './VolumeControl';
import { shownQuality, timingMeta } from './trackList';
import { clampSubtitleSize, type SubtitleStyle } from './subtitleStyle';
import type { SubtitlePosition } from './subtitlePosition';
import type { usePlayback } from './usePlayback';
import type { useSkipEditing } from './useSkipEditing';
import type { useSleepTimer } from './useSleepTimer';

/** A panel and, after a slash, a view inside it: 'tracks/timing' opens from 'tracks' and steps back to it. */
export type PlayerPanel = 'tracks' | 'tracks/timing' | 'tracks/find' | 'volume' | 'upNext' | SettingsView;
const titles: Record<PlayerPanel, string> = { ...settingsTitles, tracks: 'Audio & subtitles', 'tracks/timing': 'Timing & style', 'tracks/find': 'Find subtitles', volume: 'Volume', upNext: 'Up next' };
const closeLabels: Record<string, string> = { tracks: 'Close audio and subtitles', settings: 'Close playback settings', volume: 'Close volume', upNext: 'Close up next' };
const parent = (panel: PlayerPanel): PlayerPanel | null => panel.includes('/') ? panel.split('/')[0] as PlayerPanel : null;

type Props = ArtProps & {
  panel: PlayerPanel | null; show: (panel: PlayerPanel) => void; close: () => void; landscape: boolean; width: number; height: number; data: Library; item: Item; episodes: Item[];
  p: ReturnType<typeof usePlayback>; offline?: boolean; bitmap: boolean; subtitlePosition: SubtitlePosition;
  setSubtitlePosition: (position: SubtitlePosition) => void; subStyle: SubtitleStyle; changeSubtitleStyle: (change: Partial<SubtitleStyle>) => void;
  editing: ReturnType<typeof useSkipEditing>; sleep: ReturnType<typeof useSleepTimer>; background: boolean; setBackground: (value: boolean) => void;
  setPreference: (patch: Partial<Preferences>) => void; onSelect: (item: Item) => void; onRememberTracks: (key: string, patch: TrackPreference) => void; onComplete: (item: Item) => void | Promise<void | boolean>;
};

export function PlayerSheets({ base, headers, panel, show, close, landscape, width, height, data, item, episodes, p, offline, bitmap,
  subtitlePosition, setSubtitlePosition, subStyle, changeSubtitleStyle, editing, sleep, background, setBackground, setPreference, onSelect, onComplete, onRememberTracks }: Props) {
  const [canSearch, setCanSearch] = useState(false), [picked, setPicked] = useState<{ item: Item; file: File } | null>(null);
  const picker = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const accountId = data.user.id;
  const online = p.online && !!p.info;
  // With the feature the entry is always there, also while a saved copy plays; an older server is asked whether it has a key.
  const findable = supportsFindSubtitles(data), connected = !offline && !!p.info;
  const current = useRef(item.id);
  current.current = item.id;
  useEffect(() => {
    if (!online || findable) { setCanSearch(false); return; }
    const controller = new AbortController();
    void subtitleSearchEnabled(base, accountId, controller.signal).then(enabled => {
      if (!controller.signal.aborted) setCanSearch(enabled);
    }).catch(() => { if (!controller.signal.aborted) setCanSearch(false); });
    return () => controller.abort();
  }, [accountId, base, findable, online]);
  const loadFile = async () => {
    if (picker.current) return;
    picker.current = true;
    const wasPlaying = p.playing;
    p.setPlaybackPlaying(false);
    close();
    try {
      await pickSubtitleFile({
        pick: () => File.pickFileAsync({ mimeTypes: ['*/*'] }),
        wasPlaying, active: () => alive.current, onPicked: file => setPicked({ item, file }),
        resume: () => p.setPlaybackPlaying(true), onError: () => p.showNotice('Couldn’t open the file picker.'),
      });
    } finally { picker.current = false; }
  };
  const selectUploaded = async (id: number) => {
    if (!alive.current) return;
    try { await p.reloadSubtitles(uploadSubtitleIndex(id)); }
    catch (error) { if (alive.current) p.showNotice(error instanceof Error ? error.message : 'Could not load the saved subtitles.'); }
  };
  // Autoplay may move on, or the sheet close, while a subtitle is being added: say what really happened.
  const addedFound = async (track: AddedTrack, open: boolean) => {
    onRememberTracks(trackKey(item), addedPatch(item.id, { uploadId: track.id }));
    if (!alive.current || current.current !== item.id) {
      const text = `Added to ${nameFor(data, item)}${item.kind === 'show' ? ` · ${episodeCode(item)}` : ''}. It will be on when you play it.`;
      if (!open) p.showNotice(text);
      return text;
    }
    try {
      await p.reloadSubtitles(uploadSubtitleIndex(track.id), open);
      return open ? 'Added and switched on.' : 'Added.';
    } catch { if (!open) p.showNotice('Subtitles added.'); return 'Added.'; }
  };
  const subtitles = p.info ? subtitleTracks(p.info) : [];
  const quality = shownQuality(p.qualities, p.quality);
  const back = panel && parent(panel);
  const title = panel ? titles[panel] : '';
  const body = panel === 'tracks' ? <TracksSheet audio={p.info?.audio || []} audioIndex={p.audio} onAudio={p.chooseAudio} preferences={p.settings}
      subtitles={subtitles} subtitleIndex={p.subtitle} onSubtitle={index => void p.chooseSubtitle(index).catch(error => p.showNotice(error.message))}
      timing={timingMeta(p.delay, p.audioDelay)} onTiming={() => show('tracks/timing')}
      onFind={(findable ? connected : online && canSearch) ? () => show('tracks/find') : undefined} onLoadFile={online ? () => void loadFile() : undefined} />
    : panel === 'tracks/timing' ? <TimingSheet delay={p.delay} onDelay={p.setDelay} audioDelay={p.audioDelay} onAudioDelay={p.setAudioDelay}
      size={subStyle.size} onSize={size => changeSubtitleStyle({ size: clampSubtitleSize(size) })} bitmap={bitmap}
      position={subtitlePosition} onPosition={setSubtitlePosition} style={subStyle} onStyle={changeSubtitleStyle} />
    : panel === 'tracks/find' ? <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"><Pad>
      <SubtitleSearch key={item.id} base={base} item={item} name={nameFor(data, item)} user={data.user} preferences={data.preferences} offline={offline}
        onAddFile={() => void loadFile()} onAdded={addedFound} toast={p.showNotice} />
    </Pad></ScrollView>
    : panel === 'volume' ? <VolumeControl volume={p.volume} max={p.maxVolume} muted={p.muted} onMute={p.toggleMute}
      onChange={(value, save) => { const volume = p.setVolume(value); if (save) setPreference({ volume }); }} />
    : panel === 'upNext' ? (item.kind === 'show' ? <UpNextSheet base={base} headers={headers} data={data} episodes={episodes} autoplay={p.settings.autoplay !== false} canEdit={!offline}
      onAutoplay={value => setPreference({ autoplay: value })} onPlay={onSelect} onComplete={onComplete} /> : null)
    : panel ? <PlaybackSheet view={panel} show={show} isShow={item.kind === 'show'} position={p.position}
      qualities={p.qualities} quality={quality} onQuality={id => { if (id !== p.quality) p.chooseQuality(id); }} rate={p.rate} onRate={p.setSpeed} diagnostics={p.diagnostics}
      chapters={p.info?.chapters} markers={p.markers} canEdit={p.online} editing={editing} scan={p.scan}
      autoSkip={p.settings.autoSkip === true} onAutoSkip={value => setPreference({ autoSkip: value })} sleep={sleep.mode} onSleep={sleep.choose}
      background={background} onBackground={setBackground} onSeek={time => { close(); p.seek(time); }} /> : null;
  return <>
    <PlayerSheet open={!!panel} view={panel || ''} landscape={landscape} full={panel === 'upNext'} width={width} height={height} title={title}
      closeLabel={closeLabels[back || panel || ''] || `Close ${title.toLowerCase()}`} onBack={back ? () => show(back) : undefined} onClose={close}>{body}</PlayerSheet>
    {connected && picked && <SubtitleSheet send={async (target, file, label) => {
      const track: AddedTrack | undefined = (await uploadSubtitle(base, target.id, file, label))?.subtitle;
      if (track) {
        await keepOnPhone(base, data.user, target.id, track);
        onRememberTracks(trackKey(target), addedPatch(target.id, { uploadId: track.id }));
      }
      return { result: 'sent', id: track?.id };
    }} picked={picked} onClose={() => setPicked(null)}
      onDone={(_, id) => { if (typeof id === 'number') void selectUploaded(id); }} />}
  </>;
}
