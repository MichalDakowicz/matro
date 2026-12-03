import { requireOptionalNativeModule } from 'expo';
import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network';
import { Platform } from 'react-native';
import { isMetered } from './stream-choice';

type WifiKeepAlive = {
  isUnmeteredWifi?(): boolean;
  scheduleWifiResume?(): void;
  cancelWifiResume?(): void;
};
const keepAlive = Platform.OS === 'android' ? requireOptionalNativeModule<WifiKeepAlive>('MatroKeepAlive') : null;
export const WIFI_WAIT = 'Waiting for unmetered Wi-Fi';
export const onUnmeteredWifi = () => keepAlive?.isUnmeteredWifi?.() === true;
export const scheduleWifiResume = () => { try { keepAlive?.scheduleWifiResume?.(); } catch { /* Older APKs fall back to foreground resume. */ } };
export const cancelWifiResume = () => { try { keepAlive?.cancelWifiResume?.(); } catch { /* Best-effort cancellation. */ } };

export function watchWifi(listener: (available: boolean) => void) {
  const subscription = addNetworkStateListener(() => listener(onUnmeteredWifi()));
  return () => subscription.remove();
}

/** True on mobile data or a Wi-Fi network marked metered; false when the phone cannot tell. */
export async function onMeteredNetwork() {
  try {
    const state = await getNetworkStateAsync();
    const unmeteredWifi = typeof keepAlive?.isUnmeteredWifi === 'function' ? keepAlive.isUnmeteredWifi() : undefined;
    return isMetered({ networkType: state.type, connected: state.isConnected, unmeteredWifi });
  } catch { return false; }
}
