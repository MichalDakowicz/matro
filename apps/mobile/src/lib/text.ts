import { runtimeText } from '../../../../packages/core/client/media-text.js';

/** "1 season", "2 seasons". */
export const plural = (count: number, noun: string, many = noun + 's') => `${count} ${count === 1 ? noun : many}`;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Episode names parsed from file names often repeat the show and the code: "Lighthouse Keepers S01E01 Arrival" -> "Arrival". */
export function cleanEpisodeName(name: string, show: string, episode?: number | null) {
  let text = name.trim();
  if (show.trim()) text = text.replace(new RegExp('^' + show.trim().split(/\s+/).map(escape).join('[\\s._-]+') + '[\\s._-]*', 'i'), '');
  text = text.replace(/^(?:S\d{1,2}[\s._-]*E\d{1,3}|\d{1,2}x\d{1,3})\b[\s._:-]*/i, '');
  if (episode != null) text = text.replace(new RegExp('^0*' + episode + '[\\s.)_-]+(?=\\S)'), '');
  return text || (episode != null ? `Episode ${episode}` : name.trim());
}

/** Poster card line. Shows: seasons and year; everything else: year, or the file format. */
export const titleMeta = (kind: string, year: string | number | undefined, seasons: number, format?: string) =>
  kind === 'show' ? [plural(seasons, 'season'), year].filter(Boolean).join(' · ') : String(year || format || '');

/** The title page's meta line, in the browser app's order (`detail-sub` in packages/browser-ui/app.js). */
export const titleFacts = (item: { kind: string; format?: string }, meta: { year?: string | number; genres?: string[]; runtime?: number }, seasons: number, episodes: number) => [
  meta.year, meta.genres?.slice(0, 3).join(' · '),
  item.kind === 'show' ? `${plural(seasons, 'season')} · ${plural(episodes, 'episode')}` : runtimeText(meta.runtime ?? NaN),
  item.kind === 'show' ? 'Series' : item.kind === 'audio' ? 'Audio' : 'Movie', item.format,
].filter(Boolean).join(' · ');

/** Search result line: kind, year, then a movie's runtime or a show's size. */
export const resultMeta = (kind: string, year: string | number | undefined, seasons: number, minutes?: number) =>
  [kind === 'show' ? 'Series' : 'Movie', year, kind === 'show' ? plural(seasons, 'season') : runtimeText(minutes ?? NaN)].filter(Boolean).join(' · ');

/** The reel's line under the title: what TMDB knows, else what the files say. */
export function reelLine(kind: string, meta: { people?: string[]; year?: string | number; genres?: string[] }, files: { format: string; root?: string; season: number | null }[]) {
  const known = [meta.people?.slice(0, 2).join(', '), meta.year, meta.genres?.slice(0, 2).join(', ')].filter(Boolean);
  if (known.length) return known.join(' · ');
  const folder = files[0]?.root?.split(/[\\/]/).filter(Boolean).pop() || 'Library';
  return (kind === 'show' ? ['Series', plural(new Set(files.map(file => file.season)).size, 'season'), plural(files.length, 'episode'), folder] : ['Movie', files[0]?.format, folder]).filter(Boolean).join(' · ');
}

export { rememberQuery } from '../../../../packages/core/client/library-browse.js';
