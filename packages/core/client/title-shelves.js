/**
 * TMDB collections with at least two of the given movies, members in the order given.
 * @param {import('./server.ts').Item[][]} groups
 * @param {(item: import('./server.ts').Item) => import('./server.ts').Metadata | null} metadata
 */
export function collectionShelves(groups, metadata) {
  /** @type {Map<string, { id: string, name: string, groups: import("./server.ts").Item[][] }>} */
  const collections = new Map();
  for (const items of groups) {
    const collection = metadata(items[0])?.collection;
    if (!collection || items[0].kind !== 'movie') continue;
    const id = 'tmdb-' + collection.id;
    const shelf = collections.get(id);
    if (shelf) shelf.groups.push(items);
    else collections.set(id, { id, name: collection.name, groups: [items] });
  }
  return [...collections.values()].filter(shelf => shelf.groups.length > 1);
}

/**
 * The Movies grid with each collection packed into one entry where its first member stood.
 * @param {import('./server.ts').Item[][]} groups
 * @param {(item: import('./server.ts').Item) => import('./server.ts').Metadata | null} metadata
 * @returns {(import('./server.ts').Item[] | { id: string, name: string, groups: import("./server.ts").Item[][] })[]}
 */
export function packCollections(groups, metadata) {
  const shelves = new Map(collectionShelves(groups, metadata).flatMap(shelf => shelf.groups.map(items => [items, shelf])));
  const placed = new Set();
  return groups.flatMap(items => {
    const shelf = shelves.get(items);
    if (!shelf) return [items];
    if (placed.has(shelf)) return [];
    placed.add(shelf);
    return [shelf];
  });
}
