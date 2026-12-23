import { compareTitles } from './library-browse.js';

/**
 * TMDB collections with at least two of the given movies, members oldest first (no year last, same year by title).
 * @param {import('./server.ts').Item[][]} groups
 * @param {(item: import('./server.ts').Item) => import('./server.ts').Metadata | null} metadata
 */
export function collectionShelves(groups, metadata) {
  /** @type {Map<string, { id: string, name: string, groups: import("./server.ts").Item[][], rank: number }>} */
  const collections = new Map();
  for (const items of groups) {
    const collection = metadata(items[0])?.collection;
    if (!collection || items[0].kind !== 'movie') continue;
    // TMDB files "X Prequel Collection" apart from "X Collection"; one franchise reads as one shelf.
    const base = collection.name.replace(/\s+(?:prequel|sequel|reboot|spin-?off)s?\b/i, '').trim().toLowerCase();
    const shelf = collections.get(base);
    if (!shelf) { collections.set(base, { id: 'tmdb-' + collection.id, name: collection.name, groups: [items], rank: collection.id }); continue; }
    shelf.groups.push(items);
    // The lowest id is the original collection: it names the shelf and keeps its id stable.
    if (collection.id < shelf.rank) Object.assign(shelf, { id: 'tmdb-' + collection.id, name: collection.name, rank: collection.id });
  }
  const year = items => Number(metadata(items[0])?.year) || Infinity, name = items => metadata(items[0])?.title || items[0].group;
  const order = (a, b) => (year(a) < year(b) ? -1 : year(a) > year(b) ? 1 : 0) || compareTitles(name(a), name(b));
  return [...collections.values()].filter(shelf => shelf.groups.length > 1).map(({ rank, ...shelf }) => ({ ...shelf, groups: shelf.groups.sort(order) }));
}

/**
 * The Movies grid with each collection packed into one entry where its first member stood; `lead` is that member, for letter rails.
 * @param {import('./server.ts').Item[][]} groups
 * @param {(item: import('./server.ts').Item) => import('./server.ts').Metadata | null} metadata
 * @returns {(import('./server.ts').Item[] | { id: string, name: string, groups: import("./server.ts").Item[][], lead: import("./server.ts").Item[] })[]}
 */
export function packCollections(groups, metadata) {
  const shelves = new Map(collectionShelves(groups, metadata).flatMap(shelf => shelf.groups.map(items => [items, shelf])));
  const placed = new Set();
  return groups.flatMap(items => {
    const shelf = shelves.get(items);
    if (!shelf) return [items];
    if (placed.has(shelf)) return [];
    placed.add(shelf);
    return [{ ...shelf, lead: items }];
  });
}
