import { StyleSheet, Text, View } from 'react-native';
import type { Item, Metadata } from '../lib/server';
import { FILE_NOTE, productionFacts, starring } from '../../../../packages/core/client/title-facts.js';
import { Icon, MediaArt, styles as t } from './Matro';
import type { ArtProps } from './LibraryParts';
import { colors, fonts, radius, themed } from '../theme';

type Fact = [label: string, value: string, sub?: string];
const Facts = ({ facts }: { facts: Fact[] }) => <View style={s.facts}>{facts.map(([label, value, sub]) => <View key={label} style={s.fact}><Text style={t.dim}>{label}</Text><Text style={[t.text, { fontFamily: fonts.medium, marginTop: 6 }]} numberOfLines={3}>{value}</Text>{sub ? <Text style={[t.dim, { marginTop: 4 }]} numberOfLines={2}>{sub}</Text> : null}</View>)}</View>;

/** Cast, Production and File, the quiet sections at the end of a title page. */
export function TitleFooter({ item, meta, show, ...art }: ArtProps & { item: Item; meta: Metadata; show: boolean }) {
  const production = productionFacts(meta) as Fact[], star = starring(meta);
  const file: Fact[] = [['Format', item.format, show ? 'Series' : 'Movie'], ['Source', item.root?.split(/[\/]/).filter(Boolean).pop() || 'Library', 'Matro server'], ...(star ? [['Starring', star.value, star.sub] as Fact] : [])];
  return <View style={{ gap: 28, marginTop: 28 }}>
    {!!meta.cast?.length && <View><Text style={[t.sectionTitle, { marginBottom: 18 }]}>Cast</Text><View style={s.castGrid}>{meta.cast.map(person => <View key={person.name} style={s.castMember}><MediaArt {...art} path={person.photo} variant={0} title={person.name} style={{ width: '100%', aspectRatio: 2 / 3, borderRadius: radius.poster }} /><Text numberOfLines={2} style={[t.text, { fontSize: 12.5, fontFamily: fonts.medium, marginTop: 8 }]}>{person.name}</Text><Text numberOfLines={2} style={[t.dim, { fontSize: 11, marginTop: 3 }]}>{person.role}</Text></View>)}</View></View>}
    {production.length > 0 && <View><Text accessibilityRole="header" style={[t.sectionTitle, { marginBottom: 18 }]}>Production</Text><Facts facts={production} /></View>}
    <View>
      <Text accessibilityRole="header" style={[t.sectionTitle, { marginBottom: 18 }]}>File</Text>
      <Facts facts={file} />
      {item.path ? <View style={s.path}><Icon name="folder" size={16} color={colors.dim} /><Text style={[t.mono, { flex: 1 }]} selectable>{item.path}</Text></View> : null}
      <Text style={[t.dim, { fontSize: 12, lineHeight: 18, marginTop: 12 }]}>{FILE_NOTE}</Text>
    </View>
  </View>;
}
const s = themed(() => StyleSheet.create({
  facts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 32, rowGap: 18 }, fact: { minWidth: '40%', maxWidth: '100%', flexShrink: 1 },
  path: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 18, padding: 12, borderRadius: radius.poster, backgroundColor: colors.fill },
  castGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, castMember: { width: '30%', maxWidth: 150 },
}));
