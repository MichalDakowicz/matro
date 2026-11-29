import { useEffect, useRef, useState } from 'react';
import { Platform, type GestureResponderEvent } from 'react-native';
import * as Brightness from 'expo-brightness';
import { isAndroidTv } from '../components/TvFocus';
import { isBoosted, volumeLabel } from './volume';
import { DOUBLE_TAP_MS, DOUBLE_TAP_SECONDS, swipeLevel, swipeTarget, tapZone, type SwipeTarget, type TapZone } from './playerTools';

type Touches = GestureResponderEvent['nativeEvent']['touches'];
type Stage = { onTouchStart: (event: GestureResponderEvent) => void; onTouchMove: (event: GestureResponderEvent) => void; onTouchEnd: (event: GestureResponderEvent) => void; onTouchCancel: (event: GestureResponderEvent) => void; onPress: () => void };

/**
 * Double-tap on the left or right third seeks 10 seconds; a vertical drag on the left half sets the brightness, on the right half the player volume.
 * It wraps the pinch handlers instead of replacing them: a second finger cancels both gestures, so pinch-to-fill is untouched.
 * Brightness is Android only: it overrides this window, and leaving the player hands it back to the system setting.
 */
// shortcut: the player remounts per title, so the brightness resets on the next episode; keep it in module state if users ask.
const brightnessGesture = Platform.OS === 'android' && !isAndroidTv;

export function usePlayerGestures({ stage, width, height, onTap, seekBy, volume, setVolume, maxVolume = 1 }: { stage: Stage; width: number; height: number; onTap: () => void; seekBy: (seconds: number) => void; volume: () => number; setVolume: (value: number) => void; maxVolume?: number }) {
  const [label, setLabel] = useState('');
  const touch = useRef<{ x: number; y: number; start: number; target: SwipeTarget | null; multi: boolean; swiped: boolean }>({ x: 0, y: 0, start: 0, target: null, multi: false, swiped: false });
  const brightness = useRef<number | null>(null);
  const last = useRef<{ at: number; zone: TapZone } | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null), labelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (pending.current) clearTimeout(pending.current); if (labelTimer.current) clearTimeout(labelTimer.current); }, []);
  useEffect(() => {
    if (!brightnessGesture) return;
    void Brightness.getBrightnessAsync().then(value => { brightness.current ??= value; }, () => {});
    return () => { void Brightness.restoreSystemBrightnessAsync().catch(() => {}); };
  }, []);
  const show = (text: string) => { setLabel(text); if (labelTimer.current) clearTimeout(labelTimer.current); labelTimer.current = setTimeout(() => setLabel(''), 800); };

  const tap = () => {
    if (touch.current.multi || touch.current.swiped) return;
    const zone = tapZone(touch.current.x, width), now = Date.now();
    if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    if (zone !== 'center' && last.current?.zone === zone && now - last.current.at < DOUBLE_TAP_MS) {
      last.current = null;
      const seconds = zone === 'left' ? -DOUBLE_TAP_SECONDS : DOUBLE_TAP_SECONDS;
      seekBy(seconds); show(`${seconds > 0 ? '+' : '−'}${DOUBLE_TAP_SECONDS} s`);
      return;
    }
    last.current = { at: now, zone };
    // A side tap waits briefly in case it is the first half of a double tap.
    if (zone === 'center') onTap(); else pending.current = setTimeout(() => { pending.current = null; onTap(); }, DOUBLE_TAP_MS);
  };
  const first = (touches: Touches) => touches[0];
  return { label, tap, bind: {
    ...stage,
    onTouchStart: (event: GestureResponderEvent) => {
      const { touches } = event.nativeEvent, point = first(touches);
      if (touches.length === 1) {
        const target = swipeTarget(point.pageX, point.pageY, width, height);
        const usable = target === 'volume' || (target === 'brightness' && brightnessGesture);
        touch.current = { x: point.pageX, y: point.pageY, start: target === 'volume' ? volume() : brightness.current ?? .5, target: usable ? target : null, multi: false, swiped: false };
      }
      else touch.current.multi = true;
      stage.onTouchStart(event);
    },
    onTouchMove: (event: GestureResponderEvent) => {
      const { touches } = event.nativeEvent, point = first(touches), state = touch.current;
      if (touches.length > 1) state.multi = true;
      else if (!state.multi && state.target) {
        const dy = state.y - point.pageY;
        if (state.swiped || (Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(point.pageX - state.x) * 1.5)) {
          state.swiped = true;
          if (state.target === 'volume') {
            const next = swipeLevel(state.start, dy, height, maxVolume);
            setVolume(next); show(`Volume ${volumeLabel(next)}${isBoosted(next) ? ' · Boost' : ''}`);
          } else {
            const next = swipeLevel(state.start, dy, height);
            brightness.current = next;
            void Brightness.setBrightnessAsync(next).catch(() => {});
            show(`Brightness ${volumeLabel(next)}`);
          }
        }
      }
      stage.onTouchMove(event);
    },
  } };
}
