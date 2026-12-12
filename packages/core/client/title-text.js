import { isCompleted } from './watch-progress.js';

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** `Resume 12:34` for a movie, `Resume S1 E2 · 12:34` for an episode (`code` is empty for a movie). */
export const resumeLabel = (code, time) => `Resume ${[code, time].filter(Boolean).join(' · ')}`;

/** Episode row state: `Watched`, `{m:ss} watched`, or nothing. `format` turns seconds into a time. */
export function episodeState(entry, format, watched = false) {
  // `watched`: another edition of the episode was finished; this file's own position still counts for resuming.
  if (watched || isCompleted(entry)) return 'Watched';
  return entry?.position > 0 ? `${format(entry.position)} watched` : '';
}

/** History row state: where playback stopped, with the length when it is known. */
export function stoppedAt(entry, format) {
  if (isCompleted(entry)) return 'Finished';
  return entry.duration > 0 ? `Stopped at ${format(entry.position)} of ${format(entry.duration)}` : `Stopped at ${format(entry.position)}`;
}

export const markLabel = done => done ? 'Mark unwatched' : 'Mark watched';
export const markSeasonLabel = done => `Mark season ${done ? 'unwatched' : 'watched'}`;
export const markShowLabel = done => `Mark show ${done ? 'unwatched' : 'watched'}`;

/** Season chip: the season and how many of its episodes are watched. */
export const seasonChip = (label, watched, total) => `${label} ${watched}/${total}`;

/** Save state to row text. A movie says `Save offline`, an episode `Save episode offline`. */
export const saveLabel = (state, episode) => ({ saved: 'Saved offline', saving: 'Saving…', unavailable: 'Unavailable', idle: episode ? 'Save episode offline' : 'Save offline' })[state];

/** `Save season 1 offline`, `Save specials offline`, `Save {group} offline` from a seasonKey. */
export const saveSeasonLabel = key => `Save ${typeof key === 'string' ? key : key === 0 ? 'specials' : `season ${key}`} offline`;
export const saveFromLabel = (code, group) => `Save from ${code} to ${group ? `the end of ${group}` : 'season end'}`;
export const saveAllLabel = 'Save all episodes';
export const savePace = count => `${plural(count, 'episode')} · saved two at a time`;

/** Line above a history or Up next entry: `Show · S1 E2` (just `S1 E2` without a `name`), `Movie · 2024`, `Audio`; watched entries are prefixed.
 * @param {{ kind?: string }} item @param {{ name?: string, code?: string, year?: string | number, watched?: boolean }} [info] */
export function itemKicker(item, { name, code, year, watched } = {}) {
  const line = item.kind === 'show' ? [name, code].filter(Boolean).join(' · ') : item.kind === 'audio' ? 'Audio' : year ? `Movie · ${year}` : 'Movie';
  return watched ? `Watched · ${line}` : line;
}
