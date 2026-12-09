import { letterStarts } from '../../../../packages/core/client/library-browse.js';

export { letterStarts };

/** Which of `count` evenly spaced letters sits under a finger `y` dp down a strip `height` dp tall. */
export const letterAt = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, Math.floor(y / height * count)));

/** The fractional position (0 = first letter's centre) of a finger `y` dp down a strip, for the bulge that follows it. */
export const letterPos = (count: number, y: number, height: number) => Math.min(count - 1, Math.max(0, y / height * count - .5));

/** The title a jump may scroll to: the letter's first title, or nothing once the letter or that title has left the grid. */
export function jumpIndex(starts: { letter: string; index: number }[], letter: string, count: number) {
  const index = starts.find(entry => entry.letter === letter)?.index;
  return index !== undefined && index >= 0 && index < count ? index : null;
}
