// ffprobe gives a stream its length as a number, or (Matroska) only as an "HH:MM:SS.fraction" tag.
function streamSeconds(stream) {
  const tags = stream.tags || {};
  const tag = tags.DURATION || tags[Object.keys(tags).find(key => key.startsWith('DURATION-'))];
  const [, h, m, s] = /^(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(tag || '') || [];
  return Number(stream.duration) || (h ? h * 3600 + m * 60 + Number(s) : 0);
}

// A container is as long as its longest track, and a stray last subtitle cue can run an hour past the film.
function mediaDuration({ format, streams = [] }) {
  const total = Number(format?.duration) || 0;
  const picture = streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!streams.some(s => s.codec_type === 'subtitle') || (picture && !streamSeconds(picture))) return total;
  const played = Math.max(0, ...streams.filter(s => s === picture || s.codec_type === 'audio').map(streamSeconds));
  return played && total - played > 60 ? played : total;
}

module.exports = { mediaDuration };
