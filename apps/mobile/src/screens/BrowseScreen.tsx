import { browseIdentity } from '../lib/browse-identity';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, LayoutAnimation, RefreshControl, StyleSheet, type NativeScrollEvent, type NativeSyntheticEvent, Text, View, useWindowDimensions } from 'react-native';
import { isAndroidTv } from '../components/TvFocus';
import { request, type Item, type Library, type ScannerStatus } from '../lib/server';
import { plural } from '../lib/text';
import { centreLetter, jumpIndex, letterStarts } from '../lib/letters';
import { browseTitles } from '../../../../packages/core/client/library-browse.js';
import { packCollections } from '../../../../packages/core/client/title-shelves.js';
import { metadataFor, nameFor, statusOf, titleKey } from '../../../../packages/core/client/library';
import { colors, dock, dockBottom, themed, useSceneActive } from '../theme';
import { Chip, styles as t } from '../components/Matro';
import { TextButton } from '../ui';
import { BrowseToolbar } from '../components/BrowseToolbar';
import { FadeRow } from '../components/EdgeFade';
import { ContinueRow } from '../components/ContinueRow';
import { emptyState, genresOf, statusFilters as filters, type Sort } from '../lib/browse';
import { CollectionCard, FoldCard, PosterCard, gridCardWidth, gridColumns, gridRowHeight, useGridAnchor, type ArtProps } from '../components/LibraryParts';
import { LetterScrubber, scrubGutter, scrubSlot } from '../components/LetterScrubber';
import { useReduceMotion } from '../components/Motion';
import { content, type Layout } from './layout';
import { BackRow } from '../components/BackRow';

type Shelf = { id: string; name: string; groups: Item[][]; lead: Item[] };
/** One grid cell: a title, a collection stack, or the card that folds the open collection back. */
type Cell = Item[] | Shelf | { fold: Shelf };
/** A poster grid (Movies, Shows or one folder) with one scrolling row of status filters and sorts. With `collections`, TMDB collections pack into one stack. Long A–Z grids get a letter scrubber. */
type BrowseProps = ArtProps & { data: Library; groups: Item[][]; kind?: string; title?: string; layout: Layout; chips: ReactNode; refreshing: boolean; onRefresh: () => void; onOpen: (items: Item[]) => void;
  /** Movies only: TMDB collections pack into one stack that unstacks in place. */
  collections?: boolean;
  /** One folder's page: its full path, what is in progress there and, for the head account, the way back to the folder list. */
  folder?: { path: string; continues: Item[]; onPlay: (item: Item) => void; onRemove: (item: Item) => void; onAll?: () => void } };
export function BrowseView({ data, groups, kind, title, layout, chips, refreshing, onRefresh, onOpen, collections, folder, ...art }: BrowseProps) {
  const [filter, setFilter] = useState<string>('all'), [sort, setSort] = useState<Sort>('title'), [picked, setGenre] = useState(''), [under, setShort] = useState(false), pack = !!collections, [opened, setOpened] = useState<string | null>(null), reduce = useReduceMotion();
  const genres = useMemo(() => genresOf(groups.map(items => metadataFor(data, items[0]))), [groups, data]);
  const genre = genres.includes(picked) ? picked : '', short = under && kind === 'movie';
  const { width, fontScale } = useWindowDimensions(), columns = gridColumns(width), [height, setHeight] = useState(0), [header, setHeader] = useState(0);
  const matching = useMemo(() => browseTitles(groups.filter(items => filter === 'all' || statusOf(data, items) === filter), { sort, genre, short }, (item: Item) => metadataFor(data, item), (item: Item) => nameFor(data, item), data.progress) as Item[][], [groups, data, filter, sort, genre, short]);
  const shown = useMemo(() => pack ? packCollections(matching, item => metadataFor(data, item)) : matching, [matching, data, pack]);
  // One collection is open at a time: its films stand where the stack was, then a card folds them back. One left visible (or none) folds it.
  const openId = shown.some(entry => !Array.isArray(entry) && entry.id === opened) ? opened : null;
  useEffect(() => { if (opened && !openId) setOpened(null); }, [opened, openId]); // a filter that hides the open collection folds it for good, as on the web
  const cells = useMemo<Cell[]>(() => (shown as (Item[] | Shelf)[]).flatMap((entry): Cell[] => Array.isArray(entry) ? [entry] : entry.id === openId ? [{ fold: entry }, ...entry.groups] : [entry]), [shown, openId]);
  const toggle = (id: string | null) => { if (!reduce) LayoutAnimation.configureNext(LayoutAnimation.create(400, 'easeInEaseOut', 'opacity')); setOpened(id); };
  const noun = kind === 'show' ? 'show' : 'title', empty = emptyState(groups.length, data.user.role === 'admin', art.offline), keyOf = (entry: Cell) => Array.isArray(entry) ? titleKey(entry[0]) : 'fold' in entry ? 'fold:' + entry.fold.id : entry.id, top = layout.top + 16;
  // A collection sits where its first film in this sort stands, so it and its unstacked films file under that letter.
  const namesOf = (entry: Item[] | Shelf) => Array.isArray(entry) ? [nameFor(data, entry[0])] : Array<string>(entry.id === openId ? entry.groups.length + 1 : 1).fill(nameFor(data, entry.lead[0]));
  const letters = useMemo(() => sort === 'title' && !isAndroidTv && cells.length >= 30 ? letterStarts(shown.flatMap(namesOf)) : [], [cells, sort, data]);
  const scrubBottom = dockBottom(layout.bottom) + dock.height + 12, slot = letters.length > 1 ? scrubSlot(height - top - scrubBottom, letters.length) : 0;
  const gutter = slot ? scrubGutter - 18 : 0, cardWidth = gridCardWidth(width - gutter, columns), rowHeight = gridRowHeight(cardWidth, fontScale);
  // Rows are one fixed height (see gridRowHeight), so offsets are exact below the top padding and the measured header.
  // The letter strip shows while the grid moves and lapses 1.5 s after the last scroll (a jump scrolls too, so it holds through a tap).
  const [scrolling, setScrolling] = useState(false), lapse = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Only the user's own scrolling (or a jump) shows the strip; the scroll a remount restores does not.
  const touched = useRef(false);
  useEffect(() => { touched.current = false; }, [columns, filter, sort, genre, short]);
  useEffect(() => { if (!slot) { clearTimeout(lapse.current); setScrolling(false); } }, [slot]);
  // The letter at the middle of the screen; a jump holds its letter until the finger scrolls on.
  const [here, setHere] = useState<string | undefined>(), pinned = useRef<string | null>(null);
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!slot) return;
    if (!pinned.current) setHere(centreLetter(letters, event.nativeEvent.contentOffset.y, height, top + header, rowHeight, columns, cells.length));
    if (!touched.current) return; setScrolling(true); clearTimeout(lapse.current); lapse.current = setTimeout(() => setScrolling(false), 1500); };
  useEffect(() => () => clearTimeout(lapse.current), []);
  const { jumpTo, ...anchor } = useGridAnchor(cells, columns, keyOf, { start: top + header, height: rowHeight }, `${filter}:${sort}:${genre}:${short}`);
  // Reads the current letters and titles, so a jump never aims at a title a filter or refresh removed. It anchors the
  // letter's first title, not its row's first tile, which can belong to the previous letter.
  const jump = (letter: string) => {
    const index = jumpIndex(letters, letter, cells.length);
    if (index !== null) { touched.current = true; pinned.current = letter; setHere(letter); jumpTo(index, top); }
  };
  return <View style={{ flex: 1 }} onLayout={event => setHeight(event.nativeEvent.layout.height)}><FlatList {...anchor} onScrollBeginDrag={() => { touched.current = true; pinned.current = null; anchor.onScrollBeginDrag(); }} onScroll={onScroll} scrollEventThrottle={64} removeClippedSubviews={isAndroidTv ? false : undefined} key={browseIdentity(String(columns), filter, sort, genre, short)} data={cells} numColumns={columns} keyExtractor={keyOf} contentContainerStyle={content(layout)} columnWrapperStyle={{ gap: 12, paddingRight: gutter }} showsVerticalScrollIndicator={false}
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} progressViewOffset={layout.top + 10} />}
    ListHeaderComponent={<View style={{ marginBottom: 18 }} onLayout={event => setHeader(event.nativeEvent.layout.height + 18)}>
      {folder ? <BackRow /> : null}
      {chips}
      {title ? <Text accessibilityRole="header" style={[t.heading, { marginTop: 20 }]} numberOfLines={2}>{title}</Text> : null}
      {folder ? <Text style={[t.mono, { marginTop: 6 }]}>{folder.path}</Text> : null}
      <Text style={[t.muted, { marginTop: title ? 6 : 16 }]}>{plural(groups.length, noun)}{matching.length !== groups.length ? ` · ${matching.length} shown` : ''}</Text>
      {folder?.onAll ? <TextButton label="Show all folders" onPress={folder.onAll} /> : null}
      {folder && folder.continues.length > 0 ? <View style={{ marginTop: 18, marginBottom: -18 }}><ContinueRow {...art} data={data} items={folder.continues} onPlay={folder.onPlay} onRemove={folder.onRemove} /></View> : null}
      <FadeRow style={{ marginHorizontal: -18, marginTop: 14 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8, alignItems: 'center' }}>
        {filters.map(([value, label]) => <Chip key={value} label={label} small selected={filter === value} onPress={() => setFilter(value)} />)}
      </FadeRow>
      <BrowseToolbar sort={sort} onSort={setSort} genre={genre} genres={genres} onGenre={setGenre} short={short} onShort={kind === 'movie' ? () => setShort(value => !value) : undefined} />
      {kind === 'show' && data.user.role === 'admin' && <ShowScanStatus key={art.base} base={art.base} initial={data.scanner} />}
    </View>}
    ListEmptyComponent={<View style={{ gap: 6 }}>{empty.heading ? <Text accessibilityRole="header" style={t.subTitle}>{empty.heading}</Text> : null}<Text style={t.muted}>{empty.body}</Text></View>} renderItem={({ item: entry }) => Array.isArray(entry) ? <PosterCard {...art} data={data} items={entry} width={cardWidth} onPress={() => onOpen(entry)} />
      : 'fold' in entry ? <FoldCard name={entry.fold.name} count={entry.fold.groups.length} width={cardWidth} onPress={() => toggle(null)} />
      : <CollectionCard {...art} data={data} name={entry.name} groups={entry.groups} width={cardWidth} onToggle={() => toggle(entry.id)} />} />
    {slot > 0 && <LetterScrubber letters={letters.map(entry => entry.letter)} top={top} bottom={scrubBottom} slot={slot} scrolling={scrolling} here={here ?? letters[0]?.letter} onPick={jump} />}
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
