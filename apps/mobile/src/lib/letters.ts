import { titleLetter } from '../../../../packages/core/client/library-browse.js';

/** The letters present in a list already sorted by `compareTitles`, each with the index of its first title. */
export function letterStarts(names: string[]) {
  const starts: { letter: string; index: number }[] = [];
  names.forEach((name, index) => {
    const letter = titleLetter(name);
    if (!starts.some(entry => entry.letter === letter)) starts.push({ letter, index });
  });
  return starts;
}

/** Which of `count` evenly spaced letters sits under a finger `y` dp down a strip `height` dp tall. */
export const letterAt = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, Math.floor(y / height * count)));

/** The title a jump may scroll to: the letter's first title, or nothing once the letter or that title has left the grid. */
export function jumpIndex(starts: { letter: string; index: number }[], letter: string, count: number) {
  const index = starts.find(entry => entry.letter === letter)?.index;
  return index !== undefined && index >= 0 && index < count ? index : null;
}
