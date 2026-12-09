import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { FocusInput as TextInput, FocusPressable as Pressable } from './TvFocus';
import { coverSeed } from '../../../../packages/core/client/cover-seed.js';
import { hsl } from '../lib/cover-art';
import { highlight, type SettingRow, type SettingSection } from '../lib/settings-search';
import { colors, fonts, overArt, radius, themed } from '../theme';
import { Icon, styles as t } from './Matro';

/** One settings row, as the web page lays it out: its name and a line of help, the control beside it when it fits and underneath when it
 *  does not. `block` always puts the control underneath, `side` keeps it beside, `link` opens a page, `own` is a block that draws
 *  itself (the account, sign out) and is found by its label and hint only. */
export type Row = SettingRow & { kind?: 'link' | 'block' | 'own'; control?: ReactNode; onPress?: () => void; warn?: boolean; side?: boolean; node?: ReactNode };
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

/** The web's switch: 46 by 28, the knob 20, no motion. */
export function Toggle({ label, value, onChange, disabled }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value, disabled: !!disabled }} disabled={disabled} hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }} onPress={() => onChange(!value)}
    style={[s.toggle, { backgroundColor: value ? colors.primary : colors.hairlineStrong }, disabled && { opacity: .4 }]}>
    <View style={[s.knob, { backgroundColor: value ? colors.onPrimary : colors.muted, transform: [{ translateX: value ? 18 : 0 }] }]} />
  </Pressable>;
}

function SettingItem({ row, query, lead }: { row: Row; query: string; lead: boolean }) {
  const line = lead ? s.lead : s.line;
  if (row.kind === 'own') return row.node ? <View>{row.node}</View> : <View style={[s.row, s.link, row.warn && { marginTop: 12 }]}><View style={s.linkText}><Body row={row} query={query} /></View>{row.control}</View>;
  if (row.kind === 'link') return <Pressable accessibilityRole="button" accessibilityLabel={row.hint ? `${row.label}, ${row.hint}` : row.label} onPress={row.onPress} style={({ pressed }) => [s.row, s.link, line, pressed && { opacity: .68 }]}>
    <View style={s.linkText}><Body row={row} query={query} /></View><Icon name="chevron" size={18} color={colors.dim} />
  </Pressable>;
  if (row.kind === 'block') return <View style={[s.row, s.block, line]}><Body row={row} query={query} />{row.control}</View>;
  return <View style={[s.row, row.side && s.link, line]}>{row.side ? <View style={s.linkText}><Body row={row} query={query} /></View> : <Body row={row} query={query} />}{row.control ? <View style={s.control}>{row.control}</View> : null}</View>;
}

/** Rows run in groups split by space: a run of rows is one group and an own block stands alone. */
function groups(rows: Row[]): Row[][] {
  const out: Row[][] = [];
  for (const row of rows) { const last = out[out.length - 1]; if (row.kind !== 'own' && last && last[0].kind !== 'own') last.push(row); else out.push([row]); }
  return out;
}

/** A section: its title, then its rows split by hairlines. */
export function SettingsSection({ section, query, first }: { section: Section; query: string; first?: boolean }) {
  return <View style={first ? s.first : s.section}>
    <Marked text={section.label} query={query} style={s.heading} />
    <View style={s.body}>{groups(section.rows).map(group => <View key={group[0].id}>{group.map((row, index) => <SettingItem key={row.id} row={row} query={query} lead={index === 0} />)}</View>)}</View>
  </View>;
}

/** The light page title, as the web's 40 px phone title. */
export const PageTitle = ({ children }: { children: string }) => <Text accessibilityRole="header" style={s.title}>{children}</Text>;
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
    {value ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange('')} style={s.clear}><Icon name="close" size={16} color={colors.dim} /></Pressable> : null}
  </View>;
}

export const Empty = ({ query }: { query: string }) => <Text accessibilityRole="alert" style={[t.muted, s.empty]}>No settings match "{query.trim()}"</Text>;

const s = themed(() => StyleSheet.create({
  title: { color: colors.text, fontFamily: fonts.regular, fontSize: 40, lineHeight: 44, letterSpacing: -1.8 },
  first: { marginTop: 24 },
  section: { marginTop: 36, paddingTop: 20, borderTopWidth: 1, borderTopColor: colors.hairline },
  heading: { color: colors.text, fontFamily: fonts.semibold, fontSize: 22, lineHeight: 26, letterSpacing: -1, marginBottom: 4 },
  body: { gap: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 24, rowGap: 8, paddingVertical: 12 },
  lead: { paddingTop: 8 },
  link: { flexWrap: 'nowrap', columnGap: 12 },
  linkText: { flex: 1, minWidth: 0 },
  block: { flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'stretch', justifyContent: 'flex-start', gap: 10 },
  line: { borderTopWidth: 1, borderTopColor: colors.hairline },
  text: { flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, gap: 2 },
  control: { flexShrink: 1, alignItems: 'flex-start' },
  label: { color: colors.text, fontFamily: fonts.medium, fontSize: 15, letterSpacing: -.15 },
  hint: { color: colors.dim, fontFamily: fonts.regular, fontSize: 13, lineHeight: 18 },
  mark: { textDecorationLine: 'underline' },
  toggle: { width: 46, height: 28, borderRadius: 999, justifyContent: 'center', paddingHorizontal: 4 },
  knob: { width: 20, height: 20, borderRadius: 999 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 48, paddingLeft: 16, paddingRight: 4, marginTop: 16, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.hairlineStrong },
  input: { flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15, paddingVertical: 0 },
  clear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  empty: { marginTop: 48, fontSize: 22, lineHeight: 28, fontFamily: fonts.regular, letterSpacing: -.7 },
}));