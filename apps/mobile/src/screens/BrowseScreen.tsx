import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { isAndroidTv } from '../components/TvFocus';
import { request, type Item, type Library, type ScannerStatus } from '../lib/server';
import { plural } from '../lib/text';
import { jumpIndex, letterStarts } from '../lib/letters';
import { compareTitles } from '../../../../packages/core/client/library-browse.js';
import { packCollections } from '../../../../packages/core/client/title-shelves.js';
import { metadataFor, nameFor, statusOf, titleKey } from '../../../../packages/core/client/library';
import { colors, dock, dockBottom, themed, useSceneActive } from '../theme';
import { Chip, styles as t } from '../components/Matro';
import { CollectionCard, PosterCard, gridCardWidth, gridColumns, gridRowHeight, useGridAnchor, type ArtProps } from '../components/LibraryParts';
import { LetterScrubber, scrubGutter, scrubSlot } from '../components/LetterScrubber';
import { content, type Layout } from './layout';

const filters = [['all', 'All'], ['new', 'Unwatched'], ['progress', 'In progress'], ['done', 'Watched']] as const;
const sorts = [['az', 'A–Z'], ['added', 'Recently added'], ['year', 'Year']] as const;
type Sort = typeof sorts[number][0];
/** A poster grid (Movies, Shows or one folder) with one scrolling row of status filters and sorts. With onCollection, TMDB collections pack into one tile. Long A–Z grids get a letter scrubber. */
export function BrowseView({ data, groups, kind, title, layout, chips, refreshing, onRefresh, onOpen, onCollection, ...art }: ArtProps & { data: Library; groups: Item[][]; kind?: string; title?: string; layout: Layout; chips: ReactNode; refreshing: boolean; onRefresh: () => void; onOpen: (items: Item[]) => void; onCollection?: (id: string) => void }) {
  const [filter, setFilter] = useState<string>('all'), [sort, setSort] = useState<Sort>('az'), pack = !!onCollection;
  const { width, fontScale } = useWindowDimensions(), columns = gridColumns(width), [height, setHeight] = useState(0), [header, setHeader] = useState(0);
  const added = (items: Item[]) => Math.max(0, ...items.map(item => item.added || 0));
  const shown = useMemo(() => {
    const order: Record<Sort, (a: Item[], b: Item[]) => number> = {
      az: (a, b) => compareTitles(nameFor(data, a[0]), nameFor(data, b[0])),
      added: (a, b) => added(b) - added(a),
      year: (a, b) => Number(metadataFor(data, b[0]).year || 0) - Number(metadataFor(data, a[0]).year || 0),
    };
    const sorted = groups.filter(items => filter === 'all' || statusOf(data, items) === filter).sort(order[sort]);
    return pack ? packCollections(sorted, item => metadataFor(data, item)) : sorted;
  }, [groups, data, filter, sort, pack]);
  const noun = kind === 'show' ? 'show' : 'title', keyOf = (entry: typeof shown[number]) => Array.isArray(entry) ? titleKey(entry[0]) : entry.id, top = layout.top + 76;
  // A collection tile sits where its first film sorts, so it files under that film's letter.
  const letters = useMemo(() => sort === 'az' && !isAndroidTv && shown.length >= 30 ? letterStarts(shown.map(entry => nameFor(data, Array.isArray(entry) ? entry[0] : entry.groups[0][0]))) : [], [shown, sort, data]);
  const scrubBottom = dockBottom(layout.bottom) + dock.height + 12, slot = letters.length > 1 ? scrubSlot(height - top - scrubBottom, letters.length) : 0;
  const gutter = slot ? scrubGutter - 18 : 0, cardWidth = gridCardWidth(width - gutter, columns), rowHeight = gridRowHeight(cardWidth, fontScale);
  // Rows are one fixed height (see gridRowHeight), so offsets are exact below the top padding and the measured header.
  const { jumpTo, ...anchor } = useGridAnchor(shown, columns, keyOf, { start: top + header, height: rowHeight }, `${filter}:${sort}`);
  // Reads the current letters and titles, so a jump never aims at a title a filter or refresh removed. It anchors the
  // letter's first title, not its row's first tile, which can belong to the previous letter.
  const jump = (letter: string) => {
    const index = jumpIndex(letters, letter, shown.length);
    if (index !== null) jumpTo(index, top);
  };
  return <View style={{ flex: 1 }} onLayout={event => setHeight(event.nativeEvent.layout.height)}><FlatList {...anchor} removeClippedSubviews={isAndroidTv ? false : undefined} key={columns} data={shown} numColumns={columns} keyExtractor={keyOf} contentContainerStyle={content(layout)} columnWrapperStyle={{ gap: 12, paddingRight: gutter }} showsVerticalScrollIndicator={false}
    refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} progressViewOffset={layout.top + 70} />}
    ListHeaderComponent={<View style={{ marginBottom: 18 }} onLayout={event => setHeader(event.nativeEvent.layout.height + 18)}>
      {chips}
      {title ? <Text accessibilityRole="header" style={[t.heading, { marginTop: 20 }]} numberOfLines={2}>{title}</Text> : null}
      <Text style={[t.muted, { marginTop: title ? 6 : 16 }]}>{plural(groups.length, noun)}{filter !== 'all' ? ` · ${shown.reduce((sum, entry) => sum + (Array.isArray(entry) ? 1 : entry.groups.length), 0)} shown` : ''}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18, marginTop: 14 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 8, alignItems: 'center' }}>
        {filters.map(([value, label]) => <Chip key={value} label={label} small selected={filter === value} onPress={() => setFilter(value)} />)}
        <View style={s.divider} />
        {sorts.map(([value, label]) => <Chip key={value} label={label} small selected={sort === value} onPress={() => setSort(value)} />)}
      </ScrollView>
      {kind === 'show' && data.user.role === 'admin' && <ShowScanStatus key={art.base} base={art.base} initial={data.scanner} />}
    </View>}
    ListEmptyComponent={<Text style={t.muted}>No titles match this filter.</Text>} renderItem={({ item: entry }) => Array.isArray(entry) ? <PosterCard {...art} data={data} items={entry} width={cardWidth} onPress={() => onOpen(entry)} />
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
  divider: { width: 1, height: 24, backgroundColor: colors.hairlineStrong, marginHorizontal: 4 },
  scan: { marginTop: 14, gap: 6 }, scanTrack: { height: 3, borderRadius: 2, backgroundColor: colors.hairline }, scanFill: { height: 3, borderRadius: 2, backgroundColor: colors.muted },
}));
