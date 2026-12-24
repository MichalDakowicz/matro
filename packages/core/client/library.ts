import type { Info, Item, Library, Metadata, Preferences, Track, TrackPreference } from './server';
import { sidecarSubtitleIndex, uploadSubtitleIndex } from './subtitle-index.js';
import { initialTracks, offlineStart as startTracks, offlineTrackPatch as trackPatch, savedServes as servesTracks } from './track-preferences.js';
export { playedLength } from './watch-progress.js';
import { compareEditions, compareEpisodes, continueWatching, episodeCompleted, groupTitles, includeEpisodeEditions, isCompleted, resumeTarget } from './watch-progress.js';
import { collapseEpisodes, episodeEditionServer } from './editions.js';
export { chosenEdition, editionDetail, editionKey, editionNames, editionServer, titleWithoutEdition, episodeEditionServer, editionsOf, rememberEdition } from './editions.js';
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
/** Servers with episode editions show one file per episode, the one its title plays. */
export function groupLibrary(items: Item[], edition?: { preferences: Preferences; progress: Library['progress'] }) {
  return groupTitles(items).map(group => group[0].editionGroup && group[0].kind !== 'show'
    ? group.sort(compareEditions)
    : edition && group[0].kind === 'show' ? collapseEpisodes(group.sort(compareEpisodes), edition.preferences, edition.progress) : group.sort(compareEpisodes));
}
const fullEpisodes = (data: Library, items: Item[]) => episodeEditionServer(data) ? includeEpisodeEditions(items, data.items) : items;
export const episodeWatched = (data: Library, item: Item) => episodeCompleted(item, data.items ?? [], data.progress);
export const resumeItem = (data: Library, items: Item[], fallback?: Item) => resumeTarget(fullEpisodes(data, items), data.progress, fallback, data.preferences);
export const statusOf = (data: Library, items: Item[]) => {
  const done = (item: Item) => episodeCompleted(item, data.items ?? [], data.progress);
  if (items[0].editionGroup && items[0].kind !== 'show' ? items.some(done) : items.every(done)) return 'done';
  return fullEpisodes(data, items).some(item => data.progress[item.id]?.position > 0 || done(item)) ? 'progress' : 'new';
};
export const continueItems = (data: Library, groups: Item[][]) => continueWatching(groups.map(items => fullEpisodes(data, items)), data.progress, data.preferences);
export function subtitleTracks(info: Info): Track[] {
  return [
    ...info.embedded,
    // A negative id is a file added on this device and still waiting to be uploaded; that is its index too.
    ...info.uploaded.map(track => ({ index: track.id < 0 ? track.id : uploadSubtitleIndex(track.id), language: track.language, title: track.name, codec: 'vtt', text: true, forced: track.kind === 'forced', sdh: track.kind === 'sdh', uploaded: true, found: track.found })),
    ...(info.files || []).map(track => ({ ...track, index: sidecarSubtitleIndex(track.id), text: true, sidecar: true })),
  ];
}

export function savedServes(saved: Info, full: Info, choice?: TrackPreference, preferences?: Preferences): boolean {
  return servesTracks({ audio: saved.audio, subtitles: subtitleTracks(saved) }, { audio: full.audio, subtitles: subtitleTracks(full) }, choice, preferences);
}
const tracksOf = (info: Info) => ({ audio: info.audio, subtitles: subtitleTracks(info) });
export const offlineStart = (info: Info, choice?: TrackPreference, preferences?: Preferences): { audio: number | null; burn: number | null } => startTracks(tracksOf(info), choice, preferences);
export const offlineTrackPatch = (info: Info, start: { audio: number | null; burn: number | null }, picked: { audio?: number | null; burn?: number | null }, itemId?: string): TrackPreference | null => trackPatch(tracksOf(info), start, picked, itemId);
import { languageLabel } from './language-names.js';
export { addedPatch, choiceFor, initialTracks, matchTrack, pickedPatch } from './track-preferences.js';
export function languageName(value: string) {
  if (!value || value === 'und') return 'Unknown language';
  // A regional form (pt-BR) is named by Intl where the runtime has it; plain codes come from the table, which Hermes needs.
  if (/[-_]/.test(value)) try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(value) || languageLabel(value); } catch { /* the table below */ }
  return languageLabel(value);
}
