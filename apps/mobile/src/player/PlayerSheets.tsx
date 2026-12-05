import { useEffect, useRef, useState } from 'react';
import { File } from 'expo-file-system';
import { clearQueue, clearWatched } from '../../../../packages/core/client/queue.js';
import { subtitleTracks } from '../../../../packages/core/client/library';
import { uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';
import { SubtitleSheet } from '../components/TitleSheets';
import type { ArtProps } from '../components/LibraryParts';
import { subtitleSearchEnabled, uploadSubtitle } from '../lib/admin';
import type { Item, Library, Preferences } from '../lib/server';
import { PlaybackSheet } from './PlaybackSheet';
import { pickSubtitleFile } from './pickSubtitleFile';
import { PlayerSheet } from './PlayerSheet';
import { SubtitleSearch } from './SubtitleSearch';
import { TracksSheet } from './TracksSheet';
import { UpNextSheet } from './UpNextSheet';
import { confirmUnwatched } from '../lib/confirm';
import { Chip, ChipRow } from './sheetParts';
import { speedLabel, speeds } from './playerView';
import { clampSubtitleSize, type SubtitleStyle } from './subtitleStyle';
import type { SubtitlePosition } from './subtitlePosition';
import type { usePlayback } from './usePlayback';
import type { useSkipEditing } from './useSkipEditing';
import type { useSleepTimer } from './useSleepTimer';

export type PlayerPanel = 'tracks' | 'queue' | 'more' | 'speed';
const panelTitles = { tracks: 'Audio and subtitles', queue: 'Queue', more: 'Playback', speed: 'Playback speed' };
type Props = ArtProps & {
  panel: PlayerPanel | null; close: () => void; landscape: boolean; height: number; data: Library; item: Item; queue: Item[];
  p: ReturnType<typeof usePlayback>; offline?: boolean; bitmap: boolean; subtitlePosition: SubtitlePosition;
  setSubtitlePosition: (position: SubtitlePosition) => void; subStyle: SubtitleStyle; changeSubtitleStyle: (change: Partial<SubtitleStyle>) => void;
  editing: ReturnType<typeof useSkipEditing>; sleep: ReturnType<typeof useSleepTimer>; background: boolean; setBackground: (value: boolean) => void;
  setPreference: (patch: Partial<Preferences>) => void; onSelect: (item: Item) => void; onQueue: (queue: Item[], removed: string[]) => Promise<string>; onComplete: (item: Item) => void | Promise<void | boolean>;
};

export function PlayerSheets({ base, headers, panel, close, landscape, height, data, item, queue, p, offline, bitmap,
  subtitlePosition, setSubtitlePosition, subStyle, changeSubtitleStyle, editing, sleep, background, setBackground, setPreference, onSelect, onQueue, onComplete }: Props) {
  const [finding, setFinding] = useState(false), [returnToSubs, setReturnToSubs] = useState(false), [canSearch, setCanSearch] = useState(false);
  const [picked, setPicked] = useState<{ item: Item; file: File } | null>(null), [marking, setMarking] = useState(false);
  const picker = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Read after the confirmation, so playback that moved on meanwhile is marked from its latest progress.
  const mark = useRef({ id: item.id, completed: false, run: () => {} });
  useEffect(() => {
    mark.current = { id: item.id, completed: !!data.progress[item.id]?.completed, run: () => {
      setMarking(true);
      void p.markWatched(onComplete).catch(() => p.showNotice('Could not save progress.')).finally(() => setMarking(false));
    } };
  });
  const accountId = data.user.id;
  const online = p.online && !!p.info;
  useEffect(() => {
    if (!online) { setCanSearch(false); setFinding(false); return; }
    const controller = new AbortController();
    void subtitleSearchEnabled(base, accountId, controller.signal).then(enabled => {
      if (!controller.signal.aborted) setCanSearch(enabled);
    }).catch(() => { if (!controller.signal.aborted) setCanSearch(false); });
    return () => controller.abort();
  }, [accountId, base, online]);
  useEffect(() => { if (panel !== 'tracks') { setFinding(false); setReturnToSubs(false); } }, [panel]);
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
  const changeQueue = (remaining: Item[]) => {
    const kept = new Set(remaining.map(entry => entry.id));
    void onQueue(remaining, queue.filter(entry => !kept.has(entry.id)).map(entry => entry.id)).then(message => { if (message && alive.current) p.showNotice(message); });
  };
  const subtitles = p.info ? subtitleTracks(p.info) : [];
  const title = finding ? 'Find subtitles' : panel ? panelTitles[panel] : '';
  return <>
    <PlayerSheet open={!!panel} landscape={landscape} height={height} onClose={close} title={title} closeLabel={`Close ${title.toLowerCase()}`}>
      {panel === 'speed' ? <ChipRow>{speeds.map(rate => <Chip key={rate} label={speedLabel(rate)} accessibilityLabel={`Speed ${speedLabel(rate)}`}
        selected={p.rate === rate} onPress={() => { p.setSpeed(rate); close(); }} />)}</ChipRow>
        : panel === 'tracks' && finding ? <SubtitleSearch base={base} id={item.id} accountId={accountId}
          currentLanguage={subtitles.find(track => track.index === p.subtitle)?.language} onBack={() => setFinding(false)}
          onSaved={async id => { if (alive.current) close(); await selectUploaded(id); }} />
        : panel === 'tracks' ? <TracksSheet initialTab={returnToSubs ? 'subtitles' : 'audio'} audio={p.info?.audio || []} audioIndex={p.audio} onAudio={p.chooseAudio}
          subtitles={subtitles} subtitleIndex={p.subtitle} onSubtitle={index => void p.chooseSubtitle(index).catch(error => p.showNotice(error.message))}
          diagnostics={p.diagnostics} qualities={p.qualities} quality={p.quality} onQuality={p.chooseQuality} audioDelay={p.audioDelay} onAudioDelay={p.setAudioDelay}
          volume={p.volume} maxVolume={p.maxVolume} muted={p.muted} onMute={p.toggleMute}
          onVolume={(value, save) => { const volume = p.setVolume(value); if (save) setPreference({ volume }); }}
          onFind={online && canSearch ? () => { setReturnToSubs(true); setFinding(true); } : undefined} onLoadFile={online ? () => void loadFile() : undefined}
          delay={p.delay} onDelay={p.setDelay} size={subStyle.size} onSize={size => changeSubtitleStyle({ size: clampSubtitleSize(size) })}
          bitmap={bitmap} position={subtitlePosition} onPosition={setSubtitlePosition} style={subStyle} onStyle={changeSubtitleStyle} />
        : panel === 'more' ? <PlaybackSheet chapters={p.info?.chapters} markers={p.markers} position={p.position} isShow={item.kind === 'show'} canEdit={p.online} editing={editing}
          scan={p.scan} watched={offline ? undefined : { completed: !!data.progress[item.id]?.completed, busy: marking, toggle: () => {
            if (!data.progress[item.id]?.completed) mark.current.run();
            else void confirmUnwatched().then(yes => { if (yes && alive.current && mark.current.id === item.id && mark.current.completed) mark.current.run(); });
          } }}
          autoSkip={p.settings.autoSkip === true} onAutoSkip={value => setPreference({ autoSkip: value })} sleep={sleep.mode} onSleep={sleep.choose}
          background={background} onBackground={setBackground} onSeek={time => { close(); p.seek(time); }} />
        : panel === 'queue' ? <UpNextSheet base={base} headers={headers} data={data} item={item} queue={queue} autoplay={p.settings.autoplay !== false} canEdit={!offline}
          onAutoplay={value => setPreference({ autoplay: value })} onPlay={onSelect} onComplete={onComplete}
          onRemove={entry => changeQueue(queue.filter(i => i.id !== entry.id))}
          onClearWatched={() => changeQueue(clearWatched(queue, entry => !!data.progress[entry.id]?.completed, item))} onClearAll={() => changeQueue(clearQueue(queue, item))} /> : null}
    </PlayerSheet>
    {online && picked && <SubtitleSheet send={async (target, file, label) => ({ result: 'sent', id: (await uploadSubtitle(base, target.id, file, label))?.subtitle?.id })} picked={picked} onClose={() => setPicked(null)}
      onDone={(_, id) => { if (typeof id === 'number') void selectUploaded(id); }} />}
  </>;
}
