import { FocusPressable as Pressable } from './TvFocus';
import { StyleSheet, Text, View } from 'react-native';
import { setMotionChoice, useMotionChoice } from '../lib/motion-choice';
import { setThemeChoice, useThemeChoice } from '../lib/theme-choice';
import { colors, fonts, themed } from '../theme';

/** The artboard's segmented control: a quiet track, the chosen segment filled. 38 dp drawn, 44 dp to touch. */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return <View style={{ gap: 10 }}>
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={s.track}>
      {options.map(([id, name]) => <Pressable key={id} accessibilityRole="radio" accessibilityState={{ checked: value === id }} onPress={() => onChange(id)} hitSlop={{ top: 3, bottom: 3 }}
        style={({ pressed }) => [s.segment, value === id && { backgroundColor: colors.primary }, pressed && { opacity: .68 }]}>
        <Text style={[s.label, value === id && { color: colors.onPrimary }]}>{name}</Text>
      </Pressable>)}
    </View>
  </View>;
}

/** Same Theme and Motion choices as the browser app, one control each (the settings row names it). */
export const ThemeChoiceControl = () => <Segmented label="Theme" value={useThemeChoice()} onChange={setThemeChoice} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} />;
export const MotionChoiceControl = () => <Segmented label="Motion" value={useMotionChoice()} onChange={setMotionChoice} options={[['system', 'System'], ['on', 'On'], ['off', 'Off']]} />;

const s = themed(() => StyleSheet.create({
  track: { flexDirection: 'row', gap: 2, padding: 3, borderRadius: 999, backgroundColor: colors.segmentTrack },
  segment: { flex: 1, minHeight: 44, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
}));
