import { titleLetter } from '../../../../packages/core/client/library-browse.js';

/** The letters present in a list already sorted by `compareTitles`, each with the grid row its first title sits on. */
export function letterRows(names: string[], columns: number) {
  const rows: { letter: string; row: number }[] = [];
  names.forEach((name, index) => {
    const letter = titleLetter(name);
    if (!rows.some(entry => entry.letter === letter)) rows.push({ letter, row: Math.floor(index / columns) });
  });
  return rows;
}

/** Which of `count` evenly spaced letters sits under a finger `y` dp down a strip `height` dp tall. */
export const letterAt = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, Math.floor(y / height * count)));

/** The row a jump may scroll to: the letter's row, or nothing once the letter or its row has left the grid. */
export function jumpRow(rows: { letter: string; row: number }[], letter: string, rowCount: number) {
  const row = rows.find(entry => entry.letter === letter)?.row;
  return row !== undefined && row >= 0 && row < rowCount ? row : null;
}
