import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as ScreenOrientation from 'expo-screen-orientation';
import { isAndroidTv } from '../components/TvFocus';
import { createPlayerOrientationController, type EntryOrientation, type OrientationLockTarget, type PhysicalOrientation } from './orientation';

const orientationLocks: Record<OrientationLockTarget, ScreenOrientation.OrientationLock> = {
  default: ScreenOrientation.OrientationLock.DEFAULT,
  landscape: ScreenOrientation.OrientationLock.LANDSCAPE,
  portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP,
  'landscape-left': ScreenOrientation.OrientationLock.LANDSCAPE_LEFT,
  'landscape-right': ScreenOrientation.OrientationLock.LANDSCAPE_RIGHT,
};

const readEntryOrientation = async (): Promise<EntryOrientation> => {
  const value = await ScreenOrientation.getOrientationAsync();
  if (value === ScreenOrientation.Orientation.LANDSCAPE_LEFT) return 'landscape-left';
  if (value === ScreenOrientation.Orientation.LANDSCAPE_RIGHT) return 'landscape-right';
  return 'portrait';
};

type PhysicalOrientationModule = {
  canObservePhysicalOrientation?(): boolean;
  addListener?(
    event: 'onPhysicalOrientation',
    listener: (event: { orientation?: PhysicalOrientation }) => void,
  ): { remove(): void };
};

const physicalOrientationModule = Platform.OS === 'android'
  ? requireOptionalNativeModule<PhysicalOrientationModule>('MatroKeepAlive')
  : null;

const observePhysicalOrientation = (listener: (orientation: PhysicalOrientation) => void): (() => void) | null => {
  if (!physicalOrientationModule?.canObservePhysicalOrientation?.() || !physicalOrientationModule.addListener) return null;
  const subscription = physicalOrientationModule.addListener('onPhysicalOrientation', event => {
    if (event?.orientation === 'portrait' || event?.orientation === 'landscape') listener(event.orientation);
  });
  return () => subscription.remove();
};

export const orientation = createPlayerOrientationController({
  isTv: isAndroidTv,
  readOrientation: readEntryOrientation,
  apply: target => target === 'default' ? ScreenOrientation.unlockAsync() : ScreenOrientation.lockAsync(orientationLocks[target]),
  observePhysicalOrientation,
});
