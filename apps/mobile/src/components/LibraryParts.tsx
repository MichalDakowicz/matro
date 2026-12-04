import AsyncStorage from '@react-native-async-storage/async-storage';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, FlatList, PanResponder, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ViewToken } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from './TvFocus';
import { LinearGradient } from 'expo-linear-gradient';
import type { Item, Library } from '../lib/server';
import { episodeCode, formatTime, metadataFor, nameFor, playedLength, resumeItem, statusOf, titleKey } from '../../../../packages/core/client/library';
import { randomReelStart } from '../../../../packages/core/client/reel-start';
import { titleMeta } from '../lib/text';
import { letterAt } from '../lib/letters';
import { freeAnchor, settleAnchor, viewedAnchor, type Anchor, type GridLayout } from '../lib/grid-anchor';
import { Glass } from './Glass';
import { colors, fonts, isSceneActive, overArt, radius, themed, useSceneActive } from '../theme';
import { Icon, MediaArt, Pill, ProgressBar, styles as t } from './Matro';
import { Lift, useReduceMotion } from './Motion';
export type ArtProps = { base: string; headers: Record<string, string> };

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
  const meta = titleMeta(item.kind, m.year, new Set(items.map(i => i.season)).size, items.length), text = cardText(useWindowDimensions().fontScale);
  return <Lift accessibilityRole="button" accessibilityLabel={`Open ${nameFor(data, item)}${status === 'done' ? ', watched' : ''}`} onPress={onPress} style={{ width, marginBottom: 22 }} caption={<>
    <Text numberOfLines={2} style={[s.cardName, text.name]}>{nameFor(data, item)}</Text>
    <Text numberOfLines={1} style={[s.cardMeta, text.meta]}>{meta}</Text>
  </>}>
    <MediaArt {...art} sheen path={m.poster} artKey={titleKey(item)} title={nameFor(data, item)} style={[{ width, height: width * 1.5, borderRadius: radius.poster }, t.posterShadow]}>
      {status === 'done' && <View style={s.watched}><Icon name="check" size={12} stroke={2.6} color={overArt.text} /></View>}
      {status === 'progress' && playedLength(target, progress) > 0 && <View style={s.posterProgress}><ProgressBar onArt value={progress.position / playedLength(target, progress)} /></View>}
    </MediaArt>
  </Lift>;
});

/** A TMDB collection packed into one Movies tile: its first poster with two sheets peeking out behind. */
export function CollectionCard({ data, name, groups, width, onPress, ...art }: ArtProps & { data: Library; name: string; groups: Item[][]; width: number; onPress: () => void }) {
  const height = width * 1.5, text = cardText(useWindowDimensions().fontScale), sheet =(shift: number, scale: number, opacity: number) => <View style={[s.sheet, { width, height, opacity, transform: [{ translateX: shift }, { translateY: -shift }, { scale }] }]} />;
  return <Lift accessibilityRole="button" accessibilityLabel={`Open ${name}, ${groups.length} films`} onPress={onPress} style={{ width, marginBottom: 22 }} caption={<>
    <Text numberOfLines={2} style={[s.cardName, text.name]}>{name}</Text>
    <Text numberOfLines={1} style={[s.cardMeta, text.meta]}>{groups.length} films</Text>
  </>}>
    <View>
      {sheet(10, .9, .5)}{sheet(5, .95, 1)}
      <MediaArt {...art} sheen path={metadataFor(data, groups[0][0]).poster} artKey={titleKey(groups[0][0])} title={name} style={[{ width, height, borderRadius: radius.poster }, t.posterShadow]} />
    </View>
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

// shortcut: React Native does not expose Android's system gesture insets, so the strip keeps clear of the default
// 24 dp back-gesture edge; read WindowInsets.systemGestures from a native module if users with wide edges miss drags.
const scrubEdge = 24, scrubWidth = 32;
/** Right padding a grid keeps free for the strip, so it never covers a poster. */
export const scrubGutter = scrubEdge + scrubWidth;
/** Letters get up to 18 dp each; below 11 dp (a landscape phone) they would overlap, so the strip stays away. */
export const scrubSlot = (space: number, count: number) => { const slot = Math.min(18, space / count); return slot >= 11 ? slot : 0; };

/**
 * A–Z jump strip in the right gutter of a title-sorted grid: tap or drag picks a letter, a glass bubble names it while
 * the finger is down. Screen readers get one adjustable control (swipe up/down steps a letter). Phones only.
 */
export function LetterScrubber({ letters, top, bottom, slot, onPick }: { letters: string[]; top: number; bottom: number; slot: number; onPick: (letter: string) => void }) {
  const [picked, setPicked] = useState(letters[0]), [dragging, setDragging] = useState(false);
  // The selection follows a letter, not a position, and falls back to the first letter once a filter drops it.
  const current = letters.includes(picked) ? picked : letters[0];
  useEffect(() => { if (current !== picked) setPicked(current); }, [current, picked]);
  const strip = useRef<View>(null), frame = useRef({ y: 0, height: 1 }), latest = useRef({ letters, onPick, current: current as string | null });
  latest.current = { letters, onPick, current };
  const go = (index: number) => {
    const letter = latest.current.letters[index];
    if (letter === undefined || letter === latest.current.current) return;
    latest.current.current = letter; setPicked(letter); latest.current.onPick(letter);
  };
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true, onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => { setDragging(true); latest.current.current = null; go(letterAt(latest.current.letters.length, event.nativeEvent.pageY - frame.current.y, frame.current.height)); },
    onPanResponderMove: event => go(letterAt(latest.current.letters.length, event.nativeEvent.pageY - frame.current.y, frame.current.height)),
    onPanResponderRelease: () => setDragging(false), onPanResponderTerminate: () => setDragging(false),
  })).current;
  const step = (by: number) => go(Math.max(0, Math.min(letters.length - 1, letters.indexOf(current) + by)));
  return <View pointerEvents="box-none" style={[s.scrubArea, { top, bottom }]}>
    <View ref={strip} {...responder.panHandlers} style={[s.scrubber, { height: slot * letters.length }]}
      onLayout={() => strip.current?.measure((_x, _y, _width, height, _pageX, pageY) => { frame.current = { y: pageY, height }; })}
      accessible accessibilityRole="adjustable" accessibilityLabel="Jump to letter" accessibilityValue={{ text: current }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => step(nativeEvent.actionName === 'increment' ? 1 : -1)}>
      {letters.map(letter => <Text key={letter} style={[s.scrubLetter, dragging && letter === current && s.scrubCurrent]}>{letter}</Text>)}
    </View>
    {dragging && <Glass pointerEvents="none" importantForAccessibility="no-hide-descendants" style={s.bubble}><Text style={s.bubbleLetter}>{current}</Text></Glass>}
  </View>;
}

/** The reel is capped to about 300 dp (52% of the window) so its title and Play button sit above the dock on first paint. */
const reelScaleFor = (width: number, height: number) => Math.min(Math.max(.62, Math.min(1.1, (width - 1) / 1040)) * 1.08, (Math.min(300, height * .52) - 96) / 1.5 / 340);

type ReelProps = ArtProps & { data: Library; groups: Item[][]; onPlay: (item: Item) => void; onDetail: (item: Item) => void };

export function FeaturedReel(props: ReelProps) {
  const [startTitle, setStartTitle] = useState<string | null>(null);
  const key = `matro.reelStart:${props.base}:${props.data.user.id}`;
  const identity = ([item]: Item[]) => item.kind === 'show' ? item.groupId || item.group : item.id;
  const [titles] = useState(() => props.groups.map(identity));
  useEffect(() => {
    if (!titles.length) return;
    let active = true;
    void AsyncStorage.getItem(key).catch(() => null).then(previous => {
      if (!active) return;
      const title = titles[randomReelStart(titles, previous)];
      setStartTitle(title);
      void AsyncStorage.setItem(key, title).catch(() => {});
    });
    return () => { active = false; };
  }, [key, titles]);
  if (startTitle === null) return null;
  const index = props.groups.findIndex(group => identity(group) === startTitle);
  const start = props.groups.length > 1 ? props.groups.length + Math.max(0, index) : 0;
  return <ReelStrip {...props} start={start} />;
}

function ReelStrip({ data, groups, onPlay, onDetail, start, ...art }: ReelProps & { start: number }) {
  const { width, height } = useWindowDimensions(), reduce = useReduceMotion(), reelScale = reelScaleFor(width, height), posterWidth = 340 * reelScale, stride = posterWidth * (reduce ? 1.06 : .74065);
  const scroll = useRef(new Animated.Value(start * stride)).current, list = useRef<FlatList<Item[]>>(null), activeRef = useRef(start);
  const [active, setActive] = useState(start), box = posterWidth * 1.5 + 62;
  const slots = useMemo(() => groups.length > 1 ? [...groups, ...groups, ...groups] : groups, [groups]);
  useLayoutEffect(() => {
    const offset = activeRef.current * stride;
    scroll.setValue(offset);
    list.current?.scrollToOffset({ offset, animated: false });
  }, [stride, scroll]);
  const centre = active % (groups.length || 1), items = groups[centre];
  if (!items) return null;
  const item = items[0], m = metadataFor(data, item), target = resumeItem(data, items), resume = data.progress[target.id]?.position > 0 && !data.progress[target.id]?.completed;
  const rows = [[m.peopleLabel || 'Director', m.people?.slice(0, 2).join(', ')], ['Year', m.year], ['Genre', m.genres?.slice(0, 2).join(', ')]].filter(([, value]) => value);
  if (!rows.length) rows.push(['Type', item.kind === 'show' ? 'Series' : 'Movie'], ['Format', item.format], ['Folder', item.root?.split(/[\\/]/).filter(Boolean).pop() || 'Library']);
  return <View style={{ marginBottom: 32 }}>
    <View style={{ height: box + 34, marginHorizontal: -18 }}>
      <Animated.FlatList ref={list} horizontal data={slots} keyExtractor={(group, index) => group[0].id + ':' + index} initialScrollIndex={start} showsHorizontalScrollIndicator={false} snapToInterval={stride} decelerationRate="fast" disableIntervalMomentum
        removeClippedSubviews={false} initialNumToRender={5} windowSize={5} contentContainerStyle={{ paddingHorizontal: (width - stride) / 2 }}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scroll } } }], { useNativeDriver: true, listener: (e: { nativeEvent: { contentOffset: { x: number } } }) => { const index = Math.max(0, Math.min(slots.length - 1, Math.round(e.nativeEvent.contentOffset.x / stride))); if (index !== activeRef.current) { activeRef.current = index; setActive(index); } } })} scrollEventThrottle={16}
        onMomentumScrollEnd={e => { const raw = Math.max(0, Math.min(slots.length - 1, Math.round(e.nativeEvent.contentOffset.x / stride))); const index = groups.length > 1 && (raw < groups.length / 2 || raw >= groups.length * 2.5) ? groups.length + raw % groups.length : raw; activeRef.current = index; setActive(index); if (index !== raw) { scroll.setValue(index * stride); list.current?.scrollToOffset({ offset: index * stride, animated: false }); } }}
        getItemLayout={(_, index) => ({ length: stride, offset: stride * index, index })}
        renderItem={({ item: group, index }) => {
          const range = [(index - 2) * stride, (index - 1) * stride, index * stride, (index + 1) * stride, (index + 2) * stride];
          return <View style={{ width: stride, height: box, zIndex: index === active ? 10 : 1 }}><Animated.View style={{ position: 'absolute', top: 19, left: (stride - posterWidth) / 2,
            opacity: scroll.interpolate({ inputRange: range, outputRange: [.2, .55, 1, .55, .2], extrapolate: 'clamp' }),
            transform: reduce ? [] : [{ translateY: scroll.interpolate({ inputRange: range, outputRange: [78.86 * reelScale, 42.71 * reelScale, 0, -24.14 * reelScale, -44.57 * reelScale], extrapolate: 'clamp' }) }, { rotate: scroll.interpolate({ inputRange: range, outputRange: ['-11deg', '-7deg', '-2deg', '3deg', '7deg'], extrapolate: 'clamp' }) }, { scale: scroll.interpolate({ inputRange: range, outputRange: [.72, .86, 1, .86, .72], extrapolate: 'clamp' }) }] }}>
            <Pressable accessibilityRole="button" accessibilityLabel={`${nameFor(data, group[0])}, featured`} onPress={() => onDetail(group[0])}><MediaArt {...art} sheen path={metadataFor(data, group[0]).poster} artKey={titleKey(group[0])} title={nameFor(data, group[0])} style={[{ width: posterWidth, height: posterWidth * 1.5, borderRadius: radius.poster }, t.posterShadow]} /></Pressable>
          </Animated.View></View>;
        }} />
      <View pointerEvents="none" style={[s.dots, { top: box + 4 }]}>{groups.length > 12 ? <Text style={t.mono}>{centre + 1} / {groups.length}</Text> : groups.map((group, index) => <View key={group[0].id} style={[s.dot, index === centre && { backgroundColor: colors.text }]} />)}</View>
    </View>
    <Text style={s.kicker}>{resume ? 'Pick up where you left off' : 'Featured from your library'}</Text>
    <Text numberOfLines={2} style={[t.display, { marginBottom: 8 }]}>{nameFor(data, item)}</Text>
    <Text numberOfLines={1} style={[t.muted, { marginBottom: 18 }]}>{rows.map(([, value]) => value).join(' · ')}</Text>
    <View style={t.row}><Pill label={resume ? 'Resume watching' : 'Play'} icon="play" primary style={{ flex: 1 }} onPress={() => onPlay(target)} /><Pill label="Details" style={{ flex: 1 }} onPress={() => onDetail(item)} /></View>
  </View>;
}

export function ContinueRow({ data, items, onPlay, onRemove, ...art }: ArtProps & { data: Library; items: Item[]; onPlay: (item: Item) => void; onRemove: (item: Item) => void }) {
  if (!items.length) return null;
  return <View style={t.section}><View style={t.sectionHeading}><Text accessibilityRole="header" style={t.sectionTitle}>Continue watching</Text><Text style={t.dim}>{items.length} in progress</Text></View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 12 }}>
      {items.map((item, index) => { const m = metadataFor(data, item), progress = data.progress[item.id], length = playedLength(item, progress), known = length > 0; return <View key={item.id} style={{ width: 240, marginBottom: isAndroidTv ? 30 : 0 }}><Lift flat hasTVPreferredFocus={isAndroidTv && index === 0} accessibilityRole="button" accessibilityLabel={`Resume ${nameFor(data, item)}`} onPress={() => onPlay(item)}><MediaArt {...art} quiet path={m.backdrop || m.poster} artKey={titleKey(item)} title={nameFor(data, item)} style={{ width: 240, height: 135, borderRadius: radius.panel }}>
        <LinearGradient colors={[colors.clear, overArt.shadeDeep]} style={StyleSheet.absoluteFill} />
        <View style={s.cwPlay}><Icon name="play" size={19} color={overArt.text} /></View><View style={s.cwText}><Text numberOfLines={1} style={[t.text, t.onArt, { fontSize: 13, fontFamily: fonts.medium }]}>{nameFor(data, item)}{item.kind === 'show' ? ` · ${episodeCode(item)}` : ''}</Text><Text style={[t.dim, t.onArtDim, { fontSize: 11 }]}>{known ? `${formatTime(Math.max(0, length - progress.position))} left` : 'Up next'}</Text>{known && <ProgressBar onArt thick value={progress.position / length} />}</View>
      </MediaArt></Lift><Pressable accessibilityRole="button" accessibilityLabel={`Remove ${nameFor(data, item)} from Continue watching`} onPress={() => onRemove(item)} hitSlop={8} style={[s.remove, isAndroidTv && { top: undefined, bottom: -26 }]}><Icon name="close" size={14} color={overArt.text} /></Pressable></View>; })}
    </ScrollView>
  </View>;
}

const s = themed(() => StyleSheet.create({
  watched: { position: 'absolute', top: 8, right: 8, width: 22, height: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.veil, borderRadius: radius.pill }, posterProgress: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  sheet: { position: 'absolute', top: 0, left: 0, borderRadius: radius.poster, backgroundColor: colors.hairlineStrong },
  shelf: { marginHorizontal: -18, marginVertical: -10 },
  cardName: { color: colors.text, fontFamily: fonts.regular, fontSize: 13.5, marginTop: 8, lineHeight: 17 }, cardMeta: { color: colors.dim, fontFamily: fonts.regular, fontSize: 12, marginTop: 3, lineHeight: 16 },
  seeAll: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 2, justifyContent: 'flex-end', marginVertical: -12 },
  dots: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', gap: 7, alignItems: 'center' }, dot: { width: 5, height: 5, borderRadius: 9, backgroundColor: colors.track }, kicker: { color: colors.dim, fontSize: 13, fontFamily: fonts.medium, marginBottom: 12 },
  scrubArea: { position: 'absolute', left: 0, right: 0, paddingRight: scrubEdge, justifyContent: 'center', alignItems: 'flex-end' },
  scrubber: { width: scrubWidth, alignItems: 'center' }, scrubLetter: { flex: 1, color: colors.dim, fontFamily: fonts.medium, fontSize: 11, textAlignVertical: 'center' }, scrubCurrent: { color: colors.text, fontFamily: fonts.semibold },
  bubble: { position: 'absolute', right: 64, width: 64, height: 64, borderRadius: radius.panel, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.glassStrong, borderWidth: 1, borderColor: colors.hairlineStrong },
  bubbleLetter: { color: colors.text, fontFamily: fonts.semibold, fontSize: 30 },
  cwPlay: { position: 'absolute', top: 48, left: 108 }, cwText: { position: 'absolute', left: 14, right: 14, bottom: 12, gap: 5 }, remove: { position: 'absolute', top: 7, right: 7, backgroundColor: colors.veil, borderRadius: radius.pill, width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
}));
