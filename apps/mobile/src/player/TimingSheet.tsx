import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { isAndroidTv } from '../components/TvFocus';
import { colors, fonts, themed } from '../theme';
import { HoldStepper } from './HoldStepper';
import { chrome } from './playerTheme';
import { delayLabel, previewFontSize, sizeLabel } from './playerView';
import { Chip, ChipRow, Label, Pad } from './sheetParts';
import { SubtitlePositionControls } from './SubtitlePositionControls';
import { SubtitleStyleControls } from './SubtitleStyleControls';
import { clampSubtitleSize, resetSubtitleSize, subtitleSizeRange, subtitleTextStyle, type SubtitleStyle } from './subtitleStyle';
import type { SubtitlePosition } from './subtitlePosition';

type Props = {
  delay: number; onDelay: (delay: number) => void; audioDelay: number; onAudioDelay?: (delay: number) => void;
  size: number; onSize: (size: number) => void; bitmap: boolean;
  position: SubtitlePosition; onPosition: (position: SubtitlePosition) => void; style: SubtitleStyle; onStyle: (change: Partial<SubtitleStyle>) => void;
};

/** Subtitle and audio delay, then caption size, position and style: the "Timing & style" view of Audio and subtitles. */
export function TimingSheet({ delay, onDelay, audioDelay, onAudioDelay, size, onSize, bitmap, position, onPosition, style, onStyle }: Props) {
  const [draft, setDraft] = useState<number | null>(null), shown = draft ?? size;
  return <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false}>
    <Label>Timing</Label>
    <Pad>
      <HoldStepper label="Subtitle delay" value={delayLabel(delay)} minusLabel="Subtitles earlier by 0.1 seconds" plusLabel="Subtitles later by 0.1 seconds" onStep={direction => onDelay(delay + direction * .1)} onReset={delay ? () => onDelay(0) : undefined} />
      {onAudioDelay ? <HoldStepper label="Audio delay" value={delayLabel(audioDelay)} minusLabel="Audio earlier by 0.1 seconds" plusLabel="Audio later by 0.1 seconds" onStep={direction => onAudioDelay(audioDelay + direction * .1)} onReset={audioDelay ? () => onAudioDelay(0) : undefined} />
        : <Text style={s.note}>Audio delay is not available for this copy.</Text>}
    </Pad>
    <Label>Size</Label>
    <Pad>
      {bitmap ? <Text style={s.note}>Size is available for text subtitles.</Text> : <>
        <View style={s.sizeRow}>
          {isAndroidTv ? <HoldStepper label="Subtitle size" value={sizeLabel(size)} minusLabel="Decrease subtitle size" plusLabel="Increase subtitle size" onStep={direction => onSize(clampSubtitleSize(size + direction * subtitleSizeRange.step))} /> : <>
            <Slider accessibilityLabel="Subtitle size" accessibilityValue={{ text: sizeLabel(shown) }} style={{ flex: 1, height: 44 }} minimumValue={subtitleSizeRange.min} maximumValue={subtitleSizeRange.max} step={subtitleSizeRange.step} value={size} minimumTrackTintColor={colors.primary} maximumTrackTintColor={chrome.track} thumbTintColor={colors.primary}
              onValueChange={setDraft} onSlidingComplete={value => { setDraft(null); onSize(value); }} />
            <Text style={s.readout}>{sizeLabel(shown)}</Text></>}
        </View>
        <View style={s.preview}><Text style={[s.sample, subtitleTextStyle(style, colors.ground), { fontSize: previewFontSize(shown), lineHeight: Math.round(previewFontSize(shown) * 1.35) }]}>Sample caption</Text></View>
        {size !== 1 ? <ChipRow><Chip label="Reset" accessibilityLabel="Reset subtitle size" onPress={() => { setDraft(null); onSize(resetSubtitleSize()); }} /></ChipRow> : null}
      </>}
    </Pad>
    <Label>Position</Label>
    <Pad>{bitmap ? <Text style={s.note}>Position is available for text subtitles.</Text> : <SubtitlePositionControls position={position} onChange={onPosition} />}</Pad>
    <Label>Style</Label>
    <Pad><SubtitleStyleControls style={style} onChange={onStyle} disabled={bitmap} /></Pad>
    {bitmap ? <Pad><Text style={s.note}>Image subtitles are part of the picture. Track or delay changes briefly reload playback.</Text></Pad> : null}
  </ScrollView>;
}

const s = themed(() => StyleSheet.create({
  note: { color: colors.muted, fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 19 },
  sizeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 }, readout: { minWidth: 52, flexShrink: 0, paddingRight: 2, textAlign: 'right', color: colors.text, fontFamily: fonts.mono, fontSize: 13 },
  preview: { minHeight: 76, borderRadius: 12, backgroundColor: chrome.video, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, overflow: 'hidden' },
  sample: { color: colors.primary, fontFamily: fonts.medium, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 3, textAlign: 'center' },
}));
