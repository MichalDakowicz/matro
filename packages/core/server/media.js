const { execFile } = require('node:child_process');
const config = require('./config');
const { hdrColor } = require('../playback/color.cjs');
const { mediaDuration } = require('../playback/duration.cjs');

function run(binary, args, { timeout = 30000, input, maxBuffer = 32 * 1024 * 1024, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { timeout, maxBuffer, windowsHide: true, encoding }, (error, stdout, stderr) =>
      error ? reject(new Error(String(stderr).slice(-600) || error.message)) : resolve(stdout));
    if (input !== undefined) child.stdin.on('error', () => {}), child.stdin.end(input);
  });
}
const TEXT_SUBS = ['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text'];
const BITMAP_SUBS = ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub'];

function parseProbe(data) {
  const streams = data.streams || [];
  const videos = streams.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const video = videos[0];
  const hdr = video && hdrColor(video);
  const dovi = !!video?.side_data_list?.some(d => d.side_data_type === 'DOVI configuration record');
  return {
    colorVersion: 2,
    trackVersion: 2, // subtitle default and SDH flags; older cached probes are refreshed for them
    duration: mediaDuration(data),
    videoStreams: videos.length,
    video: video ? { codec: video.codec_name, width: video.width, height: video.height, pixelFormat: video.pix_fmt, ...(hdr ? { hdr } : {}), ...(dovi ? { dovi: true } : {}) } : null,
    audio: streams.filter(s => s.codec_type === 'audio').map(s => ({ index: s.index, language: s.tags?.language || 'und', title: s.tags?.title || '', codec: s.codec_name, channels: s.channels, default: !!s.disposition?.default })),
    subtitles: streams.filter(s => s.codec_type === 'subtitle').map(s => ({ index: s.index, language: s.tags?.language || 'und', title: s.tags?.title || '', codec: s.codec_name,
      forced: !!s.disposition?.forced, default: !!s.disposition?.default, sdh: !!s.disposition?.hearing_impaired, text: TEXT_SUBS.includes(s.codec_name), bitmap: BITMAP_SUBS.includes(s.codec_name) })),
    chapters: (data.chapters || []).map(c => ({ start: Number(c.start_time), title: c.tags?.title || 'Chapter' }))
  };
}

async function probe(file) {
  return parseProbe(JSON.parse(await run(config.ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', file])));
}
// Browsers play these as-is with range requests; anything else goes through the FFmpeg stream.
const { canDirectPlay, canDirectPlayMkv } = require('../playback/direct.cjs');
module.exports = { run, probe, parseProbe, canDirectPlay, canDirectPlayMkv, TEXT_SUBS, BITMAP_SUBS };
