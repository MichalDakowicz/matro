// Per-device streaming choices that depend on the network: which quality a new stream starts with.

/** The artboard's four tiers for mobile data. "Auto" lets the server cap a stream the connection cannot carry. */
export const MOBILE_QUALITIES = [
  { id: 'original', label: 'Original' },
  { id: 'auto', label: 'Auto' },
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
] as const;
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
