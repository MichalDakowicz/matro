import { useEffect, useRef } from 'react';
import { Animated, Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton } from '../components/Matro';
import { FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import { colors, fonts, themed } from '../theme';
import { chrome, motion } from './playerTheme';
import { useReduceMotion } from '../components/Motion';
import { useKeyboardHeight } from '../lib/keyboard';

/** The player's panel. Portrait: a bottom sheet sized to its content, up to 78% of the screen, clear of the navigation bar.
 * Landscape: a floating glass panel on the right, inset from the edges and the cutout. The header stays put and only the
 * content scrolls; a view inside a panel gets a back arrow, and changing views crossfades (not with reduce-motion).
 * `full` (Up next) runs the landscape panel from the top inset to the bottom one, as on web, instead of fitting its content. */
export function PlayerSheet({ open, view, title, closeLabel, onBack, onClose, landscape, full, width, height, children }: {
  open: boolean; full?: boolean; view: string; title: string; closeLabel: string; onBack?: () => void; onClose: () => void; landscape: boolean; width: number; height: number; children: React.ReactNode }) {
  const insets = useSafeAreaInsets(), reduce = useReduceMotion(), keyboard = useKeyboardHeight();
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce || isAndroidTv) return;
    fade.setValue(0);
    const run = Animated.timing(fade, { toValue: 1, duration: motion.quick, easing: motion.curve, useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [view, reduce, fade]);
  // Up next stands full height with the web's roomier margin; the other panels sit closer to the edge.
  const edge = landscape && full ? 24 : 12, top = Math.max(edge, insets.top + 8), bottom = Math.max(edge, insets.bottom + 8, keyboard + 8);
  const frame = landscape
    ? { top, right: Math.max(12, insets.right + 8), width: Math.min(380, width * .5), ...(full ? { bottom } : { maxHeight: height - top - bottom }), borderRadius: 22, paddingBottom: 8 }
    : { left: 0, right: 0, bottom: keyboard, maxHeight: Math.min(height * .78, height - keyboard - top), borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingBottom: Math.max(12, insets.bottom + 8) };
  return <Modal visible={open} transparent animationType={reduce || isAndroidTv ? 'none' : landscape ? 'fade' : 'slide'} supportedOrientations={['portrait', 'landscape']} presentationStyle="overFullScreen" statusBarTranslucent onRequestClose={onBack || onClose}>
    <Pressable focusable={isAndroidTv ? false : undefined} style={s.scrim} onPress={onClose} accessibilityLabel="Close player panel" />
    <View style={[s.sheet, frame]}>
      <View style={[s.head, onBack && { paddingLeft: 2 }]}>
        {onBack && <IconButton name="back" label="Back" size={40} onPress={onBack} />}
        <Text accessibilityRole="header" numberOfLines={1} style={s.title}>{title}</Text>
        <IconButton name="close" size={40} preferredFocus={isAndroidTv && !onBack} label={closeLabel} onPress={onClose} />
      </View>
      <Animated.View style={[{ flexShrink: 1, opacity: fade }, landscape && full && { flex: 1 }]}>{children}</Animated.View>
    </View>
  </Modal>;
}

const s = themed(() => StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: chrome.scrim },
  sheet: { position: 'absolute', backgroundColor: chrome.panel, borderWidth: 1, borderColor: chrome.glassLine, paddingHorizontal: 6, paddingTop: 8, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 12, paddingRight: 2, paddingBottom: 4 },
  title: { flex: 1, minWidth: 0, color: colors.text, fontFamily: fonts.semibold, fontSize: 16, letterSpacing: -.3 },
}));
