// Matro's tokens (packages/browser-ui/styles.css :root and [data-theme=light]). Monochrome warm, no accent.
// No raw hex in screens: use these. A new token goes into BOTH palettes below.
//
// `colors` and `themed()` follow the active scheme, so existing `colors.x` reads and style sheets keep working:
// build style sheets with `themed(() => StyleSheet.create({ ... }))` and read `colors.*` while rendering.
// A StyleSheet.create at module level (or colors read at module level) is frozen to one scheme.
import { useSyncExternalStore } from 'react';
import { Geist_400Regular } from '@expo-google-fonts/geist/400Regular';
import { Geist_500Medium } from '@expo-google-fonts/geist/500Medium';
import { Geist_600SemiBold } from '@expo-google-fonts/geist/600SemiBold';
import { Geist_700Bold } from '@expo-google-fonts/geist/700Bold';
import { GeistMono_400Regular } from '@expo-google-fonts/geist-mono/400Regular';
import { overArt as overArtColors, palettes, type Palette, type Scheme } from './palette';

export type { Palette, Scheme, ThemeChoice } from './palette';
/** Always-dark colours for text and shades drawn over artwork (it stays dark in both schemes). */
export const overArt = overArtColors;

let preferred: Scheme = 'dark', override: Scheme | null = null;
/** Scheme every `colors` / `themed` read follows right now. */
export const activeScheme = (): Scheme => override ?? preferred;
export const setPreferredScheme = (scheme: Scheme) => { preferred = scheme; };
/** The player draws over video and is dark in both schemes; set from the screen that renders it. */
export const setSceneOverride = (scheme: Scheme | null) => {
  const was = override !== null;
  override = scheme;
  if (was !== (scheme !== null)) queueMicrotask(() => sceneListeners.forEach(listener => listener())); // not during a render
};
const sceneListeners = new Set<() => void>();
/** True while the player is up, so the app can hold a re-theme until it closes. */
export const isSceneActive = () => override !== null;
export const useSceneActive = () => useSyncExternalStore(listener => { sceneListeners.add(listener); return () => { sceneListeners.delete(listener); }; }, isSceneActive);

export const colors: Palette = new Proxy(palettes.dark, { get: (_, key: string) => palettes[activeScheme()][key as keyof Palette] });

/** Style sheets per scheme, built on first use. `factory` runs with the scheme active, so it can read `colors`. */
export function themed<T extends object>(factory: () => T): T {
  const cache: Partial<Record<Scheme, T>> = {};
  return new Proxy({} as T, {
    get: (_, key) => ((cache[activeScheme()] ??= factory()) as Record<string | symbol, unknown>)[key],
  });
}

/** The artboards' 52 px dock items inside a 64 px pill, 20 px from the sides and at least 28 px off the bottom edge. */
export const dock = { height: 64, item: 52, side: 20 } as const;
export const dockBottom = (inset: number) => Math.max(28, inset + 12);

/** One heading scale: hero titles, page titles, sheet titles. */
export const type = {
  display: { fontSize: 34, lineHeight: 38, letterSpacing: -1.2 },
  page: { fontSize: 28, lineHeight: 32, letterSpacing: -1 },
  sheet: { fontSize: 22, lineHeight: 26, letterSpacing: -.7 },
} as const;

export const radius = { poster: 6, panel: 14, card: 22, sheet: 36, pill: 999 } as const;

export const fontAssets = { Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold, GeistMono_400Regular };
export const fonts = {
  regular: 'Geist_400Regular',
  medium: 'Geist_500Medium',
  semibold: 'Geist_600SemiBold',
  bold: 'Geist_700Bold', // only the plain cover title and the title page name
  mono: 'GeistMono_400Regular',
} as const;
