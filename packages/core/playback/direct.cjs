const { hdrDirectType } = require('./color.cjs');

function canDirectPlay(file, info, { hdr = false } = {}) {
  if (!/\.(mp4|m4v|mov|webm)$/i.test(file) || !info.video) return false;
  const first = info.audio[0];
  if (first && !['aac', 'mp3', 'opus', 'vorbis'].includes(first.codec)) return false;
  if (info.video.hdr) return hdr && !!hdrDirectType(file, info);
  return ['h264', 'vp8', 'vp9'].includes(info.video.codec) && (!info.video.pixelFormat || info.video.pixelFormat === 'yuv420p');
}

// Android's ExoPlayer plays Matroska itself, so an MKV whose streams the phone decodes can skip the transcode. Browsers cannot,
// so this is a separate flag that only clients which opt in (the Android app) act on; canDirectPlay stays false for MKV.
// Video: Android hardware decodes 8-bit H.264, HEVC and VP9; 10-bit HEVC (Main10) is common on phones but device dependent, so
// the player's error fallback covers the ones that cannot. 10-bit H.264 and AV1 are left out (no reliable decoder, and a slow
// software AV1 decoder stutters instead of failing, so nothing would fall back). HDR stays on the tone-mapping transcode.
// Audio: every track must be one the platform decodes, because the player may pick any of them. AC-3, E-AC-3, DTS and TrueHD are
// licensed decoders that many phones lack, and an unsupported audio track plays silently instead of raising an error.
const MKV_VIDEO = { h264: ['yuv420p'], hevc: ['yuv420p', 'yuv420p10le'], vp9: ['yuv420p'] };
const MKV_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];
function canDirectPlayMkv(file, info) {
  if (!/\.mkv$/i.test(file) || !info.video || info.video.hdr) return false;
  const { codec, pixelFormat } = info.video;
  return !!MKV_VIDEO[codec]?.includes(pixelFormat || 'yuv420p') && info.audio.every(track => MKV_AUDIO.includes(track.codec));
}
module.exports = { canDirectPlay, canDirectPlayMkv };
