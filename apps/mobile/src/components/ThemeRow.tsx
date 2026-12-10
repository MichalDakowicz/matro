import { FocusPressable as Pressable } from './TvFocus';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { setMotionChoice, useMotionChoice } from '../lib/motion-choice';
import { setThemeChoice, useThemeChoice } from '../lib/theme-choice';
import { colors, fonts, themed } from '../theme';

/** The web settings' segmented control: a quiet track, the chosen segment filled. 38 dp drawn, 44 dp to touch. A long list scrolls inside its track. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled, scroll }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void; disabled?: boolean; scroll?: boolean }) {
  const segments = options.map(([id, name]) => <Pressable key={id} accessibilityRole="radio" accessibilityState={{ checked: value === id, disabled: !!disabled }} disabled={disabled} onPress={() => onChange(id)} hitSlop={{ top: 3, bottom: 3 }}
    style={({ pressed }) => [s.segment, value === id && { backgroundColor: colors.primary }, pressed && { opacity: .68 }, disabled && { opacity: .4 }]}>
    <Text style={[s.label, value === id && { color: colors.onPrimary }]}>{name}</Text>
  </Pressable>);
  if (scroll) return <ScrollView horizontal accessibilityRole="radiogroup" accessibilityLabel={label} showsHorizontalScrollIndicator={false} style={s.scroll} contentContainerStyle={[s.track, s.fill]}>{segments}</ScrollView>;
  return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[s.track, { alignSelf: 'flex-start', maxWidth: '100%' }]}>{segments}</View>;
}
/** Same Theme and Motion choices as the browser app, one control each (the settings row names it). */
export const ThemeChoiceControl = () => <Segmented label="Theme" value={useThemeChoice()} onChange={setThemeChoice} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} />;
export const MotionChoiceControl = () => <Segmented label="Motion" value={useMotionChoice()} onChange={setMotionChoice} options={[['system', 'System'], ['on', 'On'], ['off', 'Off']]} />;

const s = themed(() => StyleSheet.create({
  track: { flexDirection: 'row', gap: 2, padding: 3, borderRadius: 999, backgroundColor: colors.segmentTrack },
  // The content is at least as wide as the tray, so options that fit share it evenly and only a longer list scrolls.
  fill: { flexGrow: 1 },
  scroll: { flexGrow: 0, borderRadius: 999, backgroundColor: colors.segmentTrack },
  segment: { paddingHorizontal: 14, flex: 1, minHeight: 44, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
}));
