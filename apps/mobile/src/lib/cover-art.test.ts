import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coverSeed } from '../../../../packages/core/client/cover-seed.js';
import { coverArt, coverText } from './cover-art.ts';

const css = readFileSync(join(import.meta.dirname, '../../../../packages/browser-ui/styles.css'), 'utf8');
const keys = ['Heat', 'Dune', 'Alien', 'show:Severance', '', 'Żółć', 'a', 'b', 'c', 'd'];

test('a key gets the same hue and variant as in the browser app', () => {
  for (const key of keys) {
    const { hue, variant } = coverArt(key);
    assert.deepEqual({ hue, variant }, coverSeed(key), key);
  }
});

test('every variant paints the saturation and lightness pairs of its .art rule', () => {
  const seen = new Set<number>();
  for (const key of keys) {
    const { variant, layers } = coverArt(key);
    seen.add(variant);
    const rule = css.match(new RegExp(`\\n\\.art${variant ? `\\.v${variant}` : ''}\\{([^\\n]*)\\}`))![1];
    const web = [...rule.matchAll(/hsl\([^%]*?(\d+)% (\d+)%/g)].map(m => `${m[1]}/${m[2]}`);
    const mine = [...JSON.stringify(layers).matchAll(/hsl\(\d+, (\d+)%, (\d+)%\)/g)].map(m => `${m[1]}/${m[2]}`).filter(pair => pair !== '0/0');
    assert.deepEqual([...new Set(mine)].sort(), [...new Set(web)].sort(), `v${variant}`);
  }
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3]);
});

test('cover lettering shrinks to fit the longest word, down to a floor, then cuts the word short', () => {
  assert.deepEqual(coverText('Atlas', 100, 20, 0, false), { scale: 1, text: 'Atlas' });
  assert.deepEqual(coverText('', 100, 20, 0, false), { scale: 1, text: '' });
  const fitted = coverText('The Alpine', 66, 22, .4, true);
  assert.ok(fitted.scale < 1 && fitted.scale > .6);
  assert.equal(fitted.text, 'The Alpine');
  const long = coverText('The Donaudampfschifffahrt', 66, 22, .4, true);
  assert.equal(long.scale, .6);
  assert.match(long.text, /^The Don[a-z]*…$/);
});
