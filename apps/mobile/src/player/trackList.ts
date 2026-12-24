import { channelLabel, flagLabels, groupTracks, matchesTrack, trackFlags, trackTitle } from '../../../../packages/core/client/track-groups.js';
import type { Track } from '../lib/server';
import { delayLabel, trackName } from './playerView.ts';

/** Matches the web player: a filter from 9 usable subtitles, "Your languages" / "Other languages" sections from 7 tracks. */
export const SUBTITLE_FILTER_AT = 8, SUBTITLE_GROUP_AT = 6;

type Flagged = Track & { forced?: boolean; sdh?: boolean; commentary?: boolean };
type Entry = { track: Track; title: string; labels: string[]; usable: boolean; position: number; detail?: string };
type Group = { language: string; name: string; preferred: boolean; tracks: Entry[]; folded: Entry[] };
export type SubtitleItem =
  | { kind: 'section'; key: string; label: string }
  | { kind: 'track'; key: string; index: number; name: string; title: string; meta: string; usable: boolean; /** A release name, shown whole. */ wrap?: boolean }
  | { kind: 'more'; key: string; language: string; label: string; open: boolean }
  | { kind: 'empty'; key: string; text: string };

const usableCount = (tracks: Track[]) => tracks.filter(track => track.text || track.bitmap).length;
export const subtitleFilterShown = (tracks: Track[]) => usableCount(tracks) > SUBTITLE_FILTER_AT;
export const filterPlaceholder = (tracks: Track[]) => `Filter ${usableCount(tracks)} subtitles`;

/** Subtitles grouped by language, the account's and the audio's languages first. Repeats and unplayable tracks fold under
 * "N more" per language; a filter searches them too. Off and an external file are drawn by the list itself. */
export function subtitleItems(tracks: Track[], { preferences, audioLanguage, selected, query = '', unfolded = new Set<string>() }:
  { preferences?: object; audioLanguage?: string; selected: number | null; query?: string; unfolded?: Set<string> }): SubtitleItem[] {
  const words = query.trim();
  const groups: Group[] = groupTracks(tracks, { preferences, audioLanguage, selected });
  const sections = tracks.length > SUBTITLE_GROUP_AT && !words && groups.some(group => group.preferred);
  const items: SubtitleItem[] = [];
  let section = '', shown = 0;
  for (const group of groups) {
    const open = !!words || unfolded.has(group.language);
    const entries = (open ? [...group.tracks, ...group.folded] : group.tracks).filter(entry => !words || matchesTrack(group, entry, words));
    if (!entries.length && (words || !group.folded.length)) continue;
    const label = group.preferred ? 'Your languages' : 'Other languages';
    if (sections && label !== section) { items.push({ kind: 'section', key: `section-${label}`, label }); section = label; }
    for (const { track, title, labels, usable, position, detail } of entries) {
      const { found, uploaded } = track as Track;
      const note = found ? 'Found on OpenSubtitles' : uploaded ? 'Uploaded' : track.sidecar ? 'File next to video' : track.bitmap ? 'Image' : usable ? '' : 'Can’t play';
      items.push({ kind: 'track', key: `track-${track.index}`, index: track.index, name: group.language === 'und' ? `Track ${position}` : group.name,
        title, meta: [...labels, detail, note].filter(Boolean).join(' · '), usable, ...(found || uploaded ? { wrap: true } : {}) });
    }
    shown += entries.length;
    if (group.folded.length && !words) items.push({ kind: 'more', key: `more-${group.language}`, language: group.language, open,
      label: open ? `Fewer ${group.name} tracks` : `${group.folded.length} more ${group.name} ${group.folded.length === 1 ? 'track' : 'tracks'}` });
  }
  if (words && !shown) items.push({ kind: 'empty', key: 'empty', text: `No subtitles match “${words}”.` });
  return items;
}

const CODECS: Record<string, string> = { aac: 'AAC', ac3: 'AC-3', eac3: 'E-AC-3', dts: 'DTS', truehd: 'TrueHD', flac: 'FLAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis', alac: 'ALAC' };
/** AAC, AC-3, DTS: always shown, so two "English · Stereo" tracks still read apart. */
export const codecLabel = (codec?: string) => !codec ? '' : CODECS[codec.toLowerCase()] || (codec.toLowerCase().startsWith('pcm') ? 'PCM' : codec.toUpperCase());
/** "5.1 · AC-3 · Commentary" beside an audio track; its title only when it adds to the language. */
export const audioMeta = (track: Track) => [channelLabel(track.channels), codecLabel(track.codec), ...flagLabels(trackFlags(track as Flagged))].filter(Boolean).join(' · ');
export const audioTitle = (track: Track) => trackTitle(track);
/** The audio list's rows. Tracks that would read the same ("English · Stereo · AAC" twice) lead with "Track N", as subtitles
 * tell repeats apart; it goes first so a narrow phone truncates the shared tail, not the difference. */
export function audioRows(audio: Track[], nameOf: (language: string) => string) {
  const rows = audio.map((track, i) => ({ track, name: trackName(track.language, i + 1, nameOf), title: audioTitle(track), meta: audioMeta(track) }));
  const same = (a: typeof rows[number], b: typeof rows[number]) => a.name === b.name && a.title.toLowerCase() === b.title.toLowerCase() && a.meta === b.meta;
  return rows.map((row, i) => rows.some((other, j) => j !== i && same(row, other)) ? { ...row, meta: [`Track ${i + 1}`, row.meta].filter(Boolean).join(' · ') } : row);
}

/** What the Timing & style row shows: the delays that are set, "Subtitles +0.4 s · Audio −0.2 s". */
export const timingMeta = (delay: number, audioDelay: number) =>
  [Math.abs(delay) >= .05 && `Subtitles ${delayLabel(delay)}`, Math.abs(audioDelay) >= .05 && `Audio ${delayLabel(audioDelay)}`].filter(Boolean).join(' · ');

/** A saved tier this title does not list (it would not shrink the picture) plays as Original, which is how the menu shows it. */
export const shownQuality = (qualities: { id: string }[], chosen: string) => qualities.some(q => q.id === chosen) ? chosen : 'original';
