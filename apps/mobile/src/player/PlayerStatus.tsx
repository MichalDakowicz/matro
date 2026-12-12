import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { Pill, styles as t } from '../components/Matro';
import { colors, fonts, themed } from '../theme';
import { chrome, motion } from './playerTheme';
import { useReduceMotion } from '../components/Motion';
import { playerMessage } from './playerView';

/** Whole seconds since `active` last turned on. The server reports no prepare progress, so elapsed time is what shows the wait is alive. */
function useElapsed(active: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!active) return;
    const started = Date.now(), timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return seconds;
}

/** The wait before playback: no card, just a quiet centred stack (spinner, what is happening, how long, Cancel). It fades in
 * after a beat so a quick start never flashes it, and appears at once with reduce-motion. */
function Preparing({ text, onCancel }: { text: string; onCancel: () => void }) {
  const reduce = useReduceMotion(), fade = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) { fade.setValue(1); return; }
    const run = Animated.timing(fade, { toValue: 1, duration: motion.base, delay: 300, easing: motion.curve, useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [reduce, fade]);
  const [label, clock] = text.split(' · ');
  return <Animated.View style={[s.preparing, { opacity: fade }]}>
    {reduce ? <View accessibilityElementsHidden importantForAccessibility="no" style={s.still} /> : <ActivityIndicator color={colors.muted} />}
    <Text accessibilityRole="text" accessibilityLiveRegion="polite" style={s.preparingLabel}>{label}</Text>
    {clock ? <Text accessibilityElementsHidden importantForAccessibility="no" style={s.clock}>{clock}</Text> : null}
    <Pressable accessibilityRole="button" accessibilityLabel="Cancel and go back" onPress={onCancel} style={({ pressed }) => [s.cancel, s.preparingCancel, pressed && { backgroundColor: chrome.fillOn }]}><Text style={s.cancelLabel}>Cancel</Text></Pressable>
  </Animated.View>;
}

/** Loading shows Preparing. An error offers Try again and, quieter, Back. */
export function PlayerStatus({ busy, error, notice, onRetry, onCancel }: { busy: boolean; error: string; notice?: string; onRetry: () => void; onCancel: () => void }) {
  const seconds = useElapsed(busy && !error), [details, setDetails] = useState(false), shown = playerMessage(busy, error, seconds);
  useEffect(() => setDetails(false), [error]);
  if (shown.kind === 'idle') return notice ? <View pointerEvents="none" style={s.notice}><View accessibilityRole="alert" style={s.line}><Text style={[s.label, { paddingRight: 12 }]}>{notice}</Text></View></View> : null;
  return <View pointerEvents="box-none" style={s.fill}>
    {shown.kind === 'error' ? <View accessibilityRole="alert" style={s.card}>
      <Text style={[t.sectionTitle, { textAlign: 'center' }]}>Couldn’t play this file.</Text>
      <Text style={[t.muted, { textAlign: 'center' }]}>{shown.text}</Text>
      {shown.details ? <Pressable accessibilityRole="button" accessibilityLabel={details ? 'Hide details' : 'Show details'} accessibilityState={{ expanded: details }} onPress={() => setDetails(value => !value)} style={s.back}><Text style={s.backLabel}>{details ? 'Hide details' : 'Show details'}</Text></Pressable> : null}
      {details && shown.details ? <Text selectable style={s.details}>{shown.details}</Text> : null}
      <Pill label="Try again" primary onPress={onRetry} />
      <Pressable accessibilityRole="button" accessibilityLabel="Back to library" onPress={onCancel} style={s.back}><Text style={s.backLabel}>Back</Text></Pressable>
    </View> : <Preparing text={shown.text} onCancel={onCancel} />}
  </View>;
}

const s = themed(() => StyleSheet.create({
  fill: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  notice: { position: 'absolute', left: 0, right: 0, top: 72, alignItems: 'center', paddingHorizontal: 20 },
  line: { minHeight: 52, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 18, paddingRight: 6, borderRadius: 999, backgroundColor: chrome.glass, borderWidth: 1, borderColor: chrome.glassLine },
  label: { flexShrink: 1, color: colors.text, fontFamily: fonts.medium, fontSize: 14 },
  cancel: { minHeight: 44, minWidth: 44, paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, borderColor: chrome.line, alignItems: 'center', justifyContent: 'center' },
  cancelLabel: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
  preparing: { alignItems: 'center', gap: 6 },
  // With Reduce Motion (Matro's own setting or the system's) the spinner stands still: a ring with one bright quarter.
  still: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: chrome.line, borderTopColor: colors.muted },
  preparingLabel: { marginTop: 10, color: colors.text, fontFamily: fonts.medium, fontSize: 15, letterSpacing: -.2 },
  clock: { color: colors.dim, fontFamily: fonts.mono, fontSize: 12.5 },
  preparingCancel: { marginTop: 14, backgroundColor: chrome.glass },
  card: { maxWidth: 360, alignItems: 'center', gap: 12, padding: 20, borderRadius: 22, backgroundColor: chrome.glass, borderWidth: 1, borderColor: chrome.glassLine },
  details: { color: colors.dim, fontFamily: fonts.mono, fontSize: 11, lineHeight: 16 },
  back: { minHeight: 44, alignItems: 'center', justifyContent: 'center' }, backLabel: { color: colors.muted, fontFamily: fonts.medium, fontSize: 14 },
}));
