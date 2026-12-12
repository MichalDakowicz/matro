import type { Item, Library, Progress } from './server';
import { titleKey } from '../../../../packages/core/client/library.ts';

export type OfflineLibrary = Library & { catalogIds: string[]; /** Every title the server listed, saved or not: dismissals and watched marks are decided over all of an episode's files. */ catalog: Item[] };
/** What the offline library shows: only the saved files, with the progress the phone holds for all of them. */
export const offlineView = (data: Library, saved: ReadonlySet<string>, progress: Record<string, Progress>): OfflineLibrary =>
  ({ ...data, items: data.items.filter(item => saved.has(item.id)), progress, folders: [], catalogIds: data.items.map(item => item.id), catalog: data.items });
/** The episodes of the show `item` belongs to, from the whole catalogue when the library is the offline one. */
export const showEpisodes = (data: Library & { catalog?: Item[] }, item: Item) => (data.catalog ?? data.items).filter(other => other.kind === 'show' && titleKey(other) === titleKey(item));
/** The show index for one marking batch: each show's files are collected once, however many episodes are marked. */
export function showIndex(data: Library & { catalog?: Item[] }) {
  const byShow = new Map<string, Item[]>();
  for (const item of data.catalog ?? data.items) if (item.kind === 'show') { const key = titleKey(item), list = byShow.get(key); if (list) list.push(item); else byShow.set(key, [item]); }
  return (item: Item) => byShow.get(titleKey(item)) ?? [item];
}
/** What a dismissal covers: every file of the show in the whole catalogue, so a later mark in the same session still sees it. */
export const dismissalScope = (data: Library & { catalog?: Item[] }, item: Item, group: Item[]) => item.kind === 'show' ? showEpisodes(data, item) : group;
