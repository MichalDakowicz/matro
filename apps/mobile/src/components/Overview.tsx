import { useEffect, useState } from 'react';
import { LayoutAnimation, Text, View } from 'react-native';
import { FocusPressable as Pressable } from './TvFocus';
import { styles as t } from './Matro';
import { useReduceMotion } from './Motion';
import { colors, fonts } from '../theme';

const LINES = 4, body = [t.muted, { fontSize: 14, lineHeight: 23 }];

/** The description, a few lines tall so the heading stays compact; "More" grows it to the full text. No toggle when it already fits. */
export function Overview({ text }: { text: string }) {
  const [open, setOpen] = useState(false), [long, setLong] = useState(false), reduce = useReduceMotion();
  useEffect(() => { setOpen(false); setLong(false); }, [text]);
  const toggle = () => { if (!reduce) LayoutAnimation.configureNext(LayoutAnimation.create(400, LayoutAnimation.Types.easeInEaseOut, LayoutAnimation.Properties.opacity)); setOpen(!open); };
  return <View style={{ marginTop: 14 }}>
    <Text numberOfLines={open ? undefined : LINES} style={body}>{text}</Text>
    {/* A clamped Text reports only the lines it shows, so an invisible unclamped copy says whether the text overflows. */}
    <Text pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden onTextLayout={e => setLong(e.nativeEvent.lines.length > LINES)} style={[body, { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 }]}>{text}</Text>
    {long && <Pressable accessibilityRole="button" accessibilityLabel={open ? 'Show less' : 'Show more'} accessibilityState={{ expanded: open }} onPress={toggle} hitSlop={8} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: colors.dim, fontFamily: fonts.medium, fontSize: 13 }}>{open ? 'Less' : 'More'}</Text>
    </Pressable>}
  </View>;
}
