import { requireOptionalNativeModule } from 'expo';
import { getNetworkStateAsync } from 'expo-network';
import { Platform } from 'react-native';
import { loadMobileQuality, loadQuality } from './storage';
import { isMetered, mobileQualityPreference, qualityFor } from './stream-choice';

// The same native module the Wi-Fi-only downloads ask. Older builds lack the call, and iOS has no such module.
const keepAlive = Platform.OS === 'android' ? requireOptionalNativeModule<{ isUnmeteredWifi?: () => boolean }>('MatroKeepAlive') : null;

/** True on mobile data or a Wi-Fi network marked metered; false when the phone cannot tell. */
export async function onMeteredNetwork() {
  try {
    const state = await getNetworkStateAsync();
    const unmeteredWifi = typeof keepAlive?.isUnmeteredWifi === 'function' ? keepAlive.isUnmeteredWifi() : undefined;
    return isMetered({ networkType: state.type, connected: state.isConnected, unmeteredWifi });
  } catch { return false; }
}

/** What a stream opened now starts with: the quality for this network. */
export async function loadStreamSettings() {
  const [general, mobile, metered] = await Promise.all([loadQuality(), loadMobileQuality(), onMeteredNetwork()]);
  return { metered, quality: qualityFor({ general, mobile: mobileQualityPreference(mobile), metered }) };
}
