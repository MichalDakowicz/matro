import { requireOptionalNativeModule } from 'expo';
import { addNetworkStateListener, getNetworkStateAsync, NetworkStateType, type NetworkState } from 'expo-network';
import { Platform } from 'react-native';

const keepAlive = Platform.OS === 'android' ? requireOptionalNativeModule<{ isUnmeteredWifi(): boolean }>('MatroKeepAlive') : null;
export const WIFI_WAIT = 'Waiting for unmetered Wi-Fi';
export const onUnmeteredWifi = () => keepAlive?.isUnmeteredWifi?.() === true;
const allowed = (state: NetworkState) => state.isConnected === true && state.type === NetworkStateType.WIFI
  && onUnmeteredWifi();

export const wifiAvailable = () => getNetworkStateAsync().then(allowed).catch(() => false);
export function watchWifi(listener: (available: boolean) => void) {
  const subscription = addNetworkStateListener(state => listener(allowed(state)));
  return () => subscription.remove();
}
