import type { ReactNode } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { FocusPressable as Pressable } from './TvFocus';
import { coverSeed } from '../../../../packages/core/client/cover-seed.js';
import { hsl } from '../lib/cover-art';
import { highlight, type SettingRow, type SettingSection } from '../lib/settings-search';
import { colors, fonts, overArt, radius, themed } from '../theme';
import { Icon, styles as t } from './Matro';

/** One settings row. Its name and a line of help sit on the left and the control on the right; `block` puts the control underneath,
 *  `link` opens a page, `own` is a block that draws itself (the account, a switch) and is found by its label and hint only. */
export type Row = SettingRow & { kind?: 'link' | 'block' | 'own'; control?: ReactNode; onPress?: () => void; warn?: boolean; node?: ReactNode };
export type Section = SettingSection<Row>;

/** The text with the searched letters underlined, as the web page does. */
function Marked({ text, query, style }: { text: string; query: string; style: object }) {
  const parts = highlight(text, query);
  return <Text style={style}>{parts ? <>{parts[0]}<Text style={s.mark}>{parts[1]}</Text>{parts[2]}</> : text}</Text>;
}

function Body({ row, query }: { row: Row; query: string }) {
  return <View style={s.text}>
    <Marked text={row.label} query={query} style={[s.label, row.warn && { color: colors.warn }]} />
    {row.hint ? <Marked text={row.hint} query={query} style={s.hint} /> : null}
  </View>;
}

function SettingItem({ row, query, lead }: { row: Row; query: string; lead: boolean }) {
  const line = lead ? null : s.line;
  if (row.kind === 'own') return <View style={line}>{row.node}</View>;
  if (row.kind === 'link') return <Pressable accessibilityRole="button" accessibilityLabel={row.hint ? `${row.label}, ${row.hint}` : row.label} onPress={row.onPress} style={({ pressed }) => [s.row, line, pressed && { opacity: .68 }]}>
    <Body row={row} query={query} /><Icon name="chevron" size={18} color={colors.dim} />
  </Pressable>;
  if (row.kind === 'block') return <View style={[s.row, s.block, line]}><Body row={row} query={query} />{row.control}</View>;
  return <View style={[s.row, line]}><Body row={row} query={query} />{row.control ? <View style={s.control}>{row.control}</View> : null}</View>;
}

/** A section: its title, then its rows split by hairlines. A section with no title (sign out) stands apart. */
export function SettingsSection({ section, query }: { section: Section; query: string }) {
  return <View style={section.label ? s.section : s.apart}>
    {section.label ? <Marked text={section.label} query={query} style={s.heading} /> : null}
    {section.rows.map((row, index) => <SettingItem key={row.id} row={row} query={query} lead={index === 0} />)}
  </View>;
}

/** The account's picture: a gradient from the user name's hue, the same one the web profile uses. */
export function Avatar({ name, size = 76 }: { name: string; size?: number }) {
  const hue = coverSeed(name).hue;
  return <LinearGradient accessible={false} importantForAccessibility="no-hide-descendants" colors={[hsl(hue, 55, 58), hsl(hue - 30, 45, 22)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: size, height: size, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' }}>
    <Text style={{ color: overArt.text, fontFamily: fonts.medium, fontSize: size * .42 }}>{name.slice(0, 1).toUpperCase()}</Text>
  </LinearGradient>;
}

/** Search under the page title: a quiet outline, no fill. */
export function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <View style={s.search}>
    <Icon name="search" size={18} color={colors.dim} />
    <TextInput accessibilityLabel="Search settings" placeholder="Search settings" placeholderTextColor={colors.dim} value={value} onChangeText={onChange} autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={s.input} />
    {value ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={10} onPress={() => onChange('')}><Icon name="close" size={16} color={colors.dim} /></Pressable> : null}
  </View>;
}

export const Empty = ({ query }: { query: string }) => <Text accessibilityRole="alert" style={[t.muted, s.empty]}>No settings match "{query.trim()}"</Text>;

const s = themed(() => StyleSheet.create({
  section: { marginTop: 52 },
  apart: { marginTop: 64 },
  heading: { color: colors.text, fontFamily: fonts.semibold, fontSize: 22, letterSpacing: -.9, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingVertical: 16, minHeight: 56 },
  block: { flexDirection: 'column', alignItems: 'stretch', gap: 14 },
  line: { borderTopWidth: 1, borderTopColor: colors.hairline },
  text: { flex: 1, gap: 4 },
  control: { flexShrink: 0, alignItems: 'flex-end' },
  label: { color: colors.text, fontFamily: fonts.medium, fontSize: 15, letterSpacing: -.15 },
  hint: { color: colors.dim, fontFamily: fonts.regular, fontSize: 13, lineHeight: 19 },
  mark: { textDecorationLine: 'underline' },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 48, paddingHorizontal: 16, marginTop: 20, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.hairlineStrong },
  input: { flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15, paddingVertical: 0 },
  empty: { marginTop: 40, fontSize: 22, lineHeight: 28, fontFamily: fonts.regular, letterSpacing: -.7 },
}));
