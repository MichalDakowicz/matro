import { playbackQualities } from '../../../../packages/core/client/quality.js';

export const MOBILE_QUALITIES = playbackQualities(true);
export type MobileQuality = typeof MOBILE_QUALITIES[number]['id'];
export const mobileQualityPreference = (id: unknown): MobileQuality => MOBILE_QUALITIES.find(q => q.id === id)?.id ?? 'auto';

/** The quality preference a new stream starts with: the mobile-data choice on a metered network, the everyday choice otherwise. */
export const qualityFor = ({ general, mobile, metered }: { general: string; mobile: string; metered: boolean }) => metered ? mobileQualityPreference(mobile) : general;

/** Whether this connection is billed or capped: mobile data, or a Wi-Fi network Android marks as metered. Ethernet, VPN and unknown networks count as not metered, so their quality is left alone. */
export function isMetered({ networkType, connected, unmeteredWifi }: { networkType?: string; connected?: boolean; unmeteredWifi?: boolean }) {
  if (connected === false) return false;
  if (networkType === 'CELLULAR') return true;
  return networkType === 'WIFI' && unmeteredWifi === false;
}
