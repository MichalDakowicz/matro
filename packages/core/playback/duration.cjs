const positive = value => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };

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
  const played = streams.filter(s => s.codec_type === 'audio' || (s.codec_type === 'video' && !s.disposition?.attached_pic))
    .map(s => positive(s.duration) || tagSeconds(s));
  if (!total || !played.length || !played.every(Boolean)) return total;
  const end = Math.max(...played);
  // For Matroska subtitles ffprobe copies the container length into `duration`, so only the track's own tag counts there.
  const matroska = /matroska/.test(format.format_name);
  const stray = streams.some(s => {
    if (s.codec_type !== 'subtitle') return false;
    const own = tagSeconds(s) || (matroska ? 0 : positive(s.duration));
    // The tag counts from the first cue, so it can fall a few minutes short of the container.
    return own > end + 60 && Math.abs(total - own) <= 300;
  });
  return stray ? end : total;
}

module.exports = { mediaDuration };
