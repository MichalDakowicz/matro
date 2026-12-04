import { StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { isAndroidTv } from '../components/TvFocus';
import { styles as t } from '../components/Matro';
import { colors, fonts, themed } from '../theme';
import { HoldStepper } from './HoldStepper';
import { chrome } from './playerTheme';
import { Chip } from './sheetParts';
import { isBoosted, stepVolume, volumeLabel, VOLUME_STEP } from './volume';

/** 0–100% is the player's own volume; on Android the last stretch to 150% is a marked Boost segment. */
export function VolumeControl({ volume, max, onChange, muted, onMute }: { volume: number; max: number; muted: boolean; onMute: () => void; onChange: (volume: number, save: boolean) => void }) {
  const boosted = isBoosted(volume), readout = muted ? 'Muted' : `${volumeLabel(volume)}${boosted ? ' · Boost' : ''}`;
  return <View>
    <View style={s.sizeRow}>
      {isAndroidTv ? <HoldStepper label="Volume" value={readout} minusLabel="Lower volume" plusLabel="Raise volume" onStep={direction => onChange(stepVolume(volume, direction, max), true)} onReset={boosted ? () => onChange(1, true) : undefined} /> : <><Slider accessibilityLabel="Volume" accessibilityValue={{ text: readout }} style={{ flex: 1, height: 44 }} minimumValue={0} maximumValue={max} step={VOLUME_STEP} value={volume} minimumTrackTintColor={colors.primary} maximumTrackTintColor={chrome.track} thumbTintColor={colors.primary}
        onValueChange={value => onChange(value, false)} onSlidingComplete={value => onChange(value, true)} />
      <Text style={s.readout}>{muted ? readout : volumeLabel(volume)}</Text></>}
    </View>
    {max > 1 && <View style={s.boostScale} importantForAccessibility="no-hide-descendants">
      <View style={{ flex: 1 / (max - 1) }} />
      <View style={[s.boostSegment, boosted && s.boostOn]}><Text style={[s.boostLabel, boosted && { color: colors.text }]}>Boost</Text></View>
    </View>}
    {max > 1 && <Text style={[t.dim, { marginTop: 6 }]}>Above 100% lifts quiet dialogue. Peaks are limited, so loud scenes may sound compressed.</Text>}
    <Chip label={muted ? "Unmute" : "Mute"} selected={muted} onPress={onMute} />
  </View>;
}

const s = themed(() => StyleSheet.create({
  boostScale: { flexDirection: 'row', marginRight: 56 }, boostSegment: { flex: 1, borderTopWidth: 2, borderTopColor: chrome.track, paddingTop: 4 }, boostOn: { borderTopColor: colors.primary },
  boostLabel: { color: colors.dim, fontFamily: fonts.medium, fontSize: 11, letterSpacing: .3 },
  sizeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, readout: { minWidth: 52, flexShrink: 0, paddingRight: 2, textAlign: 'right', color: colors.text, fontFamily: fonts.mono, fontSize: 13 },
}));
