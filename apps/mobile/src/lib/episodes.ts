import type { Item, Library } from '../../../../packages/core/client/server.ts';
import { episodeMeta, episodeWatched, isPrelude, metadataFor, nameFor } from '../../../../packages/core/client/library.ts';
import { titleWithoutEdition } from '../../../../packages/core/client/editions.js';
import { cleanEpisodeName } from './text.ts';

/** Episode names come from TMDB as they are written; only a name parsed from a file name is cleaned of the show and the code. */
export function episodeTitle(data: Library, item: Item) {
  if (item.kind !== 'show') return nameFor(data, item);
  if (isPrelude(item)) return item.title;
  return episodeMeta(data, item)?.name || cleanEpisodeName(titleWithoutEdition(item), nameFor(data, item), item.episode);
}

/** "Hide episode spoilers": unwatched show episodes show no still, overview or runtime. The name stays. */
export const hidesSpoilers = (data: Library, item: Item) => data.preferences.spoilerSafe === true && item.kind === 'show' && !episodeWatched(data, item);

/** Where an unfinished episode stopped. Under spoiler-safe only the elapsed time shows: no length, time left or bar. */
export const progressText = (data: Library, item: Item, left: string, elapsed: string) => hidesSpoilers(data, item) ? `${elapsed} watched` : `${left} left`;

/** Still, then backdrop, then poster; none for a hidden episode, so the generated cover shows. */
export function episodeArt(data: Library, item: Item) {
  if (hidesSpoilers(data, item)) return undefined;
  const m = metadataFor(data, item);
  return episodeMeta(data, item)?.still || m.backdrop || m.poster;
}
