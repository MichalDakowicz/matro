import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { asMotionChoice, type MotionChoice } from './motion-rule';

const KEY = 'matro.motion';
let choice: MotionChoice = 'system';
const listeners = new Set<() => void>();
const set = (next: MotionChoice) => { if (next === choice) return; choice = next; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Stored per device, like the theme choice. */
export const loadMotionChoice = async () => {
  try { set(asMotionChoice(await AsyncStorage.getItem(KEY))); } catch { /* keep System */ }
};
export const setMotionChoice = (next: MotionChoice) => { set(next); void AsyncStorage.setItem(KEY, next).catch(() => {}); };
export const useMotionChoice = () => useSyncExternalStore(subscribe, () => choice);
