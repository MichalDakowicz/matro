// Audio and subtitle lists that stay usable with dozens of tracks (MKV files often carry 30 or more): tracks are grouped by
// language with the account's languages first, flags come from dispositions and titles, and repeats of one track fold away.
import { languageLabel } from './language-names.js';
import { isAddedSubtitle } from './subtitle-index.js';
import { normalizeLanguage, trackDefaults } from './track-preferences.js';

const SDH = /\b(sdh|cc|hi|hearing[ -]impaired|closed[ -]captions?|captions?)\b/i;
const NOISE = /\b(forced|sdh|cc|hi|hearing[ -]impaired|closed[ -]captions?|captions?|commentary|default|full|complete|subtitles?|subs?)\b/gi;
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Forced, SDH, commentary and default, from the stream's dispositions or, failing that, its title. */
export function trackFlags(track) {
  // A found subtitle's title is a release name, which says nothing about its kind: `.HI.` there is a language.
  const title = track.found ? '' : track.title || '';
  return { forced: !!track.forced || /\bforced\b/i.test(title), sdh: !!track.sdh || SDH.test(title), commentary: !!track.commentary || /\bcommentary\b/i.test(title), default: !!track.default };
}
export const flagLabels = flags => [flags.forced && 'Forced', flags.sdh && 'SDH', flags.commentary && 'Commentary', flags.default && 'Default'].filter(Boolean);

/** What a track's title adds beyond its language and flags ("English (SDH)" adds nothing; "Signs & Songs" stays). */
export function trackTitle(track) {
  if (track.found) return String(track.title || '');
  const language = normalizeLanguage(track.language);
  let rest = String(track.title || '');
  const words = language === 'und' ? [] : [languageLabel(language), String(track.language || ''), language];
  for (const word of words) if (word) rest = rest.replace(new RegExp(`(^|[^\\p{L}])${escapeRe(word)}(?=$|[^\\p{L}])`, 'giu'), '$1 ');
  const EDGE = /^[\s|,;:._\-–—/]+|[\s|,;:._\-–—/]+$/g;
  rest = rest.replace(NOISE, ' ').replace(/[([{][\s,;:._\-–—/|]*[)\]}]/g, ' ').replace(/\s+/g, ' ').replace(EDGE, '').replace(/^[([{]([^()[\]{}]*)[)\]}]$/, '$1').trim();
  return rest.length > 1 ? rest : '';
}

const usable = track => !('text' in track || 'bitmap' in track) || !!track.text || !!track.bitmap;
const kindRank = flags => flags.commentary ? 3 : flags.forced ? 2 : flags.sdh ? 1 : 0;

const FORMATS = { subrip: 'SRT', srt: 'SRT', ass: 'ASS', ssa: 'SSA', webvtt: 'WebVTT', vtt: 'WebVTT', mov_text: 'MP4 text', hdmv_pgs_subtitle: 'PGS', dvd_subtitle: 'VobSub', dvb_subtitle: 'DVB' };
// Tracks that would read the same (same title and flags) get `detail`: their format, or their track number when that repeats too.
function nameRepeats(entries) {
  const same = new Map();
  for (const entry of entries) { const key = [entry.title.toLowerCase(), ...entry.labels].join('|'); same.set(key, [...same.get(key) || [], entry]); }
  for (const list of same.values()) {
    if (list.length < 2) continue;
    const formats = list.map(entry => FORMATS[entry.track.codec] || '');
    list.forEach((entry, i) => { entry.detail = formats[i] && formats.filter(f => f === formats[i]).length === 1 ? formats[i] : `Track ${entry.position}`; });
  }
}

/** Tracks grouped by language. Each group: { language, name, preferred, tracks, folded }; an entry whose label repeats
 * another in its group carries `detail` to tell them apart. `folded` holds repeats and unplayable tracks that a list hides behind a "more" row. `selected` (a track index) is never folded.
 * @param {object[]} tracks @param {{ preferences?: object, audioLanguage?: string, selected?: number|null }} [options] */
export function groupTracks(tracks, { preferences, audioLanguage, selected = null } = {}) {
  const defaults = trackDefaults(preferences);
  const preferred = [...new Set([defaults.subtitleLanguage, defaults.audio, normalizeLanguage(audioLanguage)])].filter(l => l && l !== 'und');
  const groups = new Map();
  tracks.forEach((track, position) => {
    const language = normalizeLanguage(track.language), flags = trackFlags(track);
    if (!groups.has(language)) groups.set(language, { language, name: language === 'und' ? 'Unknown language' : languageLabel(language), preferred: preferred.includes(language), tracks: [], folded: [] });
    groups.get(language).tracks.push({ track, position: position + 1, title: trackTitle(track), flags, labels: flagLabels(flags), usable: usable(track) });
  });
  for (const group of groups.values()) {
    const entries = group.tracks.sort((a, b) => Number(!a.usable) - Number(!b.usable) || kindRank(a.flags) - kindRank(b.flags)
      || Number(!!a.track.bitmap) - Number(!!b.track.bitmap) || a.position - b.position);
    const seen = new Set();
    group.tracks = [];
    for (const entry of entries) {
      const key = [entry.title.toLowerCase(), entry.flags.forced, entry.flags.sdh, entry.flags.commentary].join('|');
      // Added subtitles are never hidden as repeats: two can share a name, and either may be the one that is on.
      const keep = entry.track.index === selected || (entry.usable && (isAddedSubtitle(entry.track) || !seen.has(key)));
      if (keep) { group.tracks.push(entry); seen.add(key); } else group.folded.push(entry);
    }
    if (group.language !== 'und') nameRepeats([...group.tracks, ...group.folded]);
  }
  return [...groups.values()].sort((a, b) => {
    const rank = g => g.preferred ? preferred.indexOf(g.language) : g.language === 'und' ? 1e6 : 1e3;
    return rank(a) - rank(b) || a.name.localeCompare(b.name);
  });
}

/** Whether a track matches every word typed into a list's filter (language name or code, title or flag). */
export function matchesTrack(group, entry, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const text = [group.name, group.language, entry.track.language, entry.track.title, entry.title, ...entry.labels].join(' ').toLowerCase();
  return words.every(word => text.includes(word));
}

/** Mono, Stereo, 5.1, 7.1 or "N channels". */
export function channelLabel(channels) {
  return ({ 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' })[channels] || (channels ? `${channels} channels` : '');
}
