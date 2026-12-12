import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { FlatList, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ViewToken } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from './TvFocus';
import type { Item, Library } from '../lib/server';
import { metadataFor, nameFor, playedLength, resumeItem, statusOf, titleKey } from '../../../../packages/core/client/library';
import { titleMeta } from '../lib/text';
import { freeAnchor, settleAnchor, viewedAnchor, type Anchor, type GridLayout } from '../lib/grid-anchor';
import { colors, fonts, isSceneActive, overArt, radius, themed, useSceneActive } from '../theme';
import { Icon, MediaArt, ProgressBar, styles as t } from './Matro';
import { Lift } from './Motion';
export type ArtProps = { base: string; headers: Record<string, string>; offline?: boolean };

/** Phones under 380 dp get two columns; wider ones three or more. */
export const gridColumns = (width: number) => width < 380 ? 2 : Math.max(3, Math.floor((width - 24) / (isAndroidTv ? 158 : 108)));
/** A grid keyed on its column count remounts when the window turns (as under the fullscreen player). This keeps its
 * first visible title on screen across that remount (see settleAnchor). Spread the result (less jumpTo) onto the FlatList.
 * With `rows` (one fixed row height below a fixed start) it supplies getItemLayout, so every scroll is exact and needs no
 * retry. A new `reset` (the filter and sort) drops the anchor, so re-sorting never scrolls the user away. */
export function useGridAnchor<T>(data: readonly T[], columns: number, keyOf: (item: T) => string, rows?: { start: number; height: number }, reset?: string) {
  const hidden = useSceneActive();
  const ref = useRef<FlatList<T>>(null), anchor = useRef<Anchor>(freeAnchor), tries = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const rowCount = useRef(0); rowCount.current = Math.ceil(data.length / columns);
  const layout: GridLayout = { columns, start: rows?.start, height: rows?.height, reset, hidden }, seen = useRef(layout);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<T>[] }) => {
    anchor.current = viewedAnchor(anchor.current, viewableItems[0]?.key ?? null, isSceneActive());
  }).current;
  const onScrollBeginDrag = () => { if (!isSceneActive()) anchor.current = { ...anchor.current, held: false }; };
  useLayoutEffect(() => {
    const next = settleAnchor(anchor.current, seen.current, layout);
    seen.current = layout; anchor.current = next.anchor;
    if (!next.restore) return;
    clearTimeout(timer.current); tries.current = 0;
    const row = Math.floor(data.findIndex(item => keyOf(item) === next.restore) / columns);
    if (row === 0 && next.anchor.viewOffset !== undefined) ref.current?.scrollToOffset({ offset: 0, animated: false });
    else if (row >= 0) ref.current?.scrollToIndex({ index: row, animated: false, viewOffset: next.anchor.viewOffset });
  }, [columns, rows?.start, rows?.height, reset, hidden]);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Rows not laid out yet: jump near the estimate, then retry onto the row a few times; skip if the grid shrank meanwhile.
  const onScrollToIndexFailed = ({ index, averageItemLength }: { index: number; averageItemLength: number }) => {
    ref.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
    if (++tries.current > 3) return;
    timer.current = setTimeout(() => {
      if (isSceneActive()) {
        if (anchor.current.key) anchor.current = { ...anchor.current, pendingRestore: true };
      } else if (index < rowCount.current) ref.current?.scrollToIndex({ index, animated: false });
    }, 60);
  };
  const getItemLayout = rows && ((_: unknown, index: number) => ({ length: rows.height, offset: rows.start + index * rows.height, index }));
  /** Scroll to a title's row (e.g. an A–Z jump) and hold that title as the anchor until the user drags. */
  const jumpTo = (index: number, viewOffset?: number) => {
    if (isSceneActive()) return;
    clearTimeout(timer.current);
    const row = Math.floor(index / columns);
    anchor.current = data[index] === undefined ? freeAnchor : { key: keyOf(data[index]), held: true, viewOffset };
    if (row > 0) ref.current?.scrollToIndex({ index: row, animated: false, viewOffset });
    else ref.current?.scrollToOffset({ offset: 0, animated: false });
  };
  return { ref, onViewableItemsChanged, onScrollBeginDrag, ...(getItemLayout ? { getItemLayout } : { onScrollToIndexFailed }), jumpTo };
}
export const gridCardWidth = (width: number, columns: number) => (width - 36 - (columns - 1) * 12) / columns;
/** Card text boxes are fixed (two name lines, one meta line, both growing with the font scale), so every grid row is one height and A–Z jumps can compute offsets. */
const cardText = (fontScale: number) => ({ name: { height: 34 * fontScale }, meta: { height: 16 * fontScale } });
export const gridRowHeight = (cardWidth: number, fontScale: number) => cardWidth * 1.5 + 8 + 3 + 22 + 50 * fontScale;

export const PosterCard = memo(function PosterCard({ data, items, width, onPress, ...art }: ArtProps & { data: Library; items: Item[]; width: number; onPress: () => void }) {
  const item = items[0], m = metadataFor(data, item), status = statusOf(data, items), target = resumeItem(data, items), progress = data.progress[target.id];
  const meta = titleMeta(item.kind, m.year, new Set(items.map(i => i.season)).size, item.format), text = cardText(useWindowDimensions().fontScale);
  return <Lift accessibilityRole="button" accessibilityLabel={`Open ${nameFor(data, item)}`} onPress={onPress} style={{ width, marginBottom: 22 }} caption={<>
    <Text numberOfLines={2} style={[s.cardName, text.name]}>{nameFor(data, item)}</Text>
    <Text numberOfLines={1} style={[s.cardMeta, text.meta]}>{meta}</Text>
  </>}>
    <MediaArt {...art} sheen path={m.poster} artKey={titleKey(item)} title={nameFor(data, item)} style={[{ width, height: width * 1.5, borderRadius: radius.poster }, t.posterShadow]}>
      {status === 'progress' && playedLength(target, progress) > 0 && <View style={s.posterProgress}><ProgressBar onArt value={progress.position / playedLength(target, progress)} /></View>}
    </MediaArt>
  </Lift>;
});

/** A TMDB collection packed into one Movies tile: its first poster, with the next films' own posters peeking out behind it (a deeper stack for more films). */
export function CollectionCard({ data, name, groups, width, onToggle, ...art }: ArtProps & { data: Library; name: string; groups: Item[][]; width: number; onToggle: () => void }) {
  const height = width * 1.5, text = cardText(useWindowDimensions().fontScale);
  return <Lift accessibilityRole="button" accessibilityState={{ expanded: false }} accessibilityLabel={`Open ${name}, ${groups.length} films`} onPress={onToggle} style={{ width, marginBottom: 22 }} caption={<>
    <Text numberOfLines={2} style={[s.cardName, text.name]}>{name}</Text>
    <Text numberOfLines={1} style={[s.cardMeta, text.meta]}>{groups.length} films</Text>
  </>}>
    <View>
      {groups.slice(1, 4).map((items, at) => ({ items, ...stackEdge[at] })).reverse().map(({ items, shift, scale, dim }) => <View key={titleKey(items[0])} pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, width, height, transform: [{ translateX: shift }, { translateY: -shift }, { scale }] }}>
        <MediaArt {...art} path={metadataFor(data, items[0]).poster} artKey={titleKey(items[0])} title={nameFor(data, items[0])} style={{ width, height, borderRadius: radius.poster }} /><View style={[StyleSheet.absoluteFill, { borderRadius: radius.poster, backgroundColor: colors.ground, opacity: dim }]} /></View>)}
      <MediaArt {...art} sheen path={metadataFor(data, groups[0][0]).poster} artKey={titleKey(groups[0][0])} title={name} style={[{ width, height, borderRadius: radius.poster }, t.posterShadow]} />
    </View>
  </Lift>;
}
/** Offsets, scales and dimming of the posters behind a stack; the same as the web stack. */
const stackEdge = [{ shift: 7, scale: .95, dim: .45 }, { shift: 14, scale: .9, dim: .65 }, { shift: 21, scale: .85, dim: .8 }];

/** The dashed card after an open collection's films: it folds them back into the stack. */
export function FoldCard({ name, count, width, onPress }: { name: string; count: number; width: number; onPress: () => void }) {
  const text = cardText(useWindowDimensions().fontScale);
  return <Lift accessibilityRole="button" accessibilityState={{ expanded: true }} accessibilityLabel={`Fold back ${name}`} onPress={onPress} style={{ width, marginBottom: 22 }} caption={<>
    <Text numberOfLines={2} style={[s.cardName, text.name]}>{name}</Text>
    <Text numberOfLines={1} style={[s.cardMeta, text.meta]}>{count} films</Text>
  </>}>
    <View style={[s.fold, { width, height: width * 1.5 }]}><Icon name="back" size={22} color={colors.muted} /><Text style={s.foldLabel}>Fold back</Text></View>
  </Lift>;
}

export function FeaturedShelf({ data, groups, onDetail, ...art }: ArtProps & { data: Library; groups: Item[][]; onDetail: (item: Item) => void }) {
  if (!groups.length) return null;
  return <View style={t.section}>
    <Text style={[t.sectionTitle, { marginBottom: 16 }]}>Featured from your library</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.shelf} contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: 10, gap: 18 }}>
      {groups.map(items => <PosterCard key={items[0].id} {...art} data={data} items={items} width={156} onPress={() => onDetail(items[0])} />)}
    </ScrollView>
  </View>;
}

/** One row of posters on Home: a heading with "See all", then a short horizontal shelf. */
export function Shelf({ title, count, noun, onSeeAll, children }: { title: string; count: number; noun: string; onSeeAll: () => void; children: ReactNode }) {
  return <View style={t.section}>
    <View style={t.sectionHeading}><Text accessibilityRole="header" style={t.sectionTitle}>{title}</Text>
      <Pressable onPress={onSeeAll} accessibilityRole="button" accessibilityLabel={`See all ${count} ${noun}`} hitSlop={{ top: 8, bottom: 8, left: 8, right: 0 }} style={s.seeAll}><Text style={t.dim}>See all {count}</Text><Icon name="chevron" size={14} color={colors.dim} /></Pressable></View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.shelf} contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: 10, gap: 12 }}>{children}</ScrollView>
  </View>;
}

const s = themed(() => StyleSheet.create({
  posterProgress: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  fold: { alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: radius.poster, borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.hairlineStrong }, foldLabel: { color: colors.muted, fontFamily: fonts.regular, fontSize: 13 },
  shelf: { marginHorizontal: -18, marginVertical: -10 },
  cardName: { color: colors.text, fontFamily: fonts.regular, fontSize: 13.5, marginTop: 8, lineHeight: 17 }, cardMeta: { color: colors.dim, fontFamily: fonts.regular, fontSize: 12, marginTop: 3, lineHeight: 16 },
  seeAll: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2, justifyContent: 'flex-end', marginVertical: -12 },
}));
