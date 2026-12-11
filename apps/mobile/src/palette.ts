// Matro palettes (packages/browser-ui/styles.css :root and [data-theme=light]). Kept free of font/asset imports so node tests can read it.
export type Scheme = 'dark' | 'light';
export type ThemeChoice = 'system' | Scheme;

// `ink` washes: white at low alpha on dark, warm black on light (the web's --ink / --line).
const dark = {
  hairlineStrong: '#ffffff24',
  chipSelected: '#f3f1ec',
  onChipSelected: '#0a0a0b',
  fill: '#ffffff0a',
  glassStrong: '#1a1a1cd9',
  // Dock: solid without blur, `dockFill` over a 20 dp blur; the light dock is glass with an ink hairline.
  dockSolid: '#1c1c1feb',
  dockFill: '#1c1c1feb',
  dockLine: '#00000000',
  dockShadow: '0 16px 40px #00000080',
  // Bottom sheet without blur, and the scrim behind it.
  sheet: '#18181b',
  sheetScrim: '#0000008c',
  onPrimaryWash: '#0a0a0b1a',
  toastShadow: '0 12px 40px #0009',
  // The browser app's .cover shadow and hover shadow; light mode keeps only the ring.
  posterShadow: '0 14px 30px #0007, 0 0 0 1px #ffffff0d',
  liftShadow: '0 30px 50px #0009',
  sheen: '#ffffff1c',
  sheenClear: '#ffffff00',
  veil: '#0a0a0b99',
  // Title page hero, where the title starts: a dark veil, or the page ground in light so dark text stays readable.
  heroFade: '#0a0a0b99',
  shade: '#000000e8',
  fade: '#0a0a0bf2',
  clear: '#0a0a0b00',
  ground: '#0a0a0b',
  panel: '#161618',
  text: '#ece9e4',
  soft: '#bebab3',
  muted: '#a9a59d',
  dim: '#8f8c87',
  hairline: '#ffffff14',
  fieldBorder: '#ece9e438',
  inputFill: '#1a1a1cb3',
  placeholder: '#6f6c68',
  primary: '#f3f1ec',
  onPrimary: '#0a0a0b',
  warn: '#e3a58b',
  good: '#9fd6b0',
  wash: '#ffffff05',
  tint: '#ffffff0d',
  chip: '#ffffff14',
  segmentTrack: '#ffffff0f',
  active: '#ffffff1f',
  outline: '#ffffff24',
  outlineStrong: '#ffffff33',
  glass: '#1a1a1c99',
  // The design's glass (#1a1a1c8c / --glass at .55), only over a real backdrop blur; `glass` is the fill without one.
  glassBlur: '#1a1a1c8c',
  scrim: '#0009',
  shadow: '#0006',
  track: '#ffffff38',
};
export type Palette = { [K in keyof typeof dark]: string };
const light: Palette = {
  hairlineStrong: '#00000026',
  chipSelected: '#17171a',
  onChipSelected: '#f6f4ef',
  fill: '#00000008',
  glassStrong: '#fffffff5',
  dockSolid: '#faf9f6eb',
  dockFill: '#ffffff8c',
  dockLine: '#14120e14',
  dockShadow: '0 10px 30px #0002',
  sheet: '#ffffff',
  sheetScrim: '#0006',
  onPrimaryWash: '#f6f4ef29',
  toastShadow: '0 12px 40px #0009',
  posterShadow: '0 0 0 1px #0000000d',
  liftShadow: '0 0 0 1px #0000004d',
  sheen: '#ffffff1c',
  sheenClear: '#ffffff00',
  veil: '#00000055',
  heroFade: '#f4f2ee',
  shade: '#000000e8',
  fade: '#f4f2eef2',
  clear: '#f4f2ee00',
  ground: '#f4f2ee',
  panel: '#ffffff',
  text: '#1b1a18',
  soft: '#4a4741',
  muted: '#5e5a53',
  dim: '#6b675f',
  hairline: '#0000001a',
  fieldBorder: '#1b1a1840',
  inputFill: '#ffffffd9',
  placeholder: '#9a958c',
  primary: '#17171a',
  onPrimary: '#f6f4ef',
  warn: '#b4572f',
  good: '#2f7a4a',
  wash: '#00000008',
  tint: '#0000000d',
  chip: '#00000014',
  segmentTrack: '#14120e0f',
  active: '#0000001a',
  outline: '#00000026',
  outlineStrong: '#00000033',
  glass: '#ffffffb3',
  glassBlur: '#ffffff8c',
  scrim: '#0006',
  shadow: '#0002',
  track: '#14120e38',
};
export const palettes: Record<Scheme, Palette> = { dark, light };

export const overArt = { black: '#000000', white: '#ffffff', titleShadow: '#0005', captionShadow: '#000c', text: '#f3f1ec', dim: '#d6d2ca', shade: '#000a', shadeDeep: '#000000e8', card: '#15151999', cardDeep: '#0a0a0bf5', chrome: '#171719aa', chip: '#0a0a0b99', badge: '#0a0a0ba0', still: '#ffffff59', rule: '#ffffff38', warn: '#e3a58b', sheen: ['#0a0a0b4d', '#0a0a0b8c'] as const, cover: ['#252328', '#15151b', '#29252a'] as const } as const;

/** "System" follows the phone; an unknown system scheme falls back to dark, the app's original look. */
export const resolveScheme = (choice: ThemeChoice, system: string | null | undefined): Scheme =>
  choice === 'system' ? (system === 'light' ? 'light' : 'dark') : choice;

/** The tree remounts to re-theme, but never while the player is up: a System flip (scheduled dark mode) waits until it closes. */
export const needsRemount = (shown: Scheme, wanted: Scheme, playerUp: boolean) => shown !== wanted && !playerUp;

export const playerChrome = {
  video: overArt.black,
  scrim: '#0005',
  fadeStart: '#000c',
  fadeEnd: '#000e',
  // Translucent glass: Matro's #1a1a1c at about 80 %. No backdrop blur here: expo-video draws into a SurfaceView, which a blur cannot sample.
  glass: '#1a1a1ccc',
  glassLine: dark.hairline,
  // Player panels: the web's denser glass, readable over a bright frame.
  panel: '#141416eb',
  line: '#ffffff24',
  fill: '#ffffff0e',
  fillOn: '#ffffff1f',
  track: '#ffffff24',
  buffer: '#ffffff40',
  tick: '#ffffffb0',
  dimTime: '#ffffff4d',
} as const;
