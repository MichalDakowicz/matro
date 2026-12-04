import { useEffect, useMemo, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FocusInput as TextInput, FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import type { Item, Library } from '../lib/server';
import { loadRecents, saveRecents } from '../lib/storage';
import { plural, rememberQuery } from '../lib/text';
import { searchText } from '../../../../packages/core/client/library-browse.js';
import { metadataFor, nameFor, statusOf, titleKey } from '../../../../packages/core/client/library';
import { colors, fonts, radius, themed } from '../theme';
import { Chip, Icon, MediaArt, styles as t } from '../components/Matro';
import type { ArtProps } from '../components/LibraryParts';
import { content, type Layout } from './layout';

const searchKinds = [['all', 'All'], ['movie', 'Movies'], ['show', 'Shows']] as const;
/** Search: idle shows Recent and a hint; results (artboard rows) appear only once there is a query or a filter. */
export function SearchView({ data, groups, layout, onOpen, ...art }: ArtProps & { data: Library; groups: Item[][]; layout: Layout; onOpen: (items: Item[]) => void }) {
  const [query, setQuery] = useState(''), [kind, setKind] = useState<string>('all'), [unwatched, setUnwatched] = useState(false), [recents, setRecents] = useState<string[]>([]);
  useEffect(() => { void loadRecents().then(setRecents); }, []);
  const remember = (text: string) => setRecents(list => { const next = rememberQuery(list, text); if (next !== list) void saveRecents(next); return next; });
  const kinds = searchKinds.filter(([id]) => id === 'all' || groups.some(items => items[0].kind === id));
  const text = query.toLowerCase().trim(), searching = !!text || kind !== 'all' || unwatched;
  const results = useMemo(() => !searching ? [] : groups.filter(items => (kind === 'all' || items[0].kind === kind) && (!unwatched || statusOf(data, items) === 'new')
    && (!text || searchText(items, metadataFor(data, items[0])).includes(text))), [groups, data, kind, unwatched, text, searching]);
  const open = (items: Item[]) => { remember(query); onOpen(items); };
  const meta = (items: Item[]) => { const item = items[0], m = metadataFor(data, item); return [item.kind === 'show' ? 'Series' : 'Movie', m.year, item.kind === 'show' ? plural(new Set(items.map(i => i.season)).size, 'season') : ''].filter(Boolean).join(' · '); };
  const tags = (items: Item[]) => [...new Set(items.map(i => i.format))].slice(0, 3).concat(statusOf(data, items) === 'new' ? ['Unwatched'] : statusOf(data, items) === 'done' ? ['Watched'] : ['In progress']);
  return <FlatList removeClippedSubviews={isAndroidTv ? false : undefined} data={results} keyExtractor={items => titleKey(items[0])} contentContainerStyle={content(layout)} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    ListHeaderComponent={<View style={{ gap: 16, marginBottom: 14 }}>
      <Text accessibilityRole="header" style={t.heading}>Search</Text>
      <View style={s.search}><Icon name="search" color={colors.muted} />
        <TextInput value={query} onChangeText={setQuery} onSubmitEditing={() => remember(query)} accessibilityLabel="Search library" placeholder="Titles, people, files" placeholderTextColor={colors.dim} style={s.searchInput} returnKeyType="search" autoCorrect={false} />
        {!!query && <Pressable onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear search" style={s.clear}><Icon name="close" size={18} /></Pressable>}</View>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8, alignItems: 'center' }}>
        {kinds.map(([id, label]) => <Chip key={id} label={label} selected={kind === id} onPress={() => setKind(id)} />)}
        <View style={s.divider} /><Chip label="Unwatched" selected={unwatched} onPress={() => setUnwatched(value => !value)} />
      </ScrollView>
      {searching ? <Text style={t.muted} accessibilityLiveRegion="polite">{plural(results.length, 'title')}{text ? ` for “${query.trim()}”` : ''}</Text> : null}
    </View>}
    ListEmptyComponent={searching ? <Text style={[t.muted, { textAlign: 'center', marginTop: 28 }]}>Nothing in your library matches. Check the spelling, or try part of a title or file name.</Text>
      : <View>
        {recents.length > 0 && <>
          <View style={t.sectionHeading}><Text accessibilityRole="header" style={t.subTitle}>Recent</Text><Pressable onPress={() => { setRecents([]); void saveRecents([]); }} accessibilityRole="button" accessibilityLabel="Clear recent searches" hitSlop={8} style={s.textButton}><Text style={t.dim}>Clear</Text></Pressable></View>
          {recents.map(entry => <Pressable key={entry} onPress={() => setQuery(entry)} accessibilityRole="button" accessibilityLabel={`Search for ${entry}`} style={s.recent}><View style={s.recentIcon}><Icon name="search" size={18} color={colors.muted} /></View><Text style={[t.text, { fontSize: 15, fontFamily: fonts.medium }]}>{entry}</Text></Pressable>)}
        </>}
        <Text style={[t.dim, { marginTop: 18, lineHeight: 19 }]}>Search looks through titles, people and file names in your library.</Text>
      </View>}
    renderItem={({ item: items }) => <Pressable onPress={() => open(items)} accessibilityRole="button" accessibilityLabel={`Open ${nameFor(data, items[0])}`} style={({ pressed }) => [s.result, pressed && { opacity: .7 }]}>
      <MediaArt {...art} sheen path={metadataFor(data, items[0]).poster} artKey={titleKey(items[0])} title={nameFor(data, items[0])} style={[{ width: 56, height: 84, borderRadius: radius.poster }, t.posterShadow]} />
      <View style={{ flex: 1, gap: 3 }}><Text numberOfLines={2} style={[t.text, { fontSize: 15, fontFamily: fonts.semibold }]}>{nameFor(data, items[0])}</Text><Text numberOfLines={1} style={t.dim}>{meta(items)}</Text>
        <View style={s.tags}>{tags(items).map(tag => <Text key={tag} style={s.tag}>{tag}</Text>)}</View></View>
    </Pressable>} />;
}

const s = themed(() => StyleSheet.create({
  divider: { width: 1, height: 24, backgroundColor: colors.hairlineStrong, marginHorizontal: 4 },
  search: { height: 52, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 4, gap: 12, backgroundColor: colors.chip },
  searchInput: { flex: 1, color: colors.text, fontSize: 16, fontFamily: fonts.regular, paddingVertical: 0 }, clear: { width: 44, height: 44, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  textButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6, marginVertical: -12 },
  recent: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 14 }, recentIcon: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' },
  result: { flexDirection: 'row', gap: 14, paddingVertical: 8 }, tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 2 },
  tag: { color: colors.soft, fontFamily: fonts.medium, fontSize: 11, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: colors.chip, overflow: 'hidden' },
}));
