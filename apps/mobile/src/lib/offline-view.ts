import type { Item, Library, Progress } from './server';
import { titleKey } from '../../../../packages/core/client/library.ts';

export type OfflineLibrary = Library & { catalogIds: string[]; /** Every title the server listed, saved or not: dismissals and watched marks are decided over all of an episode's files. */ catalog: Item[] };
/** What the offline library shows: only the saved files, with the progress the phone holds for all of them. */
export const offlineView = (data: Library, saved: ReadonlySet<string>, progress: Record<string, Progress>): OfflineLibrary =>
  ({ ...data, items: data.items.filter(item => saved.has(item.id)), progress, folders: [], catalogIds: data.items.map(item => item.id), catalog: data.items });
/** The episodes of the show `item` belongs to, from the whole catalogue when the library is the offline one. */
export const showEpisodes = (data: Library & { catalog?: Item[] }, item: Item) => (data.catalog ?? data.items).filter(other => other.kind === 'show' && titleKey(other) === titleKey(item));
