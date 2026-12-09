// Wording and matching for the browse grids and search; no React, so node:test covers it.
import { plural } from './text.ts';
import { isCompleted } from '../../../../packages/core/client/watch-progress.js';
import type { Progress } from './server.ts';
import { SAVED_COPY } from '../../../../packages/core/client/offline-copy.js';

export const sortOptions = [['title', 'Title'], ['added', 'Date added'], ['year', 'Year'], ['rating', 'Rating']] as const;
export type Sort = typeof sortOptions[number][0];

/** The status chips of a poster grid and of search. */
export const statusFilters = [['all', 'All'], ['new', 'Unwatched'], ['progress', 'In progress'], ['done', 'Watched']] as const;

export const genresOf = (metadata: ({ genres?: string[] } | undefined)[]) => [...new Set(metadata.flatMap(entry => entry?.genres ?? []))].sort((a, b) => a.localeCompare(b));

/** A grid with nothing to show: filtered down to nothing, offline with nothing saved, or nothing there at all. */
export const emptyState = (total: number, admin: boolean, offline = false) => total ? { heading: '', body: 'No titles match this filter.' }
  : offline ? { heading: 'Nothing saved yet.', body: SAVED_COPY.empty }
  : { heading: 'Nothing here yet.', body: admin ? 'Add a folder on your server to fill this shelf.' : 'Titles appear here once the head account adds them.' };

export const welcomeBody = (admin: boolean) => 'All your films, shows and favourite files in one quiet place. '
  + (admin ? 'Add a folder on your server to build your library.' : 'They show up here once the head account adds a folder on the server.');

type FileItem = { id: string; kind: string; path?: string };
type Watched = Record<string, { position?: number; duration?: number; completed?: boolean } | undefined>;
/** Up to `limit` files whose path holds the typed text; the kind and status chips narrow them too. */
const fileStatus = (watched: Watched[string]) => isCompleted(watched as Progress) ? 'done' : (watched?.position ?? 0) > 0 ? 'progress' : 'new';
export function fileMatches<T extends FileItem>(items: T[], query: string, kind: string, status: string, progress: Watched, limit = 12): T[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  return items.filter(item => item.path?.toLowerCase().includes(text) && (kind === 'all' || item.kind === kind)
    && (status === 'all' || fileStatus(progress[item.id]) === status)).slice(0, limit);
}

export const searchSummary = (results: number, files: number) => `${plural(results, 'result')} across ${plural(files, 'file')}`;
