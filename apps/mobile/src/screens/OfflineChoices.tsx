import { useReduceMotion } from '../components/Motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, SectionList, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable } from '../components/TvFocus';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, IconButton, Pill, styles as t } from '../components/Matro';
import { SmartKeep } from '../components/SmartSaves';
import { inspect, type Info, type Item, type Library, type TrackPreference } from '../lib/server';
import type { SmartRule } from '../../../../packages/core/client/smart-plan.js';
import { episodeTitle } from '../lib/episodes';
import { InfoReader } from '../lib/save-reader';
import { initialPicked, referenceId, remapChoice, saveSeasons, seasonState, setPicked, tierLabel, type SaveSeason } from '../lib/save-picker';
import type { OfflineChoice } from '../lib/offline';
import { colors, fonts, themed } from '../theme';
import { choiceFor, episodeCode, languageName, offlineStart, offlineTrackPatch, subtitleTracks, trackKey } from '../../../../packages/core/client/library';
import { isTextCaption, matchOfflineTrack } from '../../../../packages/core/client/offline-rules.js';
import { qualityOptions } from '../../../../packages/core/client/quality.js';
import { failure } from '../lib/network-errors';

const name = (track: { language: string; title?: string }) => [languageName(track.language), track.title].filter(Boolean).join(' · ');
type Row = { id: string; episode: Item; code: string; title: string };
type Section = { season: SaveSeason; data: Row[] };

// `legacy`: a server up to 0.7.12 ignores burned subtitles and size presets, so only the audio track is offered.
export default function OfflineChoices({ base, items, wanted, data, savedIds, savingIds, cappedIds, legacy = false, multiAudio = false, smart, close, save, onTracks }: {
  base: string; /** Every file the title offers; a show gets the season-grouped episode picker. */ items: Item[]; /** What starts ticked. */ wanted: Item[]; data: Library;
  savedIds?: ReadonlySet<string>; /** Saving or waiting: locked, unless also in `cappedIds`. */ savingIds?: ReadonlySet<string>; /** Smart downloads waiting under the storage cap: the viewer may take them over. */ cappedIds?: ReadonlySet<string>;
  legacy?: boolean; multiAudio?: boolean; /** Keeping the next episodes saved, for a show. */ smart?: { rule?: SmartRule; onChange: (rule: SmartRule | null) => void };
  close: () => void; /** Resolves once the picked files are queued; the dialog then closes. */ save: (picked: Item[], choices: Map<string, OfflineChoice>) => Promise<void>;
  onTracks: (key: string, patch: TrackPreference) => void;
}) {
  const insets = useSafeAreaInsets(), reduce = useReduceMotion(), preferences = data.preferences;
  const locked = (id: string) => !!savedIds?.has(id) || (!!savingIds?.has(id) && !cappedIds?.has(id));
  const seasons = useMemo(() => saveSeasons(items, locked), [items, savedIds, savingIds, cappedIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const picker = items.length > 1;
  const [picked, setPickedIds] = useState(() => initialPicked(wanted, locked));
  const [opened, setOpened] = useState<Set<string>>(() => new Set(seasons.filter(season => seasons.length === 1 || season.free.some(item => picked.has(item.id))).map(season => String(season.key))));
  const [phase, setPhase] = useState<'idle' | 'reading' | 'writing'>('idle'), [error, setError] = useState(''), [, redraw] = useState(0);
  const [choice, setChoice] = useState<OfflineChoice>({ audio: null, burn: null, quality: 'original' }), [start, setStart] = useState<ReturnType<typeof offlineStart>>({ audio: null, burn: null });
  // Only what is ticked and can still be saved counts: a row that locks meanwhile (Smart Keep queued it) leaves the count, the estimate and the payload.
  const chosenItems = items.filter(item => picked.has(item.id) && !locked(item.id)), chosenKey = chosenItems.map(item => item.id).join();
  const chosenIds = useRef(new Set<string>()); chosenIds.current = new Set(chosenItems.map(item => item.id));
  const reader = useRef<InfoReader<Info>>(null as never);
  reader.current ??= new InfoReader<Info>((id, signal) => inspect(base, id, signal), () => redraw(n => n + 1), id => chosenIds.current.has(id));
  useEffect(() => () => reader.current.stop(), []);
  // Files are read four at a time as they are ticked, so the sizes and the choices below follow the selection.
  useEffect(() => { void reader.current.read(chosenKey ? chosenKey.split(',') : []); }, [chosenKey]);
  const { infos, failed } = reader.current;
  // The tracks and picture height come from the tallest picked file that has been read; the first ticked file is not special.
  const refId = referenceId(chosenItems, infos), refItem = items.find(item => item.id === refId), refInfo = refId ? infos.get(refId) : undefined;
  const startPreferences = useRef(preferences); startPreferences.current = preferences;
  const shown = useRef<Info | null>(null), tierIds = useRef<string[]>([]);
  useEffect(() => {
    if (!refInfo || !refItem) return;
    const before = shown.current; shown.current = refInfo;
    const preferred = offlineStart(refInfo, choiceFor(startPreferences.current, trackKey(refItem), refItem.id), startPreferences.current);
    const initial = legacy ? { ...preferred, burn: null } : preferred; // Without burning, the start has no burned track either, so saving does not record "subtitles off" for the title.
    setStart(initial);
    setChoice(now => before ? remapChoice(before, refInfo, now, initial, tierIds.current) : { ...initial, quality: 'original' });
  }, [refInfo]); // eslint-disable-line react-hooks/exhaustive-deps
  // Several audio tracks can be kept only on a server that advertises it (api 3; older ones take one). One always stays picked; the track the player opens with leads.
  const chosen = [choice.audio, ...choice.extraAudio ?? []].filter((index): index is number => index != null);
  const toggleAudio = (index: number) => {
    if (!refInfo) return;
    if (!multiAudio) return setChoice({ ...choice, audio: index, extraAudio: [] });
    const now = chosen.includes(index) ? (chosen.length > 1 ? chosen.filter(kept => kept !== index) : chosen) : [...chosen, index];
    const order = refInfo.audio.map(track => track.index).filter(kept => now.includes(kept));
    const lead = start.audio != null && now.includes(start.audio) ? start.audio : order[0];
    setChoice({ ...choice, audio: lead, extraAudio: order.filter(kept => kept !== lead) });
  };
  const tiers = refInfo?.video ? qualityOptions(refInfo.video, multiAudio) : []; // 1440p arrives with api 3, like several audio tracks
  tierIds.current = tiers.map(tier => tier.id);
  const dropped = refInfo ? refInfo.audio.filter(track => !chosen.includes(track.index)) : [];
  const sized = (tier: { id: string; label: string }) => tierLabel(tier, refInfo?.video?.height, chosenItems, dropped, Math.max(0, chosen.length - 1));
  const bitmaps = legacy ? [] : refInfo?.embedded.filter(track => track.bitmap) ?? [];
  const text = refInfo ? subtitleTracks(refInfo).filter(isTextCaption).map(name) : [];
  const failedIds = chosenItems.filter(item => failed.has(item.id)).map(item => item.id), readCount = reader.current.settled(chosenItems.map(item => item.id));
  const reading = chosenItems.length > readCount;

  async function confirm() {
    if (phase !== 'idle' || !chosenItems.length) return;
    setPhase('reading'); setError('');
    try {
      await reader.current.read(chosenItems.map(item => item.id), { retry: true });
      const ready = chosenItems.filter(item => infos.has(item.id)), unread = chosenItems.filter(item => !infos.has(item.id));
      if (unread.every(item => !failed.has(item.id)) && unread.length) return setPhase('idle'); // stopped by Cancel
      if (!ready.length || !refInfo || !refItem) { setError(failure(failed.get(unread[0]?.id), 'Could not read the tracks.')); return setPhase('idle'); }
      // A taller file read just now changes the tracks and sizes shown; they are checked once more before anything is queued.
      if (referenceId(ready, infos) !== refId) { setError('The tracks changed with the episodes just read. Check them, then start again.'); return setPhase('idle'); }
      const burn = bitmaps.find(track => track.index === choice.burn);
      const audio = chosen.map(index => refInfo.audio.find(track => track.index === index)).filter(track => track !== undefined);
      const choices = new Map<string, OfflineChoice>();
      for (const item of ready) {
        if (item.id === refId) { choices.set(item.id, choice); continue; }
        const own = infos.get(item.id)!;
        const [lead = null, ...extraAudio] = [...new Set(audio.map(track => matchOfflineTrack(own.audio, track)?.index).filter(index => index != null))];
        choices.set(item.id, { audio: lead, extraAudio, burn: matchOfflineTrack(own.embedded.filter(track => track.bitmap), burn)?.index ?? null, quality: own.video ? choice.quality : 'original' });
      }
      setPhase('writing');
      await save(ready, choices);
      const patch = offlineTrackPatch(refInfo, start, choice, refItem.id);
      if (patch) onTracks(trackKey(refItem), patch);
      if (!unread.length) return close();
      // What was read is queued; only the files that could not be read stay ticked, for a retry.
      setPickedIds(new Set(unread.map(item => item.id)));
      setError(`Started ${ready.length}. ${unread.length === 1 ? '1 episode' : `${unread.length} episodes`} couldn’t be read; Start tries them again, or untick them.`);
      setPhase('idle');
    } catch (reason) {
      setError(failure(reason, 'Could not start the download.'));
      setPhase('idle');
    }
  }
  const stopReading = () => { reader.current.stop(); setPhase('idle'); };
  const leave = () => { if (phase === 'writing') return; reader.current.stop(); close(); };

  const labels = useMemo(() => new Map(items.map(item => [item.id, { id: item.id, episode: item, code: episodeCode(item), title: episodeTitle(data, item) } as Row])), [items, data]);
  const sections: Section[] = picker ? seasons.map(season => ({ season, data: opened.has(String(season.key)) ? season.episodes.map(item => labels.get(item.id)!) : [] })) : [];
  const busy = phase !== 'idle';
  const header = <View style={{ gap: 12, paddingBottom: picker ? 8 : 0 }}>
    <View style={t.sectionHeading}><Text accessibilityRole="header" style={t.sectionTitle}>Save offline</Text><IconButton name="close" label="Close offline choices" disabled={phase === 'writing'} onPress={leave} /></View>
    {picker && <>
      <View style={t.sectionHeading}><Text accessibilityRole="header" style={[t.sectionTitle, { flex: 1 }]}>Episodes</Text><Text style={t.dim}>{`${chosenItems.length} selected`}</Text></View>
      <View style={t.row}>
        <Pill compact label="All" accessibilityLabel="Select every episode" disabled={busy} onPress={() => setPickedIds(setPicked(picked, seasons.flatMap(season => season.free), true))} />
        <Pill compact label="None" accessibilityLabel="Clear the episode selection" disabled={busy} onPress={() => setPickedIds(new Set())} />
      </View>
    </>}
  </View>;
  const footer = <View style={{ gap: 12, marginTop: 12 }}>
    {smart && <SmartKeep rule={smart.rule} onChange={smart.onChange} />}
    {refInfo ? <>
      <Text style={t.muted}>{refInfo.audio.length ? (refInfo.audio.length > 1 && multiAudio ? 'Audio · pick one or more' : 'Audio') : 'No audio tracks'}</Text>
      <View style={[t.row, { flexWrap: 'wrap' }]}>{refInfo.audio.map(track => <Pill key={track.index} label={name(track)} accessibilityLabel={`Audio track: ${name(track)}`} selected={chosen.includes(track.index)} primary={chosen.includes(track.index)} disabled={busy} onPress={() => toggleAudio(track.index)} />)}</View>
      {bitmaps.length > 0 && <><Text style={t.muted}>Burn bitmap subtitles into the video</Text><View style={[t.row, { flexWrap: 'wrap' }]}>
        <Pill label="None" accessibilityLabel="Do not burn subtitles into the video" selected={choice.burn === null} primary={choice.burn === null} disabled={busy} onPress={() => setChoice({ ...choice, burn: null })} />
        {bitmaps.map(track => <Pill key={track.index} label={name(track)} accessibilityLabel={`Burn subtitles: ${name(track)}`} selected={choice.burn === track.index} primary={choice.burn === track.index} disabled={busy} onPress={() => setChoice({ ...choice, burn: track.index })} />)}
      </View></>}
      {refInfo.video && !legacy && (tiers.length > 1 ? <><Text style={t.muted}>Size preset</Text><View style={[t.row, { flexWrap: 'wrap' }]}>
        {tiers.map(tier => { const label = sized(tier); return <Pill key={tier.id} label={label} accessibilityLabel={`Size preset: ${label}`} selected={choice.quality === tier.id} primary={choice.quality === tier.id} disabled={busy} onPress={() => setChoice({ ...choice, quality: tier.id })} />; })}
      </View></> : <Text style={t.muted}>{`Size · ${sized(tiers[0] ?? { id: 'original', label: 'Original' })} (nothing smaller to choose)`}</Text>)}
      <Text style={t.muted}>{text.length ? `Selectable text subtitles · ${text.join(', ')}` : 'No text subtitles'}</Text>
    </> : !chosenItems.length ? <Text style={t.muted}>{picker ? 'Pick an episode to choose its tracks and size.' : 'Nothing left to save here.'}</Text>
      : failedIds.length === chosenItems.length ? null : <ActivityIndicator color={colors.text} />}
    {reading && !!chosenItems.length && <Text accessibilityLiveRegion="polite" style={t.dim}>{`Reading episodes · ${readCount} of ${chosenItems.length}`}</Text>}
    {failedIds.length > 0 && <View style={{ gap: 8 }}>
      <Text accessibilityRole="alert" style={t.text}>{failedIds.length === 1 && !picker ? failure(failed.get(failedIds[0]), 'Could not read the tracks.') : `${failedIds.length === 1 ? '1 episode' : `${failedIds.length} episodes`} couldn’t be read. Retry, or untick them.`}</Text>
      <Pill compact label="Retry" accessibilityLabel="Read the failed episodes again" disabled={busy} onPress={() => void reader.current.read(failedIds, { retry: true })} />
    </View>}
    {picker && <Text style={t.muted}>Tracks shown are from the tallest picked episode. Other episodes use matching tracks where available, their first audio otherwise, and include their available text subtitles.</Text>}
    {!!error && <Text accessibilityRole="alert" style={t.text}>{error}</Text>}
    {phase === 'reading' && <Pill label={`Cancel · reading ${readCount} of ${chosenItems.length}`} accessibilityLabel="Stop reading and go back" onPress={stopReading} />}
    <Pill label={phase === 'idle' ? 'Start download' : 'Preparing…'} primary disabled={busy || !chosenItems.length || (!refInfo && !failedIds.length)} onPress={() => void confirm()} />
  </View>;
  return <Modal visible animationType={reduce ? 'none' : 'slide'} presentationStyle="pageSheet" onRequestClose={leave}>
    <SectionList<Row, Section> style={{ flex: 1, backgroundColor: colors.ground }} contentContainerStyle={{ padding: 18, paddingTop: insets.top + 18, paddingBottom: insets.bottom + 24 }} sections={sections} keyExtractor={row => row.id} stickySectionHeadersEnabled={false}
      extraData={[picked, savedIds, savingIds, cappedIds, opened, phase, failed.size]} initialNumToRender={14} windowSize={7} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={header} ListFooterComponent={footer}
      renderSectionHeader={({ section: { season } }) => {
        const { have, of, mode } = seasonState(season, picked), open = opened.has(String(season.key)), state = of ? `${have} of ${of}` : 'Saved';
        const toggle = () => setOpened(prev => { const next = new Set(prev); if (!next.delete(String(season.key))) next.add(String(season.key)); return next; });
        return <View style={s.season}>
          <Pressable accessibilityRole="checkbox" accessibilityLabel={`Select ${season.label}`} accessibilityState={{ checked: mode === 'all' ? true : mode === 'some' ? 'mixed' : false, disabled: !of || busy }} disabled={!of || busy}
            onPress={() => setPickedIds(setPicked(picked, season.free, mode !== 'all'))} style={[s.touch, !of && { opacity: .4 }]}>
            <View style={[s.box, mode !== 'none' && s.boxOn]}>{mode === 'all' ? <Icon name="check" size={16} color={colors.onPrimary} /> : mode === 'some' ? <View style={s.mixed} /> : null}</View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`${season.label}, ${state}, ${open ? 'collapse' : 'expand'}`} accessibilityState={{ expanded: open }} onPress={toggle} style={s.seasonName}>
            <Text style={[t.text, { flex: 1, fontFamily: fonts.medium }]}>{season.label}</Text><Text style={t.dim}>{state}</Text>
          </Pressable>
        </View>;
      }}
      renderItem={({ item: row }) => {
        const on = picked.has(row.id), done = !!savedIds?.has(row.id), lock = locked(row.id), waiting = !!cappedIds?.has(row.id) && !done, bad = failed.has(row.id);
        const note = done ? 'Saved' : lock ? 'Saving…' : waiting ? 'Waiting for space' : bad && on ? 'Couldn’t read' : '';
        return <Pressable accessibilityRole="checkbox" accessibilityLabel={`${row.code} ${row.title}${note ? `, ${note.replace('…', '').toLowerCase()}` : ''}`} accessibilityState={{ checked: on && !lock, disabled: lock || busy }} disabled={lock || busy}
          onPress={() => setPickedIds(setPicked(picked, [row.episode], !on))} style={[s.episode, lock && { opacity: .5 }]}>
          <View style={[s.box, on && !lock && s.boxOn]}>{on && !lock && <Icon name="check" size={16} color={colors.onPrimary} />}</View>
          <Text style={s.code}>{row.code}</Text><Text numberOfLines={1} style={[t.text, { flex: 1 }]}>{row.title}</Text>
          {!!note && <Text style={t.dim}>{note}</Text>}
        </Pressable>;
      }} />
  </Modal>;
}

const s = themed(() => StyleSheet.create({
  season: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderColor: colors.hairline, backgroundColor: colors.ground },
  touch: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center', marginLeft: -11 }, seasonName: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
  episode: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingLeft: 2 },
  box: { width: 22, height: 22, borderRadius: 7, borderWidth: 1, borderColor: colors.hairlineStrong, alignItems: 'center', justifyContent: 'center' }, boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  mixed: { width: 10, height: 2, borderRadius: 1, backgroundColor: colors.onPrimary }, code: { color: colors.dim, fontFamily: fonts.mono, fontSize: 12, minWidth: 52 },
}));
