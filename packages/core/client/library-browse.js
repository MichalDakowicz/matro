const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
// Letters NFKD does not take apart, folded by hand so they sort and file under the plain Latin letter.
const folds = { ł: 'l', ß: 'ss', ø: 'o', đ: 'd', æ: 'ae', œ: 'oe', þ: 'th', ð: 'd', ı: 'i', ħ: 'h', ŀ: 'l' };

/** One key for sorting and filing a title: a leading "The", "A" or "An" dropped, accents stripped, lower case, plain Latin. */
export const sortKey = name => String(name ?? '').trim().replace(/^(?:the|an?)\s+/i, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[łßøđæœþðıħŀ]/g, letter => folds[letter]);

/** A single A–Z letter, or "#" for digits, symbols, empty and non-Latin titles. */
export const keyLetter = key => /^[a-z]/.test(key) ? key[0].toUpperCase() : '#';
export const titleLetter = name => keyLetter(sortKey(name));

/** Search labels and file paths for all items grouped under a library title. */
export function searchText(items, metadata) {
  return [items[0]?.group, metadata?.title, ...(metadata?.people || []),
    ...items.flatMap(item => [item.title, item.path])].filter(Boolean).join(' ').toLowerCase();
}

/** Title order shared by every client: the "#" titles first as one block, then A–Z by the folded key. */
export function compareTitles(a, b) {
  const left = sortKey(a), right = sortKey(b);
  return (keyLetter(left) === '#' ? 0 : 1) - (keyLetter(right) === '#' ? 0 : 1) || nameOrder.compare(left, right);
}

export function browseTitles(groups, { sort, genre, short }, metadata, name, progress) {
  const rows = groups.flatMap(items => {
    const title = items[0], meta = metadata(title);
    if (genre && !meta?.genres?.includes(genre)) return [];
    if (short) {
      const seconds = title.duration || progress[title.id]?.duration || (meta?.runtime || 0) * 60;
      if (!(seconds > 0 && seconds < 40 * 60)) return [];
    }
    const value = sort === 'added' ? items.reduce((latest, item) => Math.max(latest, item.added || 0), 0)
      : sort === 'year' ? Number(meta?.year) || 0
      : sort === 'rating' ? Number(meta?.rating) || 0 : 0;
    return [{ items, value, name: name(title) }];
  });
  return rows.sort((a, b) => b.value - a.value || compareTitles(a.name, b.name)).map(row => row.items);
}

/** Recent searches: newest first, no repeats, nothing shorter than two letters. */
export function rememberQuery(list, query, limit = 6) {
  const text = query.trim().replace(/\s+/g, ' ');
  if (text.length < 2) return list;
  return [text, ...list.filter(entry => entry.toLowerCase() !== text.toLowerCase())].slice(0, limit);
}

/** The letters present in a list already sorted by `compareTitles`, each with the index of its first title. */
export function letterStarts(names) {
  const starts = [];
  names.forEach((name, index) => {
    const letter = titleLetter(name);
    if (!starts.some(entry => entry.letter === letter)) starts.push({ letter, index });
  });
  return starts;
}
