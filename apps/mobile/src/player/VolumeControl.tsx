import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { isAndroidTv } from '../components/TvFocus';
import { colors, fonts, themed } from '../theme';
import { HoldStepper } from './HoldStepper';
import { chrome } from './playerTheme';
import { Chip, ChipRow, Pad } from './sheetParts';
import { isBoosted, stepVolume, volumeLabel, volumePresets, VOLUME_STEP } from './volume';

/** 0–100% is the player's own volume; on Android the last stretch to 150% is a marked Boost segment, with one-tap presets.
 * Without boost (iOS, older builds) it is the slider and Mute only. */
export function VolumeControl({ volume, max, onChange, muted, onMute }: { volume: number; max: number; muted: boolean; onMute: () => void; onChange: (volume: number, save: boolean) => void }) {
  const boosted = isBoosted(volume), readout = muted ? 'Muted' : `${volumeLabel(volume)}${boosted ? ' · Boost' : ''}`;
  const presets = volumePresets(max);
  // Scrolls like the other views, so a short landscape screen with large text never clips the presets or Mute.
  return <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false}><Pad gap={12}>
    <View style={s.sizeRow}>
      {isAndroidTv ? <HoldStepper label="Volume" value={readout} minusLabel="Lower volume" plusLabel="Raise volume" onStep={direction => onChange(stepVolume(volume, direction, max), true)} onReset={boosted ? () => onChange(1, true) : undefined} /> : <><Slider accessibilityLabel="Volume" accessibilityValue={{ text: readout }} style={{ flex: 1, height: 44 }} minimumValue={0} maximumValue={max} step={VOLUME_STEP} value={volume} minimumTrackTintColor={colors.primary} maximumTrackTintColor={chrome.track} thumbTintColor={colors.primary}
        onValueChange={value => onChange(value, false)} onSlidingComplete={value => onChange(value, true)} />
      <Text style={s.readout}>{muted ? readout : volumeLabel(volume)}</Text></>}
    </View>
    {max > 1 && !isAndroidTv && <View style={s.boostScale} importantForAccessibility="no-hide-descendants">
      <View style={{ flex: 1 / (max - 1) }} />
      <View style={[s.boostSegment, boosted && s.boostOn]}><Text style={[s.boostLabel, boosted && { color: colors.text }]}>Boost</Text></View>
    </View>}
    <ChipRow>
      {presets.map(value => <Chip key={value} label={value > 1 ? `Boost ${volumeLabel(value)}` : volumeLabel(value)} accessibilityLabel={`Volume ${volumeLabel(value)}`}
        selected={!muted && Math.abs(volume - value) < .005} onPress={() => onChange(value, true)} />)}
      <Chip label={muted ? 'Unmute' : 'Mute'} selected={muted} onPress={onMute} />
    </ChipRow>
    {max > 1 && <Text style={s.note}>Above 100% lifts quiet dialogue. Peaks are limited, so loud scenes may sound compressed.</Text>}
  </Pad></ScrollView>;
}

const s = themed(() => StyleSheet.create({
  boostScale: { flexDirection: 'row', marginRight: 60, marginTop: -8 }, boostSegment: { flex: 1, borderTopWidth: 2, borderTopColor: chrome.track, paddingTop: 4 }, boostOn: { borderTopColor: colors.primary },
  boostLabel: { color: colors.dim, fontFamily: fonts.medium, fontSize: 11, letterSpacing: .3 },
  note: { color: colors.dim, fontFamily: fonts.regular, fontSize: 12, lineHeight: 18 },
  sizeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, readout: { minWidth: 52, flexShrink: 0, paddingRight: 2, textAlign: 'right', color: colors.text, fontFamily: fonts.mono, fontSize: 13 },
}));
