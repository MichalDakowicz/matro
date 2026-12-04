import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from './TvFocus';
import { useMotionChoice } from '../lib/motion-choice';
import { motionReduced } from '../lib/motion-rule';
import { colors, radius } from '../theme';

/** Matro's one motion curve, cubic-bezier(.2,.75,.15,1). */
export const curve = Easing.bezier(.2, .75, .15, 1);

let reduced = false;
const listeners = new Set<() => void>();
const setReduced = (value: boolean) => { reduced = value; listeners.forEach(listener => listener()); };
AccessibilityInfo.isReduceMotionEnabled().then(setReduced).catch(() => {});
AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The Motion setting over the system "remove animations" one. Tilt, lift and scale motion check it; fades and colour changes may stay. */
export const useReduceMotion = () => motionReduced(useMotionChoice(), useSyncExternalStore(subscribe, () => reduced, () => false));

/**
 * Press feedback for cards, the phone's version of the web's poster hover: the artwork rises, grows and tilts while a
 * deeper shadow fades in; `caption` stays still. `flat` only rises (continue cards). With reduce-motion on it only dims.
 */
export function Lift({ style, children, caption, flat, ...props }: PressableProps & { style?: StyleProp<ViewStyle>; children?: ReactNode; caption?: ReactNode; flat?: boolean }) {
  const reduce = useReduceMotion(), value = useRef(new Animated.Value(0)).current;
  useEffect(() => { if (reduce) { value.stopAnimation(); value.setValue(0); } }, [reduce, value]);
  useEffect(() => () => value.stopAnimation(), [value]);
  const to = (target: number) => { if (reduce) { value.stopAnimation(); value.setValue(0); } else if (!isAndroidTv) Animated.timing(value, { toValue: target, duration: 450, easing: curve, useNativeDriver: true }).start(); };
  const between = <T extends number | string>(from: T, until: T) => value.interpolate({ inputRange: [0, 1], outputRange: [from, until] as number[] | string[] });
  return <Pressable {...props} style={({ pressed }) => [style as ViewStyle, reduce && pressed && { opacity: .7 }]} onPressIn={event => { to(1); props.onPressIn?.(event); }} onPressOut={event => { to(0); props.onPressOut?.(event); }}>
    <Animated.View style={{ transform: reduce ? [] : flat ? [{ translateY: between(0, -3) }] : [{ translateY: between(0, -6) }, { rotate: between('0deg', '-1deg') }, { scale: between(1, 1.03) }] }}>
      {!flat && !reduce && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius.poster, boxShadow: colors.liftShadow, opacity: value }]} />}
      {children}
    </Animated.View>
    {caption}
  </Pressable>;
}
