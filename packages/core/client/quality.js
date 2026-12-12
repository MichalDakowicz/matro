// Stream quality for server playback. The ids match the server's tiers in playback/encoding.cjs.
export const QUALITIES = [
  { id: 'original', label: 'Original', detail: 'As stored, no re-encoding when possible' },
  // A saved copy only: between Original and 1080p for 4K sources. Servers below api 3 do not know it, and playback's own picker leaves it out.
  { id: '1440p', label: '1440p', height: 1440, mbps: 12, detail: 'Up to 12 Mbit/s', saveOnly: true },
  { id: '1080p', label: '1080p', height: 1080, mbps: 8, detail: 'Up to 8 Mbit/s' },
  { id: '720p', label: '720p', height: 720, mbps: 4, detail: 'Up to 4 Mbit/s' },
  { id: '480p', label: '480p', height: 480, mbps: 1.5, detail: 'Up to 1.5 Mbit/s' }
];
// Each tier caps both height and bitrate, including on sources below its height.
// Original, then the tiers smaller than the picture: a tier whose box (its height by 16:9) already holds the picture would
// only re-encode it at the same size, so a 1920×800 film offers 720p and 480p, not a second 1080p.
// `tall`: the server knows 1440p (api 3); an older one would answer 400, so it is left out.
// A tier's frame as the encoder sizes it (QUALITIES in playback/encoding.cjs): 16:9, its width rounded up to an even number, so 480p is 854 wide.
const frameWidth = q => Math.ceil(q.height * 8 / 9) * 2;
const shrinks = (q, { width = 0, height = 0 }) => !height || height > q.height || width > frameWidth(q);
export const qualityOptions = (video, tall = true) => video ? QUALITIES.filter(q => (tall || !q.saveOnly) && (q.id === 'original' || shrinks(q, video))) : [];
const AUDIO_BYTES_PER_CHANNEL_SECOND = 8000; // about 64 kbit/s a channel; no per-track bitrate is probed
/** Rough bytes one saved title takes at a size tier. A tier caps the picture's bitrate and adds 192 kbit/s for each audio track beyond the first, so it never exceeds the file; Original keeps the file minus the audio tracks not kept.
 * @param {{ size?: number, duration?: number }} item @param {string} id @param {{ channels?: number }[]} [dropped] audio tracks the save leaves out @param {number} [extra] audio tracks kept beyond the first */
export function estimateSaveBytes({ size = 0, duration = 0 } = {}, id, dropped = [], extra = 0) {
  const tier = QUALITIES.find(q => q.id === id);
  if (tier?.mbps && duration) return Math.min(size, duration * (tier.mbps * 125_000 + extra * 24_000));
  const left = dropped.reduce((sum, track) => sum + (track.channels || 2), 0) * AUDIO_BYTES_PER_CHANNEL_SECOND * duration;
  return Math.max(size * 0.5, size - left);
}
export const knownQuality = id => QUALITIES.some(q => q.id === id) ? id : 'original';
const playbackOptions = [{ id: 'auto', label: 'Auto', detail: 'Choose a stream for the connection' }, ...QUALITIES.filter(q => !q.saveOnly)];
export const playbackQualities = video => video ? playbackOptions : [];
// The player's own menu for one title: Original first, named by its size ("Original · 1080p"), the tiers that shrink it,
// then Auto. A tier that would not shrink the picture (its own size, or above it) would read as a second "1080p", so it is
// listed only while it is the current choice (`current`, from the saved or mobile-data setting): it still streams as that
// tier and caps the bitrate, so the menu shows what plays and Original stays a real switch.
export const titleQualities = (video, current) => {
  if (!video) return [];
  const size = resolutionLabel(video.width, video.height);
  const tiers = QUALITIES.filter(q => q.id !== 'original' && !q.saveOnly && (shrinks(q, video) || q.id === current));
  return [{ ...QUALITIES[0], label: size ? `Original · ${size}` : QUALITIES[0].label, detail: 'As stored' }, ...tiers, playbackOptions[0]];
};
export const qualityPreference = id => playbackOptions.some(q => q.id === id) ? id : 'auto';

/** @param {string} preference @param {{ video?: unknown, bitrate?: number }} info
 * @param {string} hostname @param {number} [downlink] Estimated network throughput in Mbit/s. */
export function streamQuality(preference, info, hostname, downlink) {
  if (!info.video) return 'original';
  // A chosen tier (the mobile-data cap included) always streams as that tier: at the picture's own size it still caps the bitrate.
  if (preference !== 'auto') return knownQuality(preference);
  if (hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname)) return 'original';
  // Leave room for bitrate spikes and audio when the browser reports a link estimate.
  const budget = downlink && downlink > 0 ? Math.min(8, downlink * 0.8) : 8;
  if (!info.bitrate || info.bitrate <= budget * 1e6) return 'original';
  return QUALITIES.find(q => q.mbps && !q.saveOnly && q.mbps <= budget)?.id ?? '480p';
}
// The usual name for a picture's size, judged by its 16:9 height so a 1920×800 scope film still reads 1080p.
const RESOLUTIONS = [[2000, '4K'], [1400, '1440p'], [1000, '1080p'], [700, '720p'], [540, '576p'], [440, '480p']];
export function resolutionLabel(width, height) {
  const tall = Math.max(height || 0, Math.round((width || 0) * 9 / 16));
  return tall ? RESOLUTIONS.find(([min]) => tall >= min)?.[1] || 'SD' : '';
}
