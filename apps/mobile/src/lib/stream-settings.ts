import { onMeteredNetwork } from './offline-network';
import { loadMobileQuality, loadQuality } from './storage';
import { mobileQualityPreference, qualityFor } from './stream-choice';

export { onMeteredNetwork };

/** What a stream opened now starts with: the quality for this network. */
export async function loadStreamSettings() {
  const [general, mobile, metered] = await Promise.all([loadQuality(), loadMobileQuality(), onMeteredNetwork()]);
  return { metered, quality: qualityFor({ general, mobile: mobileQualityPreference(mobile), metered }) };
}
