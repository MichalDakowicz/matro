import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const code = ts.transpileModule(readFileSync(new URL('../player/PlayerSheets.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;
const ADDED = 'Added to Lantern · S1 E1. It will be on when you play it.';
type Element = { type: unknown; props: Record<string, any>; children: unknown[] };

/** One mounted PlayerSheets: `own` is the player's own notice, which nobody sees once it is gone; `kept` outlives it. */
function mount({ upload = async () => ({ subtitle: { id: 7 } }), reload = async () => {} }: { upload?: () => Promise<unknown>; reload?: () => Promise<void> } = {}) {
  const slots: any[] = [], cleanups: (() => void)[] = [], own: string[] = [], kept: string[] = [];
  let cursor = 0, first = true, pick = (_: unknown) => {};
  const react = {
    createElement: (type: unknown, props: object, ...children: unknown[]) => ({ type, props: props ?? {}, children }), Fragment: 'Fragment',
    useRef: (initial: unknown) => slots[cursor++] ??= { current: initial },
    useState: (initial: unknown) => { const slot = slots[cursor++] ??= { value: initial }; return [slot.value, (value: unknown) => { slot.value = value; }]; },
    useEffect: (effect: () => (() => void) | void) => { if (first) { const end = effect(); if (end) cleanups.push(end); } },
  };
  const modules: Record<string, object> = {
    react: { ...react, default: react },
    '../../../../packages/core/client/library': { addedPatch: () => ({}), episodeCode: () => 'S1 E1', nameFor: () => 'Lantern', subtitleTracks: () => [], trackKey: () => 'show' },
    '../../../../packages/core/client/subtitle-index.js': { uploadSubtitleIndex: (id: number) => id },
    '../components/TitleSheets': { SubtitleSheet: 'SubtitleSheet' }, './SubtitleSearch': { SubtitleSearch: 'SubtitleSearch' },
    '../lib/admin': { uploadSubtitle: upload }, '../lib/find-subtitles': { supportsFindSubtitles: () => true }, '../lib/subtitle-uploads': { keepOnPhone: async () => true },
    '../lib/network-errors': { failure: (_: unknown, text: string) => text },
    './PlaybackSheet': { settingsTitles: {} }, './trackList': { shownQuality: () => '' },
    './pickSubtitleFile': { pickSubtitleFile: async ({ onPicked }: { onPicked: (file: unknown) => void }) => { pick = onPicked; } },
  };
  const exports = {} as { PlayerSheets: (props: object) => Element };
  vm.runInNewContext(code, { React: react, exports, require: (name: string) => modules[name] ?? {} });
  const render = () => {
    cursor = 0;
    const tree = exports.PlayerSheets({
      panel: 'tracks/find', show() {}, close() {}, data: { user: { id: 1 }, preferences: {} }, item: { id: 'e1', kind: 'show' }, onRememberTracks() {},
      onNotice: (text: string) => kept.push(text),
      p: { online: true, info: {}, settings: {}, setPlaybackPlaying() {}, showNotice: (text: string) => own.push(text), reloadSubtitles: reload },
    });
    first = false;
    const found: Record<string, Record<string, any>> = {};
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      const { type, props, children } = node as Element;
      if (typeof type === 'string') found[type] = props;
      walk(children);
    };
    walk(tree);
    return found;
  };
  return { own, kept, render, pick: (file: object) => pick(file), autoplay: () => cleanups.forEach(end => end()) };
}

// Autoplay replaces the whole player, so a message shown on the old one is never seen.
test('a found subtitle that arrives after autoplay says so where the next episode still shows it', async () => {
  const sheets = mount(), { onAdded, toast } = sheets.render().SubtitleSearch;
  sheets.autoplay();
  await onAdded({ id: 7 }, false);
  assert.deepEqual([...sheets.kept], [ADDED]);
  toast('Couldn’t add the subtitles.');
  assert.deepEqual([...sheets.kept], [ADDED, 'Couldn’t add the subtitles.']);
  assert.deepEqual(sheets.own, []);
});

test('autoplay while the new subtitle list is still being read does not swallow the message', async () => {
  let read = () => {};
  const sheets = mount({ reload: () => new Promise(resolve => { read = resolve; }) }), adding = sheets.render().SubtitleSearch.onAdded({ id: 7 }, true);
  sheets.autoplay(); read();
  await adding;
  assert.deepEqual([...sheets.kept], [ADDED]);
});

test('an uploaded file reports success and failure after its player is gone', async () => {
  const send = async (upload: () => Promise<unknown>) => {
    const sheets = mount({ upload });
    sheets.render().SubtitleSearch.onAddFile();
    sheets.pick({ name: 'e1.srt' });
    const sheet = sheets.render().SubtitleSheet;
    sheets.autoplay();
    await sheet.send({ id: 'e1', kind: 'show' }, {}, {}).then(({ id }: { id: number }) => sheet.onDone('', id), () => {});
    return [...sheets.kept];
  };
  assert.deepEqual(await send(async () => ({ subtitle: { id: 7 } })), [ADDED]);
  assert.deepEqual(await send(async () => { throw new Error('gone'); }), ['Couldn’t upload the subtitles.']);
});
