import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coverSeed } from '../../../../packages/core/client/cover-seed.js';
import { coverArt, coverTextScale } from './cover-art.ts';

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

test('cover lettering shrinks until the longest word fits and leaves short titles alone', () => {
  assert.equal(coverTextScale('Atlas', 100, 20, 0, false), 1);
  const scale = coverTextScale('The Alpine', 66, 22, .4, true);
  assert.ok(scale < 1);
  assert.equal(coverTextScale('Alpine', 66, 22, .4, true), scale);
  assert.ok(coverTextScale('Alpine', 66 * scale, 22, .4, true) < 1);
});
