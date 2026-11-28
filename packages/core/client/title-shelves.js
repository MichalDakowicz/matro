const WATCH_LATER = { id: 'watch-later', name: 'Watch Later', titles: [] };

/** @param {import('./server.ts').TitleList[]} [lists] */
export function listChoices(lists = []) {
  return [lists.find(list => list.id === WATCH_LATER.id) || WATCH_LATER, ...lists.filter(list => list.id !== WATCH_LATER.id)];
}

/**
 * Watch Later and the user's own lists, in list order. TMDB collections live in the Movies view (collectionShelves).
 * @param {import('./server.ts').Item[][]} groups
 * @param {import('./server.ts').TitleList[] | undefined} lists
 * @param {(item: import('./server.ts').Item) => string} key
 */
export function titleShelves(groups, lists, key) {
  const index = new Map(groups.map(items => [key(items[0]), items]));
  return listChoices(lists).map(list => ({
    id: list.id, name: list.name, groups: list.titles.flatMap(id => { const items = index.get(id); return items ? [items] : []; }),
  })).filter(shelf => shelf.groups.length);
}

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
