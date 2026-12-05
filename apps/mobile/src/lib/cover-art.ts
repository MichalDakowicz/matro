// The browser app's generated cover (`.art` and `.art.v1`–`.v3` in packages/browser-ui/styles.css) as layers, painted bottom first.
// Hue and variant come from the shared coverSeed, so a title gets the same cover on every platform.
import { coverSeed } from '../../../../packages/core/client/cover-seed.js';

export type Stop = { at: number; color: string; opacity?: number };
export type Layer =
  | { type: 'linear'; angle: number; stops: Stop[] } // CSS gradient angle
  | { type: 'ellipse'; x: number; y: number; rx: number; ry: number; color: string; opacity: number; until: number } // fractions of the box
  | { type: 'sun'; x: number; y: number; r: number; color: string; opacity: number } // r: fraction of the farthest-corner distance
  | { type: 'bands'; colors: string[] } // equal horizontal thirds
  | { type: 'stripes'; every: number; width: number; color: string; opacity: number }; // vertical lines, dp

export const hsl = (h: number, s: number, l: number) => `hsl(${(h % 360 + 360) % 360}, ${s}%, ${l}%)`;

/** `forced` 0 is the plain recipe the browser app gives cast photos and transfer cards (a hue, no variant class). */
export function coverArt(key: string, forced?: 0): { hue: number; variant: number; layers: Layer[] } {
  const seed = coverSeed(key), h = seed.hue, variant = forced ?? seed.variant;
  const down = (stops: Stop[]): Layer => ({ type: 'linear', angle: 180, stops });
  const layers: Layer[] = variant === 1 ? [
    down([{ at: 0, color: hsl(h, 55, 58) }, { at: .62, color: hsl(h - 20, 55, 22) }, { at: 1, color: hsl(h - 30, 45, 8) }]),
    { type: 'sun', x: .5, y: .38, r: .095, color: hsl(h, 80, 78), opacity: .9 },
  ] : variant === 2 ? [
    { type: 'bands', colors: [hsl(h, 38, 46), hsl(h + 50, 32, 30), hsl(h + 100, 36, 16)] },
  ] : variant === 3 ? [
    down([{ at: 0, color: hsl(h, 22, 30) }, { at: 1, color: hsl(h, 20, 8) }]),
    { type: 'stripes', every: 48, width: 2, color: hsl(0, 0, 0), opacity: .2 },
    { type: 'linear', angle: 116, stops: [{ at: .36, color: hsl(h, 80, 80), opacity: 0 }, { at: .44, color: hsl(h, 80, 80), opacity: .25 }, { at: .56, color: hsl(h, 80, 80), opacity: 0 }] },
  ] : [
    { type: 'linear', angle: 170, stops: [{ at: 0, color: hsl(h, 42, 38) }, { at: 1, color: hsl(h + 25, 38, 13) }] },
    { type: 'ellipse', x: .85, y: .95, rx: .7, ry: .45, color: hsl(h + 40, 60, 18), opacity: .7, until: .7 },
    { type: 'ellipse', x: .3, y: .22, rx: .8, ry: .55, color: hsl(h, 70, 72), opacity: .45, until: .7 },
  ];
  return { hue: h, variant, layers };
}

export const minCoverScale = .6;
// Rough Geist advance widths in em, rounded up so a word does not come out wider than estimated.
const advance = (char: string) => /[MW]/.test(char) ? .98 : /[mw]/.test(char) ? .9 : /[Iijl.,:;'’!|]/.test(char) ? .34
  : /[frt1()-]/.test(char) ? .46 : char !== char.toLowerCase() || /\d/.test(char) ? .74 : .63;

/**
 * Fits cover lettering to the longest word, because Android otherwise splits it: shrink down to `minCoverScale`,
 * and a word still too wide there is cut short with an ellipsis.
 */
export function coverText(title: string, width: number, size: number, tracking: number, uppercase: boolean) {
  const measure = (word: string) => [...(uppercase ? word.toUpperCase() : word)].reduce((sum, char) => sum + advance(char) * size + Math.max(0, tracking), 0);
  const parts = title.split(/(\s+|(?<=-))/);
  const scale = Math.max(minCoverScale, Math.min(1, width / Math.max(1, ...parts.map(measure))));
  const clip = (word: string) => {
    if (measure(word) * scale <= width + .01) return word;
    const chars = [...word];
    while (chars.length > 1 && measure(chars.join('') + '…') * scale > width) chars.pop();
    return chars.join('') + '…';
  };
  return { scale, text: parts.map(clip).join('') };
}
