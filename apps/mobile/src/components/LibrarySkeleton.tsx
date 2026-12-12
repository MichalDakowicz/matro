import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View, useWindowDimensions } from 'react-native';
import { colors, radius, themed } from '../theme';
import { content, type Layout } from '../screens/layout';
import { SKELETON_PULSE, skeletonCount, skeletonMetaWidth, skeletonTitleWidth } from '../lib/skeleton';
import { gridCardWidth, gridColumns, gridRowHeight } from './LibraryParts';
import { useReduceMotion } from './Motion';

/** First-load library placeholder matching the real poster grid (2:3 posters and title-line bars). */
export function LibrarySkeleton({ layout }: { layout: Layout }) {
  const { width, height, fontScale } = useWindowDimensions();
  const reduce = useReduceMotion();
  const opacity = useRef(new Animated.Value(reduce ? SKELETON_PULSE.rest : SKELETON_PULSE.high)).current;

  useEffect(() => {
    if (reduce) {
      opacity.stopAnimation();
      opacity.setValue(SKELETON_PULSE.rest);
      return;
    }
    opacity.setValue(SKELETON_PULSE.high);
    const pulse = Animated.loop(Animated.sequence([
      Animated.timing(opacity, { toValue: SKELETON_PULSE.low, duration: SKELETON_PULSE.halfMs, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(opacity, { toValue: SKELETON_PULSE.high, duration: SKELETON_PULSE.halfMs, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    pulse.start();
    return () => pulse.stop();
  }, [reduce, opacity]);

  const columns = gridColumns(width);
  const cardWidth = Math.floor(gridCardWidth(width, columns));
  const posterHeight = Math.round(cardWidth * 1.5);
  const count = skeletonCount(columns, gridRowHeight(cardWidth, fontScale), height - layout.top - 16);

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading your library"
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="polite"
      style={[s.fill, content(layout)]}
    >
      <Animated.View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={[s.grid, { opacity }]}>
        {Array.from({ length: count }, (_, index) => (
          <View key={index} style={[s.card, { width: cardWidth }]}>
            <View style={[s.poster, { width: cardWidth, height: posterHeight }]} />
            <View style={[s.titleBar, { width: cardWidth * skeletonTitleWidth(index) }]} />
            <View style={[s.metaBar, { width: cardWidth * skeletonMetaWidth(index) }]} />
          </View>
        ))}
      </Animated.View>
    </View>
  );
}

const s = themed(() => StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  card: { marginBottom: 22 },
  poster: { borderRadius: radius.poster, backgroundColor: colors.chip },
  titleBar: { height: 12, marginTop: 10, borderRadius: 4, backgroundColor: colors.chip },
  metaBar: { height: 10, marginTop: 7, borderRadius: 4, backgroundColor: colors.tint },
}));
