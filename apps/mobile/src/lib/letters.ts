import { letterStarts } from '../../../../packages/core/client/library-browse.js';

export { letterStarts };

/** Which of `count` evenly spaced letters sits under a finger `y` dp down a strip `height` dp tall. */
export const letterAt = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, Math.floor(y / height * count)));

/** The fractional position (0 = first letter's centre) of a finger `y` dp down a strip, for the bulge that follows it. */
export const letterPos = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, y / height * count - .5));

/** The letter of the title in the middle of a fixed-row grid scrolled `offset` dp: the row under the window's centre, its middle column. */
export function centreLetter(starts: { letter: string; index: number }[], offset: number, view: number, start: number, rowHeight: number, columns: number, count: number) {
  if (!starts.length || count < 1) return undefined;
  const row = Math.max(0, Math.floor((offset + view / 2 - start) / rowHeight)), index = Math.min(count - 1, row * columns + Math.floor(columns / 2));
  return [...starts].reverse().find(entry => entry.index <= index)?.letter ?? starts[0].letter;
}

/** The title a jump may scroll to: the letter's first title, or nothing once the letter or that title has left the grid. */
export function jumpIndex(starts: { letter: string; index: number }[], letter: string, count: number) {
  const index = starts.find(entry => entry.letter === letter)?.index;
  return index !== undefined && index >= 0 && index < count ? index : null;
}
