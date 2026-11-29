import { requireOptionalNativeModule } from 'expo';
import { addNetworkStateListener } from 'expo-network';
import { Platform } from 'react-native';

const keepAlive = Platform.OS === 'android' ? requireOptionalNativeModule<{ isUnmeteredWifi(): boolean }>('MatroKeepAlive') : null;
export const WIFI_WAIT = 'Waiting for unmetered Wi-Fi';
export const onUnmeteredWifi = () => keepAlive?.isUnmeteredWifi?.() === true;

export function watchWifi(listener: (available: boolean) => void) {
  const subscription = addNetworkStateListener(() => listener(onUnmeteredWifi()));
  return () => subscription.remove();
}
