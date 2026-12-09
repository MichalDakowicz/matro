import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { edgesOf } from '../lib/edge-fade';
import { colors, themed } from '../theme';

/** A horizontal row of chips whose scrollable edges melt into the page ground, only on the sides with more content, so the row reads as scrollable. */
export function FadeRow({ children, style, contentContainerStyle, keyboardShouldPersistTaps }: { children: ReactNode; style?: StyleProp<ViewStyle>; contentContainerStyle?: StyleProp<ViewStyle>; keyboardShouldPersistTaps?: 'always' | 'never' | 'handled' }) {
  const [x, setX] = useState(0), [content, setContent] = useState(0), [view, setView] = useState(0), edge = edgesOf(x, content, view);
  return <View style={style}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps={keyboardShouldPersistTaps} contentContainerStyle={contentContainerStyle} scrollEventThrottle={32}
      onLayout={event => setView(event.nativeEvent.layout.width)} onContentSizeChange={width => setContent(width)} onScroll={event => setX(event.nativeEvent.contentOffset.x)}>{children}</ScrollView>
    {edge.start && <LinearGradient pointerEvents="none" colors={[colors.ground, colors.clear]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[s.edge, { left: 0 }]} />}
    {edge.end && <LinearGradient pointerEvents="none" colors={[colors.clear, colors.ground]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={[s.edge, { right: 0 }]} />}
  </View>;
}

const s = themed(() => StyleSheet.create({ edge: { position: 'absolute', top: 0, bottom: 0, width: 28 } }));
