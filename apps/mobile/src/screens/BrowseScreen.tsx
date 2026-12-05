import { browseIdentity } from '../lib/browse-identity';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { isAndroidTv } from '../components/TvFocus';
import { request, type Item, type Library, type ScannerStatus } from '../lib/server';
import { plural } from '../lib/text';
import { jumpIndex, letterStarts } from '../lib/letters';
import { browseTitles } from '../../../../packages/core/client/library-browse.js';
import { packCollections } from '../../../../packages/core/client/title-shelves.js';
import { metadataFor, nameFor, statusOf, titleKey } from '../../../../packages/core/client/library';
import { colors, dock, dockBottom, themed, useSceneActive } from '../theme';
import { Chip, styles as t } from '../components/Matro';
import { TextButton } from '../ui';
import { BrowseToolbar } from '../components/BrowseToolbar';
import { ContinueRow } from '../components/ContinueRow';
import { emptyState, genresOf, type Sort } from '../lib/browse';
import { CollectionCard, PosterCard, gridCardWidth, gridColumns, gridRowHeight, useGridAnchor, type ArtProps } from '../components/LibraryParts';
import { LetterScrubber, scrubGutter, scrubSlot } from '../components/LetterScrubber';
import { content, type Layout } from './layout';

const filters = [['all', 'All'], ['new', 'Unwatched'], ['progress', 'In progress'], ['done', 'Watched']] as const;
/** A poster grid (Movies, Shows or one folder) with one scrolling row of status filters and sorts. With onCollection, TMDB collections pack into one tile. Long A–Z grids get a letter scrubber. */
type BrowseProps = ArtProps & { data: Library; groups: Item[][]; kind?: string; title?: string; layout: Layout; chips: ReactNode; refreshing: boolean; onRefresh: () => void; onOpen: (items: Item[]) => void; onCollection?: (id: string) => void;
  /** A TMDB collection page: counts films and offers the way back to every movie. */
  onAllMovies?: () => void;
  /** One folder's page: its full path, what is in progress there and, for the head account, the way back to the folder list. */
  folder?: { path: string; continues: Item[]; onPlay: (item: Item) => void; onRemove: (item: Item) => void; onAll?: () => void } };
export function BrowseView({ data, groups, kind, title, layout, chips, refreshing, onRefresh, onOpen, onCollection, onAllMovies, folder, ...art }: BrowseProps) {
  const [filter, setFilter] = useState<string>('all'), [sort, setSort] = useState<Sort>('title'), [picked, setGenre] = useState(''), [under, setShort] = useState(false), pack = !!onCollection;
  const genres = useMemo(() => genresOf(groups.map(items => metadataFor(data, items[0]))), [groups, data]);
  const genre = genres.includes(picked) ? picked : '', short = under && kind === 'movie';
  const { width, fontScale } = useWindowDimensions(), columns = gridColumns(width), [height, setHeight] = useState(0), [header, setHeader] = useState(0);
  const matching = useMemo(() => browseTitles(groups.filter(items => filter === 'all' || statusOf(data, items) === filter), { sort, genre, short }, (item: Item) => metadataFor(data, item), (item: Item) => nameFor(data, item), data.progress) as Item[][], [groups, data, filter, sort, genre, short]);
  const shown = useMemo(() => pack ? packCollections(matching, item => metadataFor(data, item)) : matching, [matching, data, pack]);
  const noun = onAllMovies ? 'film' : kind === 'show' ? 'show' : 'title', empty = emptyState(groups.length, data.user.role === 'admin', art.offline), keyOf = (entry: typeof shown[number]) => Array.isArray(entry) ? titleKey(entry[0]) : entry.id, top = layout.top + 76;
  // A collection tile sits where its first film sorts, so it files under that film's letter.
  const letters = useMemo(() => sort === 'title' && !isAndroidTv && shown.length >= 30 ? letterStarts(shown.map(entry => nameFor(data, Array.isArray(entry) ? entry[0] : entry.groups[0][0]))) : [], [shown, sort, data]);
  const scrubBottom = dockBottom(layout.bottom) + dock.height + 12, slot = letters.length > 1 ? scrubSlot(height - top - scrubBottom, letters.length) : 0;
  const gutter = slot ? scrubGutter - 18 : 0, cardWidth = gridCardWidth(width - gutter, columns), rowHeight = gridRowHeight(cardWidth, fontScale);
  // Rows are one fixed height (see gridRowHeight), so offsets are exact below the top padding and the measured header.
  const { jumpTo, ...anchor } = useGridAnchor(shown, columns, keyOf, { start: top + header, height: rowHeight }, `${filter}:${sort}:${genre}:${short}`);
  // Reads the current letters and titles, so a jump never aims at a title a filter or refresh removed. It anchors the
  // letter's first title, not its row's first tile, which can belong to the previous letter.
  const jump = (letter: string) => {
    const index = jumpIndex(letters, letter, shown.length);
    if (index !== null) jumpTo(index, top);
  };
  return <View style={{ flex: 1 }} onLayout={event => setHeight(event.nativeEvent.layout.height)}><FlatList {...anchor} removeClippedSubviews={isAndroidTv ? false : undefined} key={browseIdentity(String(columns), filter, sort, genre, short)} data={shown} numColumns={columns} keyExtractor={keyOf} contentContainerStyle={content(layout)} columnWrapperStyle={{ gap: 12, paddingRight: gutter }} showsVerticalScrollIndicator={false}
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} progressViewOffset={layout.top + 70} />}
    ListHeaderComponent={<View style={{ marginBottom: 18 }} onLayout={event => setHeader(event.nativeEvent.layout.height + 18)}>
      {chips}
      {title ? <Text accessibilityRole="header" style={[t.heading, { marginTop: 20 }]} numberOfLines={2}>{title}</Text> : null}
      {folder ? <Text style={[t.mono, { marginTop: 6 }]}>{folder.path}</Text> : null}
      <Text style={[t.muted, { marginTop: title ? 6 : 16 }]}>{plural(groups.length, noun)}{onAllMovies ? ' · TMDB collection' : ''}{matching.length !== groups.length ? ` · ${matching.length} shown` : ''}</Text>
      {onAllMovies ? <TextButton label="All movies" onPress={onAllMovies} /> : null}
      {folder?.onAll ? <TextButton label="Show all folders" onPress={folder.onAll} /> : null}
      {folder && folder.continues.length > 0 ? <View style={{ marginTop: 18, marginBottom: -18 }}><ContinueRow {...art} data={data} items={folder.continues} onPlay={folder.onPlay} onRemove={folder.onRemove} /></View> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18, marginTop: 14 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8, alignItems: 'center' }}>
        {filters.map(([value, label]) => <Chip key={value} label={label} small selected={filter === value} onPress={() => setFilter(value)} />)}
      </ScrollView>
      <BrowseToolbar sort={sort} onSort={setSort} genre={genre} genres={genres} onGenre={setGenre} short={short} onShort={kind === 'movie' ? () => setShort(value => !value) : undefined} />
      {kind === 'show' && data.user.role === 'admin' && <ShowScanStatus key={art.base} base={art.base} initial={data.scanner} />}
    </View>}
    ListEmptyComponent={<View style={{ gap: 6 }}>{empty.heading ? <Text accessibilityRole="header" style={t.subTitle}>{empty.heading}</Text> : null}<Text style={t.muted}>{empty.body}</Text></View>} renderItem={({ item: entry }) => Array.isArray(entry) ? <PosterCard {...art} data={data} items={entry} width={cardWidth} onPress={() => onOpen(entry)} />
      : <CollectionCard {...art} data={data} name={entry.name} groups={entry.groups} width={cardWidth} onPress={() => onCollection?.(entry.id)} />} />
    {slot > 0 && <LetterScrubber letters={letters.map(entry => entry.letter)} top={top} bottom={scrubBottom} slot={slot} onPick={jump} />}
  </View>;
}

/** Admin-only, one line: how far the intro and outro scan has got. */
function ShowScanStatus({ base, initial }: { base: string; initial?: ScannerStatus }) {
  const [scan, setScan] = useState(initial), playerUp = useSceneActive();
  useEffect(() => {
    if (playerUp) return; // no polling under the player
    let active = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const { scanner } = await request(base, '/api/segments'); if (active) setScan(scanner); }
      catch { /* Keep the last known status when offline. */ }
      if (active) timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [base, playerUp]);
  if (!scan || (scan.complete ?? (scan.message === 'Background scan complete'))) return null;
  const { ready, total } = scan;
  return <View style={s.scan} accessible accessibilityLabel={total > 0 ? `Checking intros and outros, ${ready} of ${total} episodes` : 'Checking intros and outros'}>
    <Text style={[t.dim, { fontSize: 12 }]}>{total > 0 ? `Checking intros & outros · ${ready} of ${total}` : 'Checking intros & outros…'}</Text>
    {total > 0 && <View style={s.scanTrack}><View style={[s.scanFill, { width: `${100 * ready / total}%` }]} /></View>}
  </View>;
}


const s = themed(() => StyleSheet.create({
  scan: { marginTop: 14, gap: 6 }, scanTrack: { height: 3, borderRadius: 2, backgroundColor: colors.hairline }, scanFill: { height: 3, borderRadius: 2, backgroundColor: colors.muted },
}));
