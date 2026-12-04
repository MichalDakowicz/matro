import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import type { Item, Library } from '../../../../packages/core/client/server.ts';
import { pickSubtitleFile } from '../player/pickSubtitleFile.ts';
import type { useNextPreload } from '../player/useNextPreload.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const preloadCode = ts.transpileModule(readFileSync(new URL('../player/useNextPreload.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const flush = () => new Promise(resolve => setImmediate(resolve));

test('next preload waits for permission, survives a same-title library refresh and resets for a new successor', async () => {
  const refs: { current: unknown }[] = [], inspected: string[] = [], requested: string[] = [];
  let cursor = 0, lastDeps: unknown[] = [], cleanup: (() => void) | undefined;
  let finishInspect: (() => void) | undefined;
  const modules: Record<string, unknown> = {
    react: {
      useRef(initial: unknown) { const i = cursor++; return refs[i] ??= { current: initial }; },
      useEffect(effect: () => (() => void) | undefined, deps: unknown[]) {
        if (deps.length === lastDeps.length && deps.every((value, i) => Object.is(value, lastDeps[i]))) return;
        cleanup?.(); lastDeps = deps; cleanup = effect();
      },
    },
    'react-native': { Platform: { OS: 'android' } },
    'expo/fetch': { fetch: async (url: string) => { requested.push(url); return { ok: true }; } },
    '../../../../packages/core/client/watch-progress.js': { reachedOutro: () => false },
    '../lib/server': {
      legacyServer: () => false, mediaHeaders: async () => ({}),
      inspect: async (_: string, id: string) => {
        inspected.push(id);
        await new Promise<void>(resolve => { finishInspect = resolve; });
        return {};
      },
    },
    '../lib/offline': { savedTitle: async () => undefined },
    '../lib/stream-settings': { loadStreamSettings: async () => ({}) },
    './streamSource': { nextStreamPath: (_: string, item: Item, _info: unknown, data: Library) => `/${item.id}/${data.preferences.volume}` },
  };
  const exports = {} as { useNextPreload: typeof useNextPreload };
  vm.runInNewContext(preloadCode, { exports, require: (name: string) => modules[name], AbortController, setTimeout, clearTimeout });
  const render = (enabled: boolean, id: string, volume: number) => {
    cursor = 0;
    return exports.useNextPreload({
      enabled, base: 'http://server', next: { id } as Item, data: { user: { id: 1 }, preferences: { volume, tracks: {}, trackDefaults: {} } } as Library,
      online: true, position: 180, duration: 200, markers: [], session: 'session',
    });
  };
  try {
    assert.equal(render(false, 'next', .5)('next'), false);
    await flush();
    assert.deepEqual(inspected, []);

    render(true, 'next', .5);
    await flush();
    const refreshed = render(true, 'next', .8);
    await flush();
    assert.deepEqual(inspected, ['next']);
    finishInspect?.();
    await flush();
    assert.deepEqual(requested, ['http://server/next/0.8']);
    assert.equal(refreshed('next'), true);
    assert.equal(render(true, 'next', .9)('next'), true);
    assert.deepEqual(inspected, ['next']);

    assert.equal(render(false, 'next', .9)('next'), false);
    assert.equal(render(true, 'another', .9)('next'), false);
    await flush();
    assert.deepEqual(inspected, ['next', 'another']);
    finishInspect?.();
    await flush();
  } finally { cleanup?.(); }
});

test('the subtitle picker resumes only after cancel or failure during active playback', async () => {
  for (const [result, wasPlaying, active, expected] of [
    ['cancel', true, true, ['resume']],
    ['empty', true, true, ['resume']],
    ['error', true, true, ['error', 'resume']],
    ['cancel', false, true, []],
    ['error', true, false, []],
    ['file', true, true, ['picked']],
  ] as const) {
    const events: string[] = [];
    await pickSubtitleFile({
      pick: async () => {
        if (result === 'error') throw new Error('Failed to launch');
        if (result === 'cancel') return { canceled: true };
        return { canceled: false, result: result === 'file' ? 'sub.srt' : null };
      },
      wasPlaying, active: () => active, onPicked: file => { assert.equal(file, 'sub.srt'); events.push('picked'); },
      resume: () => events.push('resume'), onError: () => events.push('error'),
    });
    assert.deepEqual(events, expected);
  }
});
