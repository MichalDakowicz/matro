import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, FlatList, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { FocusPressable as Pressable } from './TvFocus';
import type { Item, Library } from '../lib/server';
import { metadataFor, nameFor, resumeItem, titleKey } from '../../../../packages/core/client/library';
import { randomReelStart } from '../../../../packages/core/client/reel-start';
import { colors, fonts, radius, themed } from '../theme';
import { MediaArt, Pill, styles as t } from './Matro';
import { useReduceMotion } from './Motion';
import type { ArtProps } from './LibraryParts';
import { reelLine } from '../lib/text';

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
    <View style={s.kickerRow}><Text numberOfLines={1} style={[s.kicker, { flex: 1 }]}>{resume ? 'Pick up where you left off' : 'Featured from your library'}</Text>
      {m.rating ? <Text style={t.mono} accessibilityLabel={`TMDB rating ${m.rating.toFixed(1)}`}>TMDB {m.rating.toFixed(1)}</Text> : null}</View>
    <Text numberOfLines={2} style={[t.display, { marginBottom: 8 }]}>{nameFor(data, item)}</Text>
    <Text numberOfLines={1} style={[t.muted, { marginBottom: 18 }]}>{reelLine(item.kind, m, items)}</Text>
    <View style={t.row}><Pill label={resume ? 'Resume watching' : 'Play'} icon="play" primary style={{ flex: 1 }} onPress={() => onPlay(target)} /><Pill label="Details" style={{ flex: 1 }} onPress={() => onDetail(item)} /></View>
  </View>;
}

const s = themed(() => StyleSheet.create({
  dots: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', gap: 7, alignItems: 'center' }, dot: { width: 5, height: 5, borderRadius: 9, backgroundColor: colors.track }, kickerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }, kicker: { color: colors.dim, fontSize: 13, fontFamily: fonts.medium },
}));
