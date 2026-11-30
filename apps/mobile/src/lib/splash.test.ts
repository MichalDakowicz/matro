import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { palettes } from '../palette.ts';

const app = createRequire(import.meta.url)('../../app.json');

test('splash follows the system theme on the palette grounds', () => {
  const [, splash] = app.expo.plugins.find((plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen');
  assert.equal(splash.backgroundColor, palettes.light.ground);
  assert.equal(splash.dark.backgroundColor, palettes.dark.ground);
  assert.equal(splash.dark.image, splash.image);
});

test('the window behind the app after the splash uses the same palette grounds, day and night', () => {
  const [, window] = app.expo.plugins.find((plugin: unknown) => Array.isArray(plugin) && plugin[0] === './plugins/with-window-background');
  assert.deepEqual(window, { light: palettes.light.ground, dark: palettes.dark.ground });
});
