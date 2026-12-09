import { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput as NativeInput, View } from 'react-native';
import { FocusInput as TextInput, FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import type { Item, Library } from '../lib/server';
import { loadRecents, saveRecents } from '../lib/storage';
import { rememberQuery, resultMeta } from '../lib/text';
import { fileMatches, genresOf, searchSummary, statusFilters, type Sort } from '../lib/browse';
import { browseTitles, searchText } from '../../../../packages/core/client/library-browse.js';
import { metadataFor, nameFor, statusOf, titleKey } from '../../../../packages/core/client/library';
import { colors, fonts, radius, themed } from '../theme';
import { Chip, Icon, MediaArt, styles as t } from '../components/Matro';
import type { ArtProps } from '../components/LibraryParts';
import { BrowseToolbar } from '../components/BrowseToolbar';
import { FadeRow } from '../components/EdgeFade';
import { content, type Layout } from './layout';

// Tapping the Search dock tab again while on Search asks the field for focus (the first tap opens the page without the keyboard).
const refocus = new Set<() => void>();
export const focusSearch = () => refocus.forEach(run => run());
const searchKinds = [['all', 'All'], ['movie', 'Movies'], ['show', 'Shows']] as const;
/** Search: idle shows Recent and a hint; results (artboard rows) appear only once there is a query or a filter. The filters are the browse grids': status, kind, sort, genre and, for movies, under 40 minutes. */
export function SearchView({ data, groups, layout, onOpen, onPlay, ...art }: ArtProps & { data: Library; groups: Item[][]; layout: Layout; onOpen: (items: Item[]) => void; onPlay: (item: Item) => void }) {
  const [query, setQuery] = useState(''), [kindPick, setKind] = useState<string>('all'), [status, setStatus] = useState<string>('all'), [sort, setSort] = useState<Sort>('title'), [picked, setGenre] = useState(''), [under, setShort] = useState(false), [recents, setRecents] = useState<string[]>([]);
  useEffect(() => { void loadRecents().then(setRecents); }, []);
  const field = useRef<NativeInput>(null), list = useRef<FlatList<Item[]>>(null);
  useEffect(() => { const run = () => { list.current?.scrollToOffset({ offset: 0, animated: false }); field.current?.focus(); }; refocus.add(run); return () => { refocus.delete(run); }; }, []);
  const remember = (text: string) => setRecents(list => { const next = rememberQuery(list, text); if (next !== list) void saveRecents(next); return next; });
  const kinds = searchKinds.filter(([id]) => id === 'all' || groups.some(items => items[0].kind === id)), kind = kinds.some(([id]) => id === kindPick) ? kindPick : 'all';
  const pool = useMemo(() => groups.filter(items => kind === 'all' || items[0].kind === kind), [groups, kind]);
  const genres = useMemo(() => genresOf(pool.map(items => metadataFor(data, items[0]))), [pool, data]);
  const genre = genres.includes(picked) ? picked : '', short = under && kind === 'movie';
  const text = query.toLowerCase().trim(), searching = !!text || kind !== 'all' || status !== 'all' || sort !== 'title' || !!genre || short;
  const results = useMemo(() => !searching ? [] : browseTitles(pool.filter(items => (status === 'all' || statusOf(data, items) === status)
    && (!text || searchText(items, metadataFor(data, items[0])).includes(text))), { sort, genre, short }, (item: Item) => metadataFor(data, item), (item: Item) => nameFor(data, item), data.progress) as Item[][], [pool, data, status, text, searching, sort, genre, short]);
  const open = (items: Item[]) => { remember(query); onOpen(items); };
  // A file follows its own title's genre and length, as on the web.
  const files = useMemo(() => {
    const found = fileMatches(data.items, query, kind, status, data.progress, Infinity);
    if (!genre && !short) return found.slice(0, 12);
    const fits = new Set((browseTitles(found.map(item => [item]), { sort: 'title', genre, short }, (item: Item) => metadataFor(data, item), (item: Item) => nameFor(data, item), data.progress) as Item[][]).map(([item]) => item.id));
    return found.filter(item => fits.has(item.id)).slice(0, 12);
  }, [data, query, kind, status, genre, short]);
  const play = (item: Item) => { remember(query); onPlay(item); };
  const meta = (items: Item[]) => { const item = items[0], m = metadataFor(data, item); return resultMeta(item.kind, m.year, new Set(items.map(i => i.season)).size, m.runtime); };
  const tags = (items: Item[]) => [...new Set(items.map(i => i.format))].slice(0, 3).concat(statusOf(data, items) === 'new' ? ['Unwatched'] : statusOf(data, items) === 'done' ? ['Watched'] : ['In progress']);
  return <FlatList ref={list} removeClippedSubviews={isAndroidTv ? false : undefined} data={results} keyExtractor={items => titleKey(items[0])} contentContainerStyle={content(layout)} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    ListHeaderComponent={<View style={{ gap: 16, marginBottom: 14 }}>
      <Text accessibilityRole="header" style={t.heading}>Search</Text>
      <View style={s.search}><Icon name="search" color={colors.muted} />
        <TextInput ref={field} value={query} onChangeText={setQuery} onSubmitEditing={() => remember(query)} accessibilityLabel="Search library" placeholder="Titles, people, file names" placeholderTextColor={colors.dim} style={s.searchInput} returnKeyType="search" autoCorrect={false} />
        {!!query && <Pressable onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear search" style={s.clear}><Icon name="close" size={18} /></Pressable>}</View>
      <View>
        <FadeRow keyboardShouldPersistTaps="handled" style={{ marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8, alignItems: 'center' }}>
          {statusFilters.map(([id, label]) => <Chip key={id} label={label} small selected={status === id} onPress={() => setStatus(id)} />)}
        </FadeRow>
        <BrowseToolbar sort={sort} onSort={setSort} genre={genre} genres={genres} onGenre={setGenre} short={short} onShort={kind === 'movie' ? () => setShort(value => !value) : undefined}
          lead={<>{kinds.map(([id, label]) => <Chip key={id} label={label} small selected={kind === id} onPress={() => setKind(id)} />)}<View style={s.divider} /></>} />
      </View>
      {searching ? <Text style={t.muted} accessibilityLiveRegion="polite">{searchSummary(results.length + files.length, data.items.length)}</Text> : null}
    </View>}
    ListFooterComponent={files.length ? <View style={{ marginTop: 18 }}>
      <View style={t.sectionHeading}><Text accessibilityRole="header" style={t.subTitle}>Files</Text><Text style={t.dim}>{files.length}</Text></View>
      {files.map(item => <Pressable key={item.id} onPress={() => play(item)} accessibilityRole="button" accessibilityLabel={`Play ${item.path}, ${item.format}`} style={({ pressed }) => [s.file, pressed && { opacity: .7 }]}>
        <Icon name="file" size={18} color={colors.muted} />
        <Text numberOfLines={1} ellipsizeMode="middle" style={[t.mono, { flex: 1 }]}>{item.path}</Text>
        <Text style={t.dim}>{item.format}</Text>
      </Pressable>)}
    </View> : null}
    ListEmptyComponent={searching ? files.length ? null : <Text style={[t.muted, { textAlign: 'center', marginTop: 28 }]}>Nothing in your library matches. Check the spelling, or try part of a title or file name.</Text>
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
  file: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 },
  result: { flexDirection: 'row', gap: 14, paddingVertical: 8 }, tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 2 },
  tag: { color: colors.soft, fontFamily: fonts.medium, fontSize: 11, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: colors.chip, overflow: 'hidden' },
}));
