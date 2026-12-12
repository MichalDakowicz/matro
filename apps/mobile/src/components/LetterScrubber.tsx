import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, PanResponder, StyleSheet, Text, View } from 'react-native';
import { letterAt, letterPos } from '../lib/letters';
import { colors, fonts, radius, themed } from '../theme';
import { Glass } from './Glass';
import { curve, useReduceMotion } from './Motion';

// shortcut: React Native does not expose Android's system gesture insets, so the strip keeps clear of the default
// 24 dp back-gesture edge; read WindowInsets.systemGestures from a native module if users with wide edges miss drags.
const scrubEdge = 24, scrubWidth = 32;
/** Right padding a grid keeps free for the strip, so it never covers a poster. */
export const scrubGutter = scrubEdge + scrubWidth;
/** Letters get up to 14 dp each, packed in a centred column; below 11 dp (a landscape phone) they would overlap, so the strip stays away. */
export const scrubSlot = (space: number, count: number) => { const slot = Math.min(14, space / count); return slot >= 11 ? slot : 0; };

/**
 * A–Z jump strip in the right gutter of a title-sorted grid: tap or drag picks a letter, a glass bubble names it while
 * the finger is down. Screen readers get one adjustable control (swipe up/down steps a letter). Phones only.
 * The letter of the title at the middle of the screen (`here`) stands out. The strip fades in while the grid `scrolling` (the parent lets that lapse ~1.5 s after the last scroll) and stays while it is dragged.
 */
export function LetterScrubber({ letters, top, bottom, slot, scrolling, here, onPick }: { letters: string[]; top: number; bottom: number; slot: number; scrolling: boolean; here?: string; onPick: (letter: string) => void }) {
  const [picked, setPicked] = useState(letters[0]), [dragging, setDragging] = useState(false), [held, setHeld] = useState(false), grace = useRef<ReturnType<typeof setTimeout>>(undefined), reader = useScreenReader(), reduce = useReduceMotion();
  const shown = scrolling || dragging || held || reader, fade = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.timing(fade, { toValue: shown ? 1 : 0, duration: reduce ? 0 : 350, easing: curve, useNativeDriver: true }).start(); return () => fade.stopAnimation(); }, [shown, reduce, fade]);
  // The selection follows a letter, not a position, and falls back to the first letter once a filter drops it.
  const current = letters.includes(picked) ? picked : letters[0];
  useEffect(() => { if (current !== picked) setPicked(current); }, [current, picked]);
  // The letter under the finger swells most and its neighbours follow by distance (a bulge pulled out of the edge); `pull` fades it away on release.
  const aim = useRef(new Animated.Value(0)).current, pull = useRef(new Animated.Value(0)).current;
  useEffect(() => () => { aim.stopAnimation(); pull.stopAnimation(); }, [aim, pull]);
  const bulge = (at: number, big: boolean) => { const f = aim.interpolate({ inputRange: [at - 3, at - 1.5, at, at + 1.5, at + 3], outputRange: [1, 1.45, 1.9, 1.45, 1], extrapolate: 'clamp' }), delta = Animated.multiply(Animated.subtract(f, 1), pull); return { transform: [{ translateX: Animated.multiply(delta, -scrubWidth / 2) }, { scale: Animated.multiply(Animated.add(delta, 1), big ? 1.25 : 1) }] }; };
  const aimAt = (pageY: number) => aim.setValue(letterPos(latest.current.letters.length, pageY - frame.current.y, frame.current.height));
  const strip = useRef<View>(null), frame = useRef({ y: 0, height: 1 }), latest = useRef({ letters, onPick, current: current as string | null });
  latest.current = { letters, onPick, current };
  const go = (index: number) => {
    const letter = latest.current.letters[index];
    if (letter === undefined || letter === latest.current.current) return;
    latest.current.current = letter; setPicked(letter); latest.current.onPick(letter);
  };
  useEffect(() => () => clearTimeout(grace.current), []);
  // The strip lingers 1.5 s after a drag ends, even when the grid's own scroll timer lapsed meanwhile.
  const release = () => { Animated.timing(pull, { toValue: 0, duration: reduce ? 0 : 280, easing: curve, useNativeDriver: true }).start(); setDragging(false); setHeld(true); clearTimeout(grace.current); grace.current = setTimeout(() => setHeld(false), 1500); };
  const releaseRef = useRef(release); releaseRef.current = release;
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true, onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: event => { aimAt(event.nativeEvent.pageY); pull.setValue(1); clearTimeout(grace.current); setHeld(false); setDragging(true); latest.current.current = null; go(letterAt(latest.current.letters.length, event.nativeEvent.pageY - frame.current.y, frame.current.height)); },
    onPanResponderMove: event => { aimAt(event.nativeEvent.pageY); go(letterAt(latest.current.letters.length, event.nativeEvent.pageY - frame.current.y, frame.current.height)); },
    onPanResponderRelease: () => releaseRef.current(), onPanResponderTerminate: () => releaseRef.current(),
  })).current;
  const step = (by: number) => go(Math.max(0, Math.min(letters.length - 1, letters.indexOf(current) + by)));
  return <View pointerEvents="box-none" style={[s.scrubArea, { top, bottom }]}>
    <Animated.View pointerEvents={shown ? 'auto' : 'none'} style={{ opacity: fade }}><View ref={strip} {...responder.panHandlers} style={[s.scrubber, { height: slot * letters.length }]}
      onLayout={() => strip.current?.measure((_x, _y, _width, height, _pageX, pageY) => { frame.current = { y: pageY, height }; })}
      accessible accessibilityRole="adjustable" accessibilityLabel="Jump to letter" accessibilityValue={{ text: current }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => step(nativeEvent.actionName === 'increment' ? 1 : -1)}>
      {letters.map((letter, at) => <Animated.Text key={letter} style={[s.scrubLetter, letter === here && s.scrubCurrent, dragging && letter === current && s.scrubCurrent, !reduce && bulge(at, letter === here)]}>{letter}</Animated.Text>)}
    </View></Animated.View>
    {dragging && <Glass pointerEvents="none" importantForAccessibility="no-hide-descendants" style={s.bubble}><Text style={s.bubbleLetter}>{current}</Text></Glass>}
  </View>;
}

/** Hidden strips are unreachable by touch, so a screen reader keeps the strip shown. */
function useScreenReader() {
  const [on, setOn] = useState(false);
  useEffect(() => { let live = true; AccessibilityInfo.isScreenReaderEnabled().then(value => { if (live) setOn(value); }).catch(() => {}); const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn); return () => { live = false; sub.remove(); }; }, []);
  return on;
}

const s = themed(() => StyleSheet.create({
  scrubArea: { position: 'absolute', left: 0, right: 0, paddingRight: scrubEdge, justifyContent: 'center', alignItems: 'flex-end' },
  scrubber: { width: scrubWidth, alignItems: 'center' }, scrubLetter: { flex: 1, width: scrubWidth, textAlign: 'center', color: colors.dim, fontFamily: fonts.medium, fontSize: 11, textAlignVertical: 'center' }, scrubCurrent: { color: colors.text, fontFamily: fonts.semibold },
  bubble: { position: 'absolute', right: 64, width: 64, height: 64, borderRadius: radius.panel, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.glassStrong, borderWidth: 1, borderColor: colors.hairlineStrong },
  bubbleLetter: { color: colors.text, fontFamily: fonts.semibold, fontSize: 30 },
}));
