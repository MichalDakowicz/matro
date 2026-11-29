import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, type GestureResponderEvent } from 'react-native';
import * as Brightness from 'expo-brightness';
import { isAndroidTv } from '../components/TvFocus';
import { isBoosted, volumeLabel } from './volume';
import { createBrightnessOverride, createPlayerGestures } from './playerTools';

type Stage = { onTouchStart: (event: GestureResponderEvent) => void; onTouchMove: (event: GestureResponderEvent) => void; onTouchEnd: (event: GestureResponderEvent) => void; onTouchCancel: (event: GestureResponderEvent) => void; onPress: () => void };

/**
 * Double-tap on the left or right third seeks 10 seconds. On Android phones a vertical drag on the left half sets the brightness,
 * on the right half the player volume; iOS keeps the right-third volume drag.
 * It wraps the pinch handlers instead of replacing them: a second finger cancels both gestures, so pinch-to-fill is untouched.
 * Brightness overrides this window only during foreground playback outside PiP and the error screen; otherwise the system level is back.
 */
// shortcut: the player remounts per title, so the brightness resets on the next episode; keep it in module state if users ask.
const androidPhone = Platform.OS === 'android' && !isAndroidTv;

export function usePlayerGestures({ stage, width, height, onTap, seekBy, volume, setVolume, maxVolume = 1, brightnessAllowed = true }: { stage: Stage; width: number; height: number; onTap: () => void; seekBy: (seconds: number) => void; volume: () => number; setVolume: (value: number) => void; maxVolume?: number; brightnessAllowed?: boolean }) {
  const [label, setLabel] = useState('');
  const [foreground, setForeground] = useState(() => AppState.currentState !== 'background');
  const labelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const props = useRef({ width, height, onTap, seekBy, volume, setVolume, maxVolume });
  props.current = { width, height, onTap, seekBy, volume, setVolume, maxVolume };
  const { core, brightness } = useMemo(() => {
    const show = (text: string) => { setLabel(text); if (labelTimer.current) clearTimeout(labelTimer.current); labelTimer.current = setTimeout(() => setLabel(''), 800); };
    const brightness = createBrightnessOverride({
      set: value => { void Brightness.setBrightnessAsync(value).catch(() => {}); },
      restore: () => { void Brightness.restoreSystemBrightnessAsync().catch(() => {}); },
    });
    const core = createPlayerGestures({
      android: androidPhone,
      size: () => props.current,
      canSwipe: target => target === 'volume' || (androidPhone && brightness.allowed()),
      level: target => target === 'volume' ? props.current.volume() : brightness.start(),
      maxVolume: () => props.current.maxVolume,
      setLevel: (target, value) => {
        if (target === 'volume') { props.current.setVolume(value); show(`Volume ${volumeLabel(value)}${isBoosted(value) ? ' · Boost' : ''}`); }
        else if (brightness.set(value)) show(`Brightness ${volumeLabel(value)}`);
      },
      onTap: () => props.current.onTap(),
      onSeek: seconds => { props.current.seekBy(seconds); show(`${seconds > 0 ? '+' : '−'}${Math.abs(seconds)} s`); },
    });
    return { core, brightness };
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => { subscription.remove(); core.dispose(); if (labelTimer.current) clearTimeout(labelTimer.current); };
  }, [core]);
  useEffect(() => {
    if (!androidPhone) return;
    void Brightness.isUsingSystemBrightnessAsync()
      .then(system => system ? Brightness.getSystemBrightnessAsync() : Brightness.getBrightnessAsync())
      .then(override => brightness.seed(override), () => {});
    return () => brightness.release();
  }, [brightness]);
  useEffect(() => { if (androidPhone) brightness.allow(foreground && brightnessAllowed); }, [brightness, foreground, brightnessAllowed]);

  return { label, tap: core.tap, bind: {
    ...stage,
    onTouchStart: (event: GestureResponderEvent) => { core.start(event.nativeEvent.touches); stage.onTouchStart(event); },
    onTouchMove: (event: GestureResponderEvent) => { core.move(event.nativeEvent.touches); stage.onTouchMove(event); },
  } };
}
