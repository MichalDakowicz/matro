const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Title sort key: a leading "The", "A" or "An" is ignored, so "The Matrix" sorts and jumps under M. */
export const sortName = (name: string) => name.trim().replace(/^(?:the|an?)\s+/i, '');
export const compareNames = (a: string, b: string) => order.compare(sortName(a), sortName(b));

/** A–Z once accents are dropped; digits and anything else file under "#". */
export function letterOf(name: string) {
  const first = sortName(name).normalize('NFD').charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : '#';
}

/** The letters present in a list already sorted by `compareNames`, each with the grid row its first title sits on. */
export function letterRows(names: string[], columns: number) {
  const rows: { letter: string; row: number }[] = [];
  names.forEach((name, index) => {
    const letter = letterOf(name);
    if (!rows.some(entry => entry.letter === letter)) rows.push({ letter, row: Math.floor(index / columns) });
  });
  return rows;
}

/** Which of `count` evenly spaced letters sits under a finger `y` dp down a strip `height` dp tall. */
export const letterAt = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, Math.floor(y / height * count)));
