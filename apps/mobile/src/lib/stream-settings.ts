import { onMeteredNetwork } from './offline-network';
import { loadMkvDirect, loadMobileQuality, loadQuality } from './storage';
import { mobileQualityPreference, qualityFor } from './stream-choice';

export { onMeteredNetwork };

/** What a stream opened now starts with: the quality for this network, and whether an MKV may play as stored. */
export async function loadStreamSettings() {
  const [general, mobile, metered, mkv] = await Promise.all([loadQuality(), loadMobileQuality(), onMeteredNetwork(), loadMkvDirect()]);
  return { metered, mkv, quality: qualityFor({ general, mobile: mobileQualityPreference(mobile), metered }) };
}
