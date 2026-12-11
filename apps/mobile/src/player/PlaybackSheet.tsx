import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatTime } from '../../../../packages/core/client/library';
import { chapterIndex, chapterName } from '../../../../packages/core/client/playback-status.js';
import { colors, fonts, themed } from '../theme';
import type { Segment } from '../lib/server';
import { Chip, ChipRow, MenuRow, Pad, SwitchRow } from './sheetParts';
import { sleepModes, type Chapter, type SleepMode } from './playerTools';
import { speedLabel, speeds } from './playerView';
import type { useSkipEditing } from './useSkipEditing';

export type SettingsView = 'settings' | 'settings/quality' | 'settings/speed' | 'settings/sleep' | 'settings/chapters' | 'settings/segments' | 'settings/info';
export const settingsTitles: Record<SettingsView, string> = { settings: 'Playback settings', 'settings/quality': 'Quality', 'settings/speed': 'Speed', 'settings/sleep': 'Sleep timer',
  'settings/chapters': 'Chapters', 'settings/segments': 'Skip segments', 'settings/info': 'Playback info' };
type Props = {
  view: SettingsView; show: (view: SettingsView) => void; isShow: boolean; position: number;
  qualities: { id: string; label: string; detail: string }[]; quality: string; onQuality: (id: string) => void;
  rate: number; onRate: (rate: number) => void; diagnostics?: { mode: string; reason: string } | null;
  chapters?: Chapter[]; markers: Segment[]; canEdit: boolean; editing: ReturnType<typeof useSkipEditing>; autoSkip: boolean; onAutoSkip: (value: boolean) => void;
  sleep: SleepMode; onSleep: (mode: SleepMode) => void; background: boolean; onBackground: (value: boolean) => void;
  scan: { scanning: boolean; status: string; compare: () => void } | null; onSeek: (time: number) => void;
};

/** The ⋯ panel, as on the web player: one row per setting with its current value, each opening its own list of choices. */
export function PlaybackSheet(props: Props) {
  const { view, show, isShow, position, qualities, quality, onQuality, rate, onRate, diagnostics, chapters = [], sleep, onSleep, background, onBackground, onSeek } = props;
  const current = chapterIndex(chapters, position);
  const body = view === 'settings/quality' ? qualities.map(tier => <MenuRow key={tier.id} label={tier.label} meta={tier.detail} selected={tier.id === quality} onPress={() => onQuality(tier.id)} />)
    : view === 'settings/speed' ? speeds.map(value => <MenuRow key={value} label={value === 1 ? 'Normal' : speedLabel(value)} selected={rate === value} onPress={() => onRate(value)} />)
    : view === 'settings/sleep' ? sleepModes.filter(({ mode }) => mode !== 'episode' || isShow).map(({ mode, label }) => <MenuRow key={mode} label={label} selected={sleep === mode} onPress={() => onSleep(mode)} />)
    : view === 'settings/chapters' ? chapters.map((chapter, index) => <MenuRow key={index} label={chapterName(chapter.title, index)} meta={formatTime(chapter.start)} selected={index === current} onPress={() => onSeek(chapter.start)} />)
    : view === 'settings/segments' ? <Segments {...props} />
    : view === 'settings/info' ? <Pad><Text style={s.lead}>{diagnostics?.mode}</Text><Text style={s.note}>{diagnostics?.reason}</Text></Pad>
    : <>
      {qualities.length > 1 && <MenuRow label="Quality" meta={qualities.find(tier => tier.id === quality)?.label} next onPress={() => show('settings/quality')} />}
      <MenuRow label="Speed" meta={rate === 1 ? 'Normal' : speedLabel(rate)} next onPress={() => show('settings/speed')} />
      <MenuRow label="Sleep timer" meta={sleepModes.find(({ mode }) => mode === sleep)?.label} next onPress={() => show('settings/sleep')} />
      {chapters.length > 0 && <MenuRow label="Chapters" meta={current >= 0 ? chapterName(chapters[current].title, current) : ''} next onPress={() => show('settings/chapters')} />}
      <MenuRow label="Skip segments" meta={props.scan?.scanning ? 'Scanning…' : props.autoSkip ? 'Auto-skip on' : ''} next onPress={() => show('settings/segments')} />
      {diagnostics && <MenuRow label="Playback info" meta={diagnostics.mode} next onPress={() => show('settings/info')} />}
      <Pad><SwitchRow label="Background audio" hint="Keeps playing with the screen off, with a media notification." value={background} onChange={onBackground} /></Pad>
    </>;
  return <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false}>{body}</ScrollView>;
}

/** Auto-skip, the file's skip ranges, and marking new ones while online. */
function Segments({ markers, canEdit, editing, autoSkip, onAutoSkip, isShow, scan, onSeek }: Props) {
  return <Pad gap={8}>
    <SwitchRow label="Auto-skip intros and recaps" hint="Jumps past them while playing" value={autoSkip} onChange={onAutoSkip} />
    {markers.length ? markers.map((marker, index) => <View key={index} style={s.marker}>
      <Text style={s.markerType}>{marker.type}</Text>
      <Text style={s.markerTime}>{formatTime(marker.start)} – {formatTime(marker.end)} · {marker.source === 'automatic' ? 'Detected' : 'Manual'}</Text>
      <Chip label="Jump" accessibilityLabel={`Jump to ${marker.type} marker`} onPress={() => onSeek(marker.start)} />
      {canEdit ? <Chip label="Remove" accessibilityLabel={`Remove ${marker.type} marker`} disabled={editing.busy} onPress={() => void editing.remove(marker)} /> : null}
    </View>) : <Text style={s.note}>No skip ranges for this file yet.</Text>}
    {canEdit ? editing.draft
      ? <View style={{ gap: 10 }}>
        <Text style={s.note}>{editing.draft.type} starts at {formatTime(editing.draft.start)}. Seek to where it ends, then save.</Text>
        <ChipRow><Chip label="Save end here" selected disabled={editing.busy} onPress={() => void editing.saveEnd()} /><Chip label="Cancel" onPress={editing.cancel} /></ChipRow>
      </View>
      : <ChipRow>{editing.markerTypes.map(type => <Chip key={type} label={`Mark ${type} start`} onPress={() => editing.begin(type)} />)}</ChipRow>
      : <Text style={s.note}>Marks can be edited while online.</Text>}
    <ChipRow>
      {canEdit && isShow && markers.some(marker => marker.source === 'manual') ? <Chip label="Apply manual marks to this season" disabled={editing.busy} onPress={() => void editing.applyToSeason()} /> : null}
      {scan && <Chip label="Compare season again" disabled={scan.scanning} onPress={scan.compare} />}
    </ChipRow>
    {scan?.status ? <Text accessibilityLiveRegion="polite" style={s.note}>{scan.status}</Text> : null}
    {editing.status ? <Text accessibilityLiveRegion="polite" style={s.note}>{editing.status}</Text> : null}
  </Pad>;
}

const s = themed(() => StyleSheet.create({
  lead: { color: colors.text, fontFamily: fonts.semibold, fontSize: 14 },
  note: { color: colors.muted, fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 19 },
  marker: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  markerType: { width: 52, color: colors.text, fontFamily: fonts.medium, fontSize: 13, textTransform: 'capitalize' },
  markerTime: { flex: 1, color: colors.dim, fontFamily: fonts.mono, fontSize: 11.5 },
}));
