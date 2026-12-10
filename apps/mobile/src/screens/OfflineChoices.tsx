import { useReduceMotion } from '../components/Motion';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable } from '../components/TvFocus';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, IconButton, Pill, styles as t } from '../components/Matro';
import { SmartKeep } from '../components/SmartSaves';
import { inspect, type Info, type Item, type Library, type TrackPreference } from '../lib/server';
import type { SmartRule } from '../../../../packages/core/client/smart-plan.js';
import { episodeTitle } from '../lib/episodes';
import { initialPicked, saveSeasons, seasonState, setPicked, tierLabel } from '../lib/save-picker';
import type { OfflineChoice } from '../lib/offline';
import { colors, fonts, themed } from '../theme';
import { episodeCode, languageName, offlineStart, offlineTrackPatch, subtitleTracks, trackKey } from '../../../../packages/core/client/library';
import { isTextCaption, matchOfflineTrack } from '../../../../packages/core/client/offline-rules.js';
import { qualityOptions } from '../../../../packages/core/client/quality.js';
import { failure } from '../lib/network-errors';

const name = (track: { language: string; title?: string }) => [languageName(track.language), track.title].filter(Boolean).join(' · ');

// `legacy`: a server up to 0.7.12 ignores burned subtitles and size presets, so only the audio track is offered.
export default function OfflineChoices({ base, items, wanted, data, savedIds, savingIds, legacy = false, multiAudio = false, smart, close, save, onTracks }: {
  base: string; /** Every file the title offers; a show gets the season-grouped episode picker. */ items: Item[]; /** What starts ticked. */ wanted: Item[]; data: Library; savedIds?: ReadonlySet<string>; savingIds?: ReadonlySet<string>;
  legacy?: boolean; multiAudio?: boolean; /** Keeping the next episodes saved, for a show. */ smart?: { rule?: SmartRule; onChange: (rule: SmartRule | null) => void };
  close: () => void; save: (picked: Item[], choices: Map<string, OfflineChoice>) => Promise<void>;
  onTracks: (key: string, patch: TrackPreference) => void;
}) {
  const preferences = data.preferences;
  const insets = useSafeAreaInsets(), reduce = useReduceMotion();
  const [first, setFirst] = useState<Info | null>(null), [error, setError] = useState('');
  const [choice, setChoice] = useState<OfflineChoice>({ audio: null, burn: null, quality: 'original' });
  const [saving, setSaving] = useState(false), [start, setStart] = useState<ReturnType<typeof offlineStart>>({ audio: null, burn: null });
  const locked = (id: string) => !!savedIds?.has(id) || !!savingIds?.has(id);
  const seasons = saveSeasons(items, locked), picker = items.length > 1;
  const [picked, setPickedIds] = useState(() => initialPicked(wanted, locked)), [opened, setOpened] = useState<Set<string>>(() => new Set(seasons.filter(season => seasons.length === 1 || season.free.some(item => picked.has(item.id))).map(season => String(season.key))));
  // Tracks and sizes come from the first episode the viewer opened this for; the others are matched to it when saving.
  const source = useRef(wanted.find(item => !locked(item.id)) ?? items.find(item => !locked(item.id)) ?? items[0]).current;
  const firstId = source.id, key = trackKey(source);
  const chosenItems = items.filter(item => picked.has(item.id));
  // The starting tracks are read once per title, so a later library refresh does not undo the viewer's picks.
  const startPreferences = useRef(preferences); startPreferences.current = preferences;
  useEffect(() => {
    const run = new AbortController();
    setFirst(null); setError('');
    void inspect(base, firstId, run.signal).then(info => {
      if (run.signal.aborted) return;
      const preferred = offlineStart(info, startPreferences.current.tracks?.[key], startPreferences.current);
      // Without burning, the start has no burned track either, so saving does not record "subtitles off" for the title.
      const initial = legacy ? { ...preferred, burn: null } : preferred;
      setStart(initial); setChoice({ ...initial, quality: 'original' });
      setFirst(info);
    }).catch(reason => { if (!run.signal.aborted) setError(failure(reason)); });
    return () => run.abort();
  }, [base, firstId, key, legacy]);
  // Several audio tracks can be kept only on a server that advertises it (api 3; older ones take one). One always stays picked; the track the player opens with leads.
  const chosen = [choice.audio, ...choice.extraAudio ?? []].filter((index): index is number => index != null);
  const toggleAudio = (index: number) => {
    if (!first) return;
    if (!multiAudio) return setChoice({ ...choice, audio: index, extraAudio: [] });
    const now = chosen.includes(index) ? (chosen.length > 1 ? chosen.filter(kept => kept !== index) : chosen) : [...chosen, index];
    const order = first.audio.map(track => track.index).filter(kept => now.includes(kept));
    const lead = start.audio != null && now.includes(start.audio) ? start.audio : order[0];
    setChoice({ ...choice, audio: lead, extraAudio: order.filter(kept => kept !== lead) });
  };
  const tiers = first?.video ? qualityOptions(first.video, multiAudio) : []; // 1440p arrives with api 3, like several audio tracks
  const dropped = first ? first.audio.filter(track => !chosen.includes(track.index)) : [];
  const sized = (tier: { id: string; label: string }) => tierLabel(tier, first?.video?.height, chosenItems, dropped, Math.max(0, chosen.length - 1));
  const bitmaps = legacy ? [] : first?.embedded.filter(track => track.bitmap) ?? [];
  const text = first ? subtitleTracks(first).filter(isTextCaption).map(name) : [];
  async function confirm() {
    if (!first || saving || !chosenItems.length) return;
    setSaving(true); setError('');
    try {
      const audio = chosen.map(index => first.audio.find(track => track.index === index)).filter(track => track !== undefined);
      const burn = bitmaps.find(track => track.index === choice.burn);
      const choices = new Map<string, OfflineChoice>();
      for (const item of chosenItems) {
        if (item.id === source.id) { choices.set(item.id, choice); continue; }
        const info = await inspect(base, item.id);
        const [lead = null, ...extraAudio] = [...new Set(audio.map(track => matchOfflineTrack(info.audio, track)?.index).filter(index => index != null))];
        choices.set(item.id, {
          audio: lead, extraAudio,
          burn: matchOfflineTrack(info.embedded.filter(track => track.bitmap), burn)?.index ?? null,
          quality: info.video ? choice.quality : 'original',
        });
      }
      await save(chosenItems, choices);
      const patch = offlineTrackPatch(first, start, choice);
      if (patch) onTracks(key, patch);
    } catch (reason) {
      setError(failure(reason, 'Could not start the download.'));
      setSaving(false);
    }
  }
  return <Modal visible animationType={reduce ? 'none' : 'slide'} presentationStyle="pageSheet" onRequestClose={() => { if (!saving) close(); }}>
    <ScrollView style={{ flex: 1, backgroundColor: colors.ground }} contentContainerStyle={{ padding: 18, paddingTop: insets.top + 18, paddingBottom: insets.bottom + 24, gap: 12 }}>
      <View style={t.sectionHeading}><Text accessibilityRole="header" style={t.sectionTitle}>Save offline</Text><IconButton name="close" label="Close offline choices" disabled={saving} onPress={close} /></View>
      {picker && <View style={{ gap: 8 }}>
        <View style={t.sectionHeading}><Text accessibilityRole="header" style={[t.sectionTitle, { flex: 1 }]}>Episodes</Text><Text style={t.dim}>{`${picked.size} selected`}</Text></View>
        <View style={t.row}>
          <Pill compact label="All" accessibilityLabel="Select every episode" disabled={saving} onPress={() => setPickedIds(setPicked(picked, seasons.flatMap(season => season.free), true))} />
          <Pill compact label="None" accessibilityLabel="Clear the episode selection" disabled={saving} onPress={() => setPickedIds(new Set())} />
        </View>
        {seasons.map(season => {
          const { have, of, mode } = seasonState(season, picked), open = opened.has(String(season.key));
          const toggle = () => setOpened(prev => { const next = new Set(prev); if (!next.delete(String(season.key))) next.add(String(season.key)); return next; });
          return <View key={String(season.key)} style={s.season}>
            <View style={s.seasonHead}>
              <Pressable accessibilityRole="checkbox" accessibilityLabel={`Select ${season.label}`} accessibilityState={{ checked: mode === 'all' ? true : mode === 'some' ? 'mixed' : false, disabled: !of || saving }} disabled={!of || saving} hitSlop={6}
                onPress={() => setPickedIds(setPicked(picked, season.free, mode !== 'all'))} style={[s.box, mode !== 'none' && s.boxOn, !of && { opacity: .4 }]}>{mode === 'all' ? <Icon name="check" size={16} color={colors.onPrimary} /> : mode === 'some' ? <View style={s.mixed} /> : null}</Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={`${season.label}, ${open ? 'collapse' : 'expand'}`} accessibilityState={{ expanded: open }} onPress={toggle} style={s.seasonName}>
                <Text style={[t.text, { flex: 1, fontFamily: fonts.medium }]}>{season.label}</Text><Text style={t.dim}>{of ? `${have} of ${of}` : 'Saved'}</Text>
              </Pressable>
            </View>
            {open && season.episodes.map(episode => {
              const on = picked.has(episode.id), lock = locked(episode.id);
              return <Pressable key={episode.id} accessibilityRole="checkbox" accessibilityLabel={`${episodeCode(episode)} ${episodeTitle(data, episode)}`} accessibilityState={{ checked: on, disabled: lock || saving }} disabled={lock || saving}
                onPress={() => setPickedIds(setPicked(picked, [episode], !on))} style={[s.episode, lock && { opacity: .5 }]}>
                <View style={[s.box, on && s.boxOn]}>{on && <Icon name="check" size={16} color={colors.onPrimary} />}</View>
                <Text style={s.code}>{episodeCode(episode)}</Text><Text numberOfLines={1} style={[t.text, { flex: 1 }]}>{episodeTitle(data, episode)}</Text>
                {lock && <Text style={t.dim}>{savedIds?.has(episode.id) ? 'Saved' : 'Saving…'}</Text>}
              </Pressable>;
            })}
          </View>;
        })}
        {smart && <View style={{ marginTop: 10 }}><SmartKeep rule={smart.rule} onChange={smart.onChange} /></View>}
      </View>}
      {first ? <>
        <Text style={t.muted}>{first.audio.length ? (first.audio.length > 1 && multiAudio ? 'Audio · pick one or more' : 'Audio') : 'No audio tracks'}</Text>
        <View style={[t.row, { flexWrap: 'wrap' }]}>{first.audio.map(track => <Pill key={track.index} label={name(track)} accessibilityLabel={`Audio track: ${name(track)}`} selected={chosen.includes(track.index)} primary={chosen.includes(track.index)} disabled={saving} onPress={() => toggleAudio(track.index)} />)}</View>
        {bitmaps.length > 0 && <><Text style={t.muted}>Burn bitmap subtitles into the video</Text><View style={[t.row, { flexWrap: 'wrap' }]}>
          <Pill label="None" accessibilityLabel="Do not burn subtitles into the video" selected={choice.burn === null} primary={choice.burn === null} disabled={saving} onPress={() => setChoice({ ...choice, burn: null })} />
          {bitmaps.map(track => <Pill key={track.index} label={name(track)} accessibilityLabel={`Burn subtitles: ${name(track)}`} selected={choice.burn === track.index} primary={choice.burn === track.index} disabled={saving} onPress={() => setChoice({ ...choice, burn: track.index })} />)}
        </View></>}
        {first.video && !legacy && (tiers.length > 1 ? <><Text style={t.muted}>Size preset</Text><View style={[t.row, { flexWrap: 'wrap' }]}>
          {tiers.map(tier => <Pill key={tier.id} label={sized(tier)} accessibilityLabel={`Size preset: ${sized(tier)}`} selected={choice.quality === tier.id} primary={choice.quality === tier.id} disabled={saving} onPress={() => setChoice({ ...choice, quality: tier.id })} />)}
        </View></> : <Text style={t.muted}>{`Size · ${sized(tiers[0] ?? { id: 'original', label: 'Original' })} (nothing smaller to choose)`}</Text>)}
        <Text style={t.muted}>{text.length ? `Selectable text subtitles · ${text.join(', ')}` : 'No text subtitles'}</Text>
        {picker && <Text style={t.muted}>Tracks shown are from the first episode. Other episodes use matching tracks where available, their first audio otherwise, and include their available text subtitles.</Text>}
        <Pill label={saving ? 'Preparing…' : 'Start download'} primary disabled={saving || !chosenItems.length} onPress={() => void confirm()} />
      </> : !error && <ActivityIndicator color={colors.text} />}
      {!!error && <Text accessibilityRole="alert" style={t.text}>{error}</Text>}
    </ScrollView>
  </Modal>;
}

const s = themed(() => StyleSheet.create({
  season: { borderTopWidth: 1, borderColor: colors.hairline }, seasonHead: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  seasonName: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 },
  episode: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingLeft: 2 },
  box: { width: 22, height: 22, borderRadius: 7, borderWidth: 1, borderColor: colors.hairlineStrong, alignItems: 'center', justifyContent: 'center' }, boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  mixed: { width: 10, height: 2, borderRadius: 1, backgroundColor: colors.onPrimary }, code: { color: colors.dim, fontFamily: fonts.mono, fontSize: 12, minWidth: 52 },
}));
