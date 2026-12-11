import { StyleSheet, Switch, Text, View } from 'react-native';
import { FocusPressable as Pressable } from '../components/TvFocus';
import { Icon, styles as t } from '../components/Matro';
import { chrome } from './playerTheme';
import { colors, fonts, themed } from '../theme';

/** A pill choice with a 44 dp target. */
export function Chip({ label, selected, onPress, disabled, accessibilityLabel }: { label: string; selected?: boolean; onPress: () => void; disabled?: boolean; accessibilityLabel?: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel || label} accessibilityState={{ selected: !!selected, disabled: !!disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.chip, selected && s.chipOn, pressed && { opacity: .68 }, disabled && { opacity: .4 }]}><Text style={[s.chipLabel, selected && { color: colors.onPrimary }]}>{label}</Text></Pressable>;
}

export function SwitchRow({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return <View style={s.switchRow}>
    <View style={{ flex: 1 }}><Text style={t.text}>{label}</Text>{hint ? <Text style={[t.dim, { marginTop: 3 }]}>{hint}</Text> : null}</View>
    <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} trackColor={{ false: colors.hairlineStrong, true: colors.primary }} thumbColor={value ? colors.onPrimary : colors.muted} />
  </View>;
}

/** One menu row, inset from the panel's edges with a rounded press. `selected` makes it a choice (a check on the left and
 * heavier weight); `next` opens another view of the panel. Matches the web player's menu rows. */
export function MenuRow({ label, title, meta, selected, next, disabled, quiet, onPress, accessibilityLabel, preferredFocus }: {
  label: string; title?: string; meta?: string; selected?: boolean; next?: boolean; disabled?: boolean; quiet?: boolean; onPress: () => void; accessibilityLabel?: string; preferredFocus?: boolean }) {
  const choice = selected !== undefined;
  return <Pressable accessibilityRole={choice ? 'radio' : 'button'} accessibilityLabel={accessibilityLabel || [label, title, meta].filter(Boolean).join(', ')}
    accessibilityState={{ checked: choice ? selected : undefined, disabled: !!disabled }} hasTVPreferredFocus={preferredFocus} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.row, quiet && s.rowQuiet, pressed && s.rowDown, disabled && { opacity: .42 }]}>
    {choice && <View style={s.check}>{selected && <Icon name="check" size={16} stroke={2.2} />}</View>}
    <Text numberOfLines={1} style={[s.rowLabel, quiet && s.rowLabelQuiet, selected && s.rowOn]}>{label}{title ? <Text style={s.rowTitle}>{`  ${title}`}</Text> : null}</Text>
    {meta ? <Text numberOfLines={1} style={s.rowMeta}>{meta}</Text> : null}
    {next && <Icon name="chevron" size={14} color={colors.dim} />}
  </Pressable>;
}
/** A small dim label over a group of rows ("Audio", "Your languages"). */
export const Label = ({ children }: { children: string }) => <Text accessibilityRole="header" style={s.label}>{children}</Text>;
/** Content that is not a row (sliders, steppers, notes) lines up with the rows' text. */
export const Pad = ({ children, gap = 10 }: { children: React.ReactNode; gap?: number }) => <View style={[s.pad, { gap }]}>{children}</View>;

export const Section = ({ title, children }: { title: string; children: React.ReactNode }) => <View style={s.section}><Text style={s.sectionLabel}>{title}</Text>{children}</View>;
export const ChipRow = ({ children }: { children: React.ReactNode }) => <View style={s.chips}>{children}</View>;

const s = themed(() => StyleSheet.create({
  chip: { alignSelf: 'flex-start', minHeight: 44, minWidth: 44, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, borderColor: colors.hairlineStrong, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.fill },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary }, chipLabel: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  switchRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12 },
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, borderRadius: 12 },
  rowQuiet: { minHeight: 40 }, rowDown: { backgroundColor: chrome.fillOn },
  check: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, minWidth: 0, color: colors.muted, fontFamily: fonts.medium, fontSize: 14.5 }, rowOn: { color: colors.text, fontFamily: fonts.semibold },
  rowLabelQuiet: { color: colors.dim, fontFamily: fonts.regular, fontSize: 13, paddingLeft: 26 },
  rowTitle: { color: colors.dim, fontFamily: fonts.regular, fontSize: 12.5 },
  rowMeta: { flexShrink: 0, maxWidth: '55%', color: colors.dim, fontFamily: fonts.regular, fontSize: 12 },
  label: { paddingHorizontal: 12, paddingTop: 14, paddingBottom: 4, color: colors.dim, fontFamily: fonts.medium, fontSize: 12 },
  pad: { paddingHorizontal: 12, paddingVertical: 6 },
  section: { gap: 10, paddingTop: 14, marginTop: 14, borderTopWidth: 1, borderTopColor: colors.hairline }, sectionLabel: { color: colors.text, fontFamily: fonts.semibold, fontSize: 14 },
}));
