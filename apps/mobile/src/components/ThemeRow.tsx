import { FocusPressable as Pressable } from './TvFocus';
import { StyleSheet, Text, View } from 'react-native';
import { setMotionChoice, useMotionChoice } from '../lib/motion-choice';
import { setThemeChoice, useThemeChoice } from '../lib/theme-choice';
import { colors, fonts, themed } from '../theme';
import { styles as t } from './Matro';

/** The artboard's segmented control: a quiet track, the chosen segment filled. 38 dp drawn, 44 dp to touch. */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return <View style={{ gap: 10 }}>
    <Text style={t.dim}>{label}</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={s.track}>
      {options.map(([id, name]) => <Pressable key={id} accessibilityRole="radio" accessibilityState={{ checked: value === id }} onPress={() => onChange(id)} hitSlop={{ top: 3, bottom: 3 }}
        style={({ pressed }) => [s.segment, value === id && { backgroundColor: colors.primary }, pressed && { opacity: .68 }]}>
        <Text style={[s.label, value === id && { color: colors.onPrimary }]}>{name}</Text>
      </Pressable>)}
    </View>
  </View>;
}

/** Same Theme and Motion choices as the browser app's footer. */
export function ThemeRow() {
  const theme = useThemeChoice(), motion = useMotionChoice();
  return <View style={{ gap: 14 }}>
    <Segmented label="Theme" value={theme} onChange={setThemeChoice} options={[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]} />
    <Segmented label="Motion" value={motion} onChange={setMotionChoice} options={[['system', 'System'], ['on', 'On'], ['off', 'Off']]} />
  </View>;
}

const s = themed(() => StyleSheet.create({
  track: { flexDirection: 'row', gap: 2, padding: 3, borderRadius: 999, backgroundColor: colors.segmentTrack },
  segment: { flex: 1, minHeight: 44, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  label: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
}));
