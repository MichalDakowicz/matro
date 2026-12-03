const positive = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };
const timestamp = (value, fallback = 0) => value != null && Number.isFinite(Number(value)) ? Number(value) : fallback;

// Matroska keeps a track's length in an "HH:MM:SS.fraction" tag; a plain DURATION is newer than a copied DURATION-eng.
function tagSeconds({ tags = {} }) {
  for (const key of ['DURATION', ...Object.keys(tags).filter(name => name.startsWith('DURATION-'))]) {
    const [, h, m, s] = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(tags[key] || '') || [];
    const seconds = positive(h * 3600 + m * 60 + Number(s));
    if (seconds) return seconds;
  }
  return 0;
}

// A container is as long as its longest track, and a stray last subtitle cue can run an hour past the film.
// It is shortened only on evidence: every picture and sound track has a length, and a subtitle track explains the rest.
function mediaDuration({ format, streams = [] }) {
  const total = positive(format?.duration);
  if (!total) return total;
  const matroska = /matroska/.test(format.format_name);
  // Lavf writes Matroska's segment duration and its own DURATION tags from timestamp zero.
  const lavf = matroska && /^Lavf/.test(format.tags?.ENCODER || format.tags?.encoder || '');
  const start = lavf ? 0 : timestamp(format.start_time);
  const trackEnd = (stream, subtitle = false) => {
    // ffprobe copies the container duration into Matroska subtitle streams.
    const duration = subtitle && matroska ? 0 : positive(stream.duration);
    const tagged = tagSeconds(stream);
    if (!duration && !tagged) return null;
    if (!duration && lavf && !Object.keys(stream.tags || {}).some(key => key.startsWith('_STATISTICS_WRITING_APP'))) return tagged;
    return timestamp(stream.start_time, start) + (duration || tagged);
  };
  const played = streams.filter(s => s.codec_type === 'audio' || (s.codec_type === 'video' && !s.disposition?.attached_pic))
    .map(s => trackEnd(s));
  if (!played.length || played.includes(null)) return total;
  const end = Math.max(...played), containerEnd = start + total;
  if (end <= start || containerEnd - end <= 60) return total;
  const stray = streams.some(s => {
    if (s.codec_type !== 'subtitle') return false;
    const ownEnd = trackEnd(s, true);
    return ownEnd !== null && ownEnd - end > 60 && Math.abs(containerEnd - ownEnd) <= 300;
  });
  return stray ? end - start : total;
}

module.exports = { mediaDuration };
