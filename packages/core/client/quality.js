// Stream quality for server playback. The ids match the server's tiers in playback/encoding.cjs.
export const QUALITIES = [
  { id: 'original', label: 'Original', detail: 'As stored, no re-encoding when possible' },
  { id: '1080p', label: '1080p', height: 1080, mbps: 8, detail: 'Up to 8 Mbit/s' },
  { id: '720p', label: '720p', height: 720, mbps: 4, detail: 'Up to 4 Mbit/s' },
  { id: '480p', label: '480p', height: 480, mbps: 1.5, detail: 'Up to 1.5 Mbit/s' }
];
// Each tier caps both height and bitrate, including on sources below its height.
export const qualityOptions = video => video ? QUALITIES : [];
export const knownQuality = id => QUALITIES.some(q => q.id === id) ? id : 'original';
const playbackOptions = [{ id: 'auto', label: 'Auto', detail: 'Choose a stream for the connection' }, ...QUALITIES];
export const playbackQualities = video => video ? playbackOptions : [];
export const qualityPreference = id => playbackOptions.some(q => q.id === id) ? id : 'auto';

/** @param {string} preference @param {{ video?: unknown, bitrate?: number }} info
 * @param {string} hostname @param {number} [downlink] Estimated network throughput in Mbit/s. */
export function streamQuality(preference, info, hostname, downlink) {
  if (!info.video) return 'original';
  if (preference !== 'auto') return knownQuality(preference);
  if (hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname)) return 'original';
  // Leave room for bitrate spikes and audio when the browser reports a link estimate.
  const budget = downlink && downlink > 0 ? Math.min(8, downlink * 0.8) : 8;
  if (!info.bitrate || info.bitrate <= budget * 1e6) return 'original';
  return QUALITIES.find(q => q.mbps && q.mbps <= budget)?.id ?? '480p';
}
