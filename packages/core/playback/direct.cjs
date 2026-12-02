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
// Video: Android hardware decodes 8-bit H.264, HEVC and VP9 up to 2160p; 10-bit HEVC (Main10) is capped at 1080p because
// software 4K Main10 decoders drop frames instead of failing. 10-bit H.264 and AV1 are left out (no reliable decoder, and a slow
// software AV1 decoder stutters instead of failing, so nothing would fall back). HDR and Dolby Vision stay on the transcode,
// and only single-video-stream files with a fresh probe (colorVersion 2) qualify.
// Audio: the first audio track (which /direct plays and the player pins) must be one the platform decodes; choosing another
// audio track switches to the transcode. AC-3, E-AC-3, DTS and TrueHD are licensed decoders that many phones lack.
const MKV_VIDEO = { h264: ['yuv420p'], hevc: ['yuv420p', 'yuv420p10le'], vp9: ['yuv420p'] };
const MKV_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];
function canDirectPlayMkv(file, info) {
  if (!/\.mkv$/i.test(file) || info.colorVersion !== 2 || info.videoStreams !== 1) return false;
  const { video } = info;
  if (!video || video.hdr || video.dovi) return false;
  const { codec, pixelFormat, height } = video;
  const maxHeight = pixelFormat === 'yuv420p10le' ? 1080 : 2160;
  if (!(height > 0 && height <= maxHeight) || !MKV_VIDEO[codec]?.includes(pixelFormat)) return false;
  const first = info.audio?.[0];
  return !first || MKV_AUDIO.includes(first.codec);
}
module.exports = { canDirectPlay, canDirectPlayMkv };
