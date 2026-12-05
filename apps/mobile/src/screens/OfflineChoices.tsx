import { useReduceMotion } from '../components/Motion';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton, Pill, styles as t } from '../components/Matro';
import { inspect, type Info, type Item, type Preferences, type TrackPreference } from '../lib/server';
import type { OfflineChoice } from '../lib/offline';
import { colors } from '../theme';
import { languageName, offlineStart, offlineTrackPatch, subtitleTracks, trackKey } from '../../../../packages/core/client/library';
import { isTextCaption, matchOfflineTrack } from '../../../../packages/core/client/offline-rules.js';
import { qualityOptions } from '../../../../packages/core/client/quality.js';
import { failure } from '../lib/network-errors';

const name = (track: { language: string; title?: string }) => [languageName(track.language), track.title].filter(Boolean).join(' · ');

// `legacy`: a server up to 0.7.12 ignores burned subtitles and size presets, so only the audio track is offered.
export default function OfflineChoices({ base, items, preferences, legacy = false, close, save, onTracks }: {
  base: string; items: Item[]; preferences: Preferences; legacy?: boolean; close: () => void; save: (choices: Map<string, OfflineChoice>) => Promise<void>;
  onTracks: (key: string, patch: TrackPreference) => void;
}) {
  const insets = useSafeAreaInsets(), reduce = useReduceMotion();
  const [first, setFirst] = useState<Info | null>(null), [error, setError] = useState('');
  const [choice, setChoice] = useState<OfflineChoice>({ audio: null, burn: null, quality: 'original' });
  const [saving, setSaving] = useState(false), [start, setStart] = useState<ReturnType<typeof offlineStart>>({ audio: null, burn: null });
  const firstId = items[0].id, key = trackKey(items[0]);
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
  const bitmaps = legacy ? [] : first?.embedded.filter(track => track.bitmap) ?? [];
  const text = first ? subtitleTracks(first).filter(isTextCaption).map(name) : [];
  async function confirm() {
    if (!first || saving) return;
    setSaving(true); setError('');
    try {
      const audio = first.audio.find(track => track.index === choice.audio);
      const burn = bitmaps.find(track => track.index === choice.burn);
      const choices = new Map([[items[0].id, choice]]);
      for (const item of items.slice(1)) {
        const info = await inspect(base, item.id);
        choices.set(item.id, {
          audio: matchOfflineTrack(info.audio, audio)?.index ?? null,
          burn: matchOfflineTrack(info.embedded.filter(track => track.bitmap), burn)?.index ?? null,
          quality: info.video ? choice.quality : 'original',
        });
      }
      await save(choices);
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
      {first ? <>
        <Text style={t.muted}>{first.audio.length ? 'Audio' : 'No audio tracks'}</Text>
        <View style={[t.row, { flexWrap: 'wrap' }]}>{first.audio.map(track => <Pill key={track.index} label={name(track)} accessibilityLabel={`Audio track: ${name(track)}`} selected={choice.audio === track.index} primary={choice.audio === track.index} disabled={saving} onPress={() => setChoice({ ...choice, audio: track.index })} />)}</View>
        {bitmaps.length > 0 && <><Text style={t.muted}>Burn bitmap subtitles into the video</Text><View style={[t.row, { flexWrap: 'wrap' }]}>
          <Pill label="None" accessibilityLabel="Do not burn subtitles into the video" selected={choice.burn === null} primary={choice.burn === null} disabled={saving} onPress={() => setChoice({ ...choice, burn: null })} />
          {bitmaps.map(track => <Pill key={track.index} label={name(track)} accessibilityLabel={`Burn subtitles: ${name(track)}`} selected={choice.burn === track.index} primary={choice.burn === track.index} disabled={saving} onPress={() => setChoice({ ...choice, burn: track.index })} />)}
        </View></>}
        {first.video && !legacy && <><Text style={t.muted}>Size preset</Text><View style={[t.row, { flexWrap: 'wrap' }]}>
          {qualityOptions(first.video).map(tier => <Pill key={tier.id} label={tier.label} accessibilityLabel={`Size preset: ${tier.label}`} selected={choice.quality === tier.id} primary={choice.quality === tier.id} disabled={saving} onPress={() => setChoice({ ...choice, quality: tier.id })} />)}
        </View></>}
        <Text style={t.muted}>{text.length ? `Selectable text subtitles · ${text.join(', ')}` : 'No text subtitles'}</Text>
        {items.length > 1 && <Text style={t.muted}>Tracks shown are from the first episode. Other episodes use matching tracks where available, their first audio otherwise, and include their available text subtitles.</Text>}
        <Pill label={saving ? 'Preparing…' : 'Start download'} primary disabled={saving} onPress={() => void confirm()} />
      </> : !error && <ActivityIndicator color={colors.text} />}
      {!!error && <Text accessibilityRole="alert" style={t.text}>{error}</Text>}
    </ScrollView>
  </Modal>;
}
