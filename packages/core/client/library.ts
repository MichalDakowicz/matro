import type { Info, Item, Library, Metadata, Preferences, Track, TrackPreference } from './server';
import { sidecarSubtitleIndex, uploadSubtitleIndex } from './subtitle-index.js';
import { initialTracks, offlineStart as startTracks, offlineTrackPatch as trackPatch, savedServes as servesTracks } from './track-preferences.js';
export { playedLength } from './watch-progress.js';
import { compareEditions, compareEpisodes, continueWatching, groupTitles, isCompleted, resumeTarget } from './watch-progress.js';
import { collapseEpisodes } from './editions.js';
export { chosenEdition, editionDetail, editionNames, editionServer, editionsOf, rememberEdition } from './editions.js';
export const trackKey = (item: Item) => item.groupId || item.group;
export const titleKey = (item: Item) => item.kind === 'show' ? item.groupId || item.group : item.editionGroup || item.id;
export const metadataFor = (data: Library, item: Item): Metadata => data.metadata[titleKey(item)] || (!item.editionGroup && !item.prelude && data.metadata[item.id]) || {};
export const nameFor = (data: Library, item: Item) => metadataFor(data, item).title || item.group;
// Folder groups ("Director's Cut", files numbered by name) and preludes do not match the show's listed episodes.
export const isPrelude = (item: Pick<Item, 'prelude'>) => Boolean(item.prelude);
export const episodeCode = (item: Pick<Item, 'prelude' | 'season' | 'episode'>) => isPrelude(item) ? 'Prelude' : `S${item.season ?? 1} E${item.episode}`;
export const episodeHeading = (item: Pick<Item, 'prelude' | 'episode'>, label: string) => isPrelude(item) ? label : `${item.episode}. ${label}`;
export const episodeMeta = (data: Library, item: Item) => item.seasonGroup || isPrelude(item) ? undefined : metadataFor(data, item).episodes?.[String(item.season)]?.[String(item.episode)];
export const episodeName = (data: Library, item: Item) => episodeMeta(data, item)?.name || item.title;
export const formatTime = (value: number) => {
  const n = Math.max(0, Math.floor(value || 0));
  return `${n >= 3600 ? Math.floor(n / 3600) + ':' : ''}${String(Math.floor(n / 60) % 60).padStart(n >= 3600 ? 2 : 1, '0')}:${String(n % 60).padStart(2, '0')}`;
};
/** `edition`: a server that reports editions (api 3) shows one file per episode, the one its title plays. */
export function groupLibrary(items: Item[], edition?: { preferences: Preferences; progress: Library['progress'] }) {
  return groupTitles(items).map(group => group[0].editionGroup && group[0].kind !== 'show'
    ? group.sort(compareEditions)
    : edition && group[0].kind === 'show' ? collapseEpisodes(group.sort(compareEpisodes), edition.preferences, edition.progress) : group.sort(compareEpisodes));
}
export const resumeItem = (data: Library, items: Item[], fallback?: Item) => resumeTarget(items, data.progress, fallback);
export const statusOf = (data: Library, items: Item[]) => (items[0].editionGroup && items[0].kind !== 'show' ? items.some(i => isCompleted(data.progress[i.id])) : items.every(i => isCompleted(data.progress[i.id]))) ? 'done' : items.some(i => data.progress[i.id]?.position > 0 || isCompleted(data.progress[i.id])) ? 'progress' : 'new';
export const continueItems = (data: Library, groups: Item[][]) => continueWatching(groups, data.progress);
export function subtitleTracks(info: Info): Track[] {
  return [
    ...info.embedded,
    ...info.uploaded.map(track => ({ index: uploadSubtitleIndex(track.id), language: track.language, title: track.name, codec: 'vtt', text: true, forced: track.kind === 'forced', sdh: track.kind === 'sdh' })),
    ...(info.files || []).map(track => ({ ...track, index: sidecarSubtitleIndex(track.id), text: true, sidecar: true })),
  ];
}

export function savedServes(saved: Info, full: Info, choice?: TrackPreference, preferences?: Preferences): boolean {
  return servesTracks({ audio: saved.audio, subtitles: subtitleTracks(saved) }, { audio: full.audio, subtitles: subtitleTracks(full) }, choice, preferences);
}
const tracksOf = (info: Info) => ({ audio: info.audio, subtitles: subtitleTracks(info) });
export const offlineStart = (info: Info, choice?: TrackPreference, preferences?: Preferences): { audio: number | null; burn: number | null } => startTracks(tracksOf(info), choice, preferences);
export const offlineTrackPatch = (info: Info, start: { audio: number | null; burn: number | null }, picked: { audio?: number | null; burn?: number | null }): TrackPreference | null => trackPatch(tracksOf(info), start, picked);
export { initialTracks, matchTrack } from './track-preferences.js';
export function languageName(value: string) {
  if (!value || value === 'und') return 'Unknown language';
  const aliases: Record<string, string> = { eng: 'en', pol: 'pl', jpn: 'ja', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it', rus: 'ru', por: 'pt', chi: 'zh', zho: 'zh', kor: 'ko' };
  const code = aliases[value] || value;
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch { return ({ en: 'English', pl: 'Polish', ja: 'Japanese', es: 'Spanish', fr: 'French', de: 'German' } as Record<string, string>)[code] || code; }
}
