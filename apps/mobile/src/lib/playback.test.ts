import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { legacyServer, playbackPath } from '../../../../packages/core/client/server.ts';
import { parseVtt } from '../../../../packages/core/client/subtitles.ts';
import * as subtitleIndex from '../../../../packages/core/client/subtitle-index.js';
import { createAutoSkip } from '../../../../packages/core/client/auto-skip.js';
import * as watchProgress from '../../../../packages/core/client/watch-progress.js';
import * as trackPreferences from '../../../../packages/core/client/track-preferences.js';
import { subtitleTracks } from '../../../../packages/core/client/library.ts';
import { createPictureInPictureLifecycle } from '../player/pictureInPicture.ts';
import * as progressCadence from '../player/progressCadence.ts';
import * as streamSource from '../player/streamSource.ts';
import * as volume from '../player/volume.ts';
import * as playerTools from '../player/playerTools.ts';
import * as networkErrors from './network-errors.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const transpile = (name: string) => ts.transpileModule(readFileSync(new URL(`../player/${name}.ts`, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const code = transpile('usePlayback'), progressHook = transpile('usePlaybackProgress'), scanHook = transpile('useSeasonScan');
const preferenceHook = transpile('usePlaybackPreferenceWrites');
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };

// Exercise the real hook with asynchronous native replacements and events. The
// platform boundary is fake; playback URLs, subtitles and hook logic are real.
function harness(t: any, directPlay = false, savedAtOpen = false, markers: { type: string; start: number; end: number; source?: string }[] = [], preferences: Record<string, unknown> = {}, api: number | null = 2, bitrate?: number, stream: { metered?: boolean; quality?: string; mkv?: boolean } = {}, extra: Record<string, unknown> = {}, initialPosition?: number, source: Record<string, unknown> = {}, savedRevision?: string) {
  const effects: (() => (() => void) | void)[] = [], states: any[] = [], listeners = new Map<string, Function>();
  const pending: { source: any; resolve: () => void; reject: (error: Error) => void }[] = [], downloads: { ready: (uri: string) => void; cancelled: boolean }[] = [];
  const preferencesSent: unknown[] = [];
  const saved: any[] = [], activity: { session: string; playing: boolean }[] = [], boosts: number[] = [], qualitySaves: string[] = [];
  const app = { currentState: 'active', addEventListener: (_: string, callback: Function) => { listeners.set('appState', callback); return { remove() {} }; } };
  const player = {
    currentTime: 0, playbackRate: 1, playing: false, status: 'readyToPlay', bufferedPosition: 20,
    pause() { this.playing = false; }, play() { this.playing = true; },
    replaceAsync(source: any) { return new Promise<void>((resolve, reject) => pending.push({ source, resolve, reject })); },
    addListener(name: string, callback: Function) { listeners.set(name, callback); return { remove() {} }; },
  };
  const info = { duration: 200, bitrate, directPlay, video: { codec: 'h264', height: 1080, width: 1920 }, audio: [{ index: 1 }], embedded: [], uploaded: [{ id: 1, name: 'English', language: 'en' }, { id: 10_042, name: 'Polish upload', language: 'pl' }], files: [{ id: 42, title: 'Sidecar', language: 'en', codec: 'srt', forced: false, sdh: false }], ...extra };
  const data = { api, user: {}, preferences: { tracks: {}, ...preferences }, progress: {}, markers: { movie: markers } };
  const localCopy = { uri: 'file:///saved.mp4', info, sourceRevision: savedRevision, text: {} };
  let available = savedAtOpen, inspections = 0, serves = true, metered = !!stream.metered;
  const fetched: string[] = [];
  let now = Date.now(), saveGate: Promise<void> | null = null;
  const modules: Record<string, any> = {
    react: { useCallback: (fn: Function) => fn, useEffect: (fn: any) => effects.push(fn), useMemo: (fn: Function) => fn(), useRef: (current: any) => ({ current }), useState: (initial: any) => { const value = typeof initial === 'function' ? initial() : initial; const i = states.push(value) - 1; return [value, (next: any) => { states[i] = next; }]; } },
    'react-native': { AppState: app, Platform: { OS: 'android' } },
    'expo-video': { useVideoPlayer: (_: unknown, setup: (target: unknown) => void) => { setup(player); return player; } },
    '../lib/server': { inspect: async () => { inspections++; return info; }, mediaHeaders: async () => ({}), legacyServer, playbackPath, request: async () => ({ markers: data.markers }), saveProgress: async (_: any, id: string, entry: any) => {
        saved.push(entry);
        await saveGate;
        return { [id]: entry };
      },
      playbackState: async (_: string, session: string, playing: boolean) => activity.push({ session, playing }), stopPlayback: async () => {}, updateWatchOptions: async (_: string, __: unknown, patch: unknown) => { preferencesSent.push(patch); } },
    '../../../../packages/core/client/track-preferences.js': trackPreferences,
    '../../../../packages/core/client/library': { ...trackPreferences, trackKey: () => 'movie', subtitleTracks, savedServes: () => serves, initialTracks: (details: any) => ({ audio: details.audio[0]?.index ?? null, subtitle: null }) },
    '../../../../packages/core/client/subtitle-index.js': subtitleIndex,
    '../../../../packages/core/client/watch-progress.js': watchProgress,
    '../../../../packages/core/client/quality.js': require('../../../../packages/core/client/quality.js'),
    '../../../../packages/core/client/playback-info.js': require('../../../../packages/core/client/playback-info.js'),
    '../../../../packages/core/client/subtitles': { parseVtt },
    '../../../../packages/core/client/auto-skip.js': { createAutoSkip },
    './diskBuffer': { downloadPlayback: (_: any, __: any, ready: any) => { const job = { ready, cancelled: false }; downloads.push(job); return () => { job.cancelled = true; }; } },
    './pictureInPicture': { createPictureInPictureLifecycle },
    './volume': volume,
    './progressCadence': progressCadence,
    './streamSource': streamSource,
    './playerTools': playerTools,
    '../lib/network-errors': networkErrors,
    './volumeBoost': { maxVolume: 1.5, setBoost: (_: any, percent: number) => boosts.push(percent), releaseBoost: () => boosts.push(0) },
    '../lib/storage': { rememberPreferences: async () => {}, recoveryScope: () => 'test', progressRecovery: { write: async () => {} }, saveQuality: async (quality: string) => { qualitySaves.push(quality); } },
    '../lib/stream-settings': { loadStreamSettings: async () => ({ metered, quality: stream.quality ?? 'auto', mkv: stream.mkv ?? true }), onMeteredNetwork: async () => metered },
    '../lib/offline': { savedTitle: async () => available ? localCopy : undefined },
  };
  const context = { exports: {} as any, require: (name: string) => { assert.ok(modules[name], name); return modules[name]; },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, AbortController, Date: { now: () => now }, URL,
    fetch: async (url: string) => { fetched.push(url); return { ok: true, text: async () => 'WEBVTT\n\n00:00:05.000 --> 00:00:10.000\nCaption' }; },
  };
  for (const [name, compiled] of [['./usePlaybackProgress', progressHook], ['./useSeasonScan', scanHook], ['./usePlaybackPreferenceWrites', preferenceHook]]) {
    const exports = {};
    vm.runInNewContext(compiled, { ...context, exports });
    modules[name] = exports;
  }
  vm.runInNewContext(code, context);
  let ended = 0;
  const hook = context.exports.usePlayback({ base: 'http://server', data, item: { id: 'movie', kind: 'movie', format: 'MKV', ...source }, initialPosition, saved: savedAtOpen ? localCopy : undefined, onEnd: () => { ended++; } });
  const cleanups = effects.map(fn => fn());
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.(); });
  return { hook, player, pending, downloads, saved, preferencesSent, activity, boosts, app, states, localCopy, data, fetched, qualitySaves, inspections: () => inspections,
    finishOfflineSave: (servesChoice = true) => { available = true; serves = servesChoice; },
    advanceClock: (ms: number) => { now += ms; },
    holdSave: () => { let release = () => {}; saveGate = new Promise<void>(resolve => { release = resolve; }); return () => { saveGate = null; release(); }; },
    setMetered: (value: boolean) => { metered = value; },
    emit: (name: string, event: any = {}) => listeners.get(name)?.(event), ended: () => ended };
}

// Every source has the same size, including a replacement that would match the saved bitrate.
for (const [name, revision, expected] of [['the probed length of the file it was saved from', 'original', 150], ['its own measured length once the file was replaced', 'replacement', 180], ['its own measured length when the source is unknown', undefined, 180]] as const) {
  test(`a saved copy runs to ${name}, for seeking and completion`, async t => {
    const h = harness(t, true, true, [], {}, 2, 800, {}, {}, undefined, { duration: 150, size: 20_000, sourceRevision: revision }, 'original'); await flush();
    h.pending[0].resolve(); await flush();
    h.emit('sourceLoad', { duration: 180 });
    h.hook.seek(400); await flush();
    const entry = h.saved.at(-1);
    assert.deepEqual([entry.duration, entry.position, entry.completed], [expected, expected - .1, true]);
  });
}

test('a completed download leaves the decoder running and is used on the next seek', async t => {
  const h = harness(t); await flush();
  h.pending[0].resolve(); await flush();
  h.player.currentTime = 6; h.emit('timeUpdate', { currentTime: 6 });
  h.downloads[0].ready('file:///complete.mp4'); await flush();
  assert.equal(h.pending.length, 1);
  assert.equal(h.player.playing, true);
  h.hook.seek(30); await flush();
  assert.equal(h.pending[1].source.uri, 'file:///complete.mp4');
  assert.equal(h.downloads[0].cancelled, false, 'the cached file stays alive while in use');
  h.pending[1].resolve(); await flush();
  assert.equal(h.player.currentTime, 30);
});

test('changing quality replaces the source at the current position while paused', async t => {
  const h = harness(t, true); await flush();
  h.pending[0].resolve(); await flush();
  h.hook.seek(40); h.emit('timeUpdate');
  h.hook.toggle();
  h.hook.chooseQuality('480p'); await flush();
  assert.match(h.pending[1].source.uri, /\/transcode\?.*t=40.*quality=480p/);
  h.pending[1].resolve(); await flush();
  assert.equal(h.player.playing, false);
});

test('Auto caps a high-bitrate server stream and Original can still direct play it', async t => {
  const h = harness(t, true, false, [], {}, 2, 40_000_000); await flush();
  const start = new URL(h.pending[0].source.uri);
  assert.match(start.pathname, /\/transcode$/);
  assert.equal(start.searchParams.get('quality'), '1080p');
  h.pending[0].resolve(); await flush();
  h.hook.seek(40); await flush();
  assert.match(h.pending[1].source.uri, /\/transcode\?.*t=40.*quality=1080p/);
  h.pending[1].resolve(); await flush();
  h.hook.chooseQuality('original'); await flush();
  assert.match(h.pending[2].source.uri, /\/direct\?/);
  h.pending[2].resolve(); await flush();
  assert.equal(h.player.currentTime, 40);
});

test('a 0.7.12 server gets no audio delay, so a saved delay does not force a transcode it would ignore', async t => {
  const tracks = { movie: { audioDelay: 0.5 } };
  const current = harness(t, true, false, [], { tracks }); await flush();
  assert.match(current.pending[0].source.uri, /\/transcode\?.*adelay=0.5/);
  const legacy = harness(t, true, false, [], { tracks }, null); await flush();
  assert.match(legacy.pending[0].source.uri, /\/direct/);
  assert.equal(typeof current.hook.setAudioDelay, 'function');
  assert.equal(legacy.hook.setAudioDelay, undefined);
});

test('outro completion does not make a truncated stream eligible for autoplay', async t => {
  const h = harness(t, true, false, [{ type: 'outro', start: 60, end: 70 }, { type: 'outro', start: 160, end: 200 }]);
  await flush(); h.pending[0].resolve(); await flush();
  h.player.currentTime = 0; h.emit('timeUpdate'); h.player.currentTime = 70; h.emit('timeUpdate', { currentTime: 70 }); await h.hook.persist();
  assert.equal(h.saved.at(-1).completed, false);
  h.player.currentTime = 160; h.emit('timeUpdate', { currentTime: 160 }); await h.hook.persist();
  assert.equal(h.saved.at(-1).completed, true);
  h.emit('playToEnd'); await flush();
  assert.equal(h.pending.length, 2);
  assert.equal(h.ended(), 0);
});

test('auto-skip jumps past an intro only when it is enabled and playback is running', async t => {
  const intro = [{ type: 'intro', start: 5, end: 15, source: 'manual' }];
  for (const autoSkip of [true, false]) {
    const h = harness(t, true, false, intro, { autoSkip }); await flush(); h.pending[0].resolve(); await flush();
    h.player.currentTime = 0; h.emit('timeUpdate'); h.player.currentTime = 6; h.emit('timeUpdate', { currentTime: 6 }); await flush();
    assert.equal(h.player.currentTime, autoSkip ? 15 : 6, `autoSkip ${autoSkip}`);
    h.player.currentTime = 16; h.emit('timeUpdate', { currentTime: 16 }); assert.equal(h.player.currentTime, 16, 'outside the range nothing is skipped');
  }
  const paused = harness(t, true, false, intro, { autoSkip: true }); await flush(); paused.pending[0].resolve(); await flush();
  paused.player.currentTime = 0; paused.emit('timeUpdate'); paused.player.playing = false; paused.player.currentTime = 6; paused.emit('timeUpdate', { currentTime: 6 });
  assert.equal(paused.player.currentTime, 6, 'a paused player is left alone');
});

test('seeking into a marker suppresses auto-skip and a used marker stays skipped after rewinding', async t => {
  const intro = [{ type: 'intro', start: 5, end: 15, source: 'manual' }];
  const h = harness(t, true, false, intro, { autoSkip: true }); await flush(); h.pending[0].resolve(); await flush();
  h.emit('timeUpdate');
  h.hook.seek(6); h.emit('timeUpdate');
  assert.equal(h.player.currentTime, 6);
  h.player.currentTime = 12; h.emit('timeUpdate');
  assert.equal(h.player.currentTime, 12);
  h.hook.seek(3); h.emit('timeUpdate');
  h.player.currentTime = 6; h.emit('timeUpdate');
  assert.equal(h.player.currentTime, 15);
  h.hook.seek(3); h.emit('timeUpdate');
  h.player.currentTime = 6; h.emit('timeUpdate');
  assert.equal(h.player.currentTime, 6);
});

test('rapid seeks serialize native loads and skip superseded requests', async t => {
  const h = harness(t); await flush();
  h.hook.seek(30); h.hook.seek(60); await flush();
  assert.equal(h.pending.length, 1, 'the initial native load must finish first');
  h.pending[0].resolve(); await flush();
  assert.equal(h.pending.length, 2);
  assert.match(h.pending[1].source.uri, /t=60&audio=1/);
  h.pending[1].resolve(); await flush();
  h.player.currentTime = .25; h.emit('timeUpdate', { currentTime: 190 });
  await h.hook.persist();
  assert.equal(h.saved.at(-1).position, 60.25);
  assert.equal(h.downloads.length, 1, 'stale loads must not start downloads');
});

test('backward seeks ignore the old clock and old event payloads, and clear subtitles immediately', async t => {
  const h = harness(t, true); await flush(); h.pending[0].resolve(); await flush();
  assert.equal(h.downloads.length, 0, 'direct play needs no temporary disk copy');
  h.hook.chooseSubtitle(subtitleIndex.uploadSubtitleIndex(1)); await flush();
  assert.equal(h.fetched.at(-1), 'http://server/api/items/movie/subtitles/u1');
  h.player.currentTime = 0; h.emit('timeUpdate');
  h.player.currentTime = 6; h.emit('timeUpdate');
  assert.equal(h.states[6], 'Caption');
  h.hook.seek(2);
  assert.equal(h.states[6], '');
  h.player.currentTime = 80; h.emit('timeUpdate', { currentTime: 80 });
  h.emit('playToEnd'); await flush();
  assert.equal(h.pending.length, 1, 'an old end event cannot restart a pending seek');
  await h.hook.persist(); assert.equal(h.saved.at(-1).position, 2);
  h.player.currentTime = 2; h.emit('timeUpdate', { currentTime: 80 });
  await h.hook.persist(); assert.equal(h.saved.at(-1).position, 2);
  assert.equal(h.ended(), 0);
});

test('online playback selects saved media before inspection', async t => {
  const h = harness(t, false, true); await flush();
  assert.equal(h.pending[0].source.uri, h.localCopy.uri);
  assert.equal(h.inspections(), 0);
  h.pending[0].resolve(); await flush();
  assert.equal(h.downloads.length, 0);
});

test('a stream failure selects a saved copy that became available during playback', async t => {
  const h = harness(t, true); await flush(); h.pending[0].resolve(); await flush();
  h.finishOfflineSave();
  h.player.status = 'error';
  h.emit('statusChange', { status: 'error' }); await flush();
  assert.ok(h.states.includes(h.localCopy));
  assert.equal(h.pending.length, 1, 'recovery does not restart the stream');
});

test('recovery streams again when a new saved copy lacks the chosen tracks, and plays it with a notice once loading fails', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t, true); await flush(); h.pending[0].resolve(); await flush();
  h.finishOfflineSave(false);
  h.player.status = 'error';
  h.emit('statusChange', { status: 'error' }); await flush();
  assert.ok(!h.states.includes(h.localCopy));
  assert.equal(h.pending.length, 2, 'recovery restarts the stream');
  h.pending[1].reject(new Error('Server unreachable')); await flush();
  assert.ok(h.states.includes(h.localCopy));
  assert.ok(h.states.some(value => typeof value === 'string' && /saved copy is playing/.test(value)));
});

test('pausing during a replacement and backgrounding never resume playback on completion', async t => {
  const h = harness(t); await flush();
  h.hook.toggle(); h.pending[0].resolve(); await flush();
  assert.equal(h.player.playing, false);
  h.hook.toggle(); assert.equal(h.player.playing, true);
  h.emit('playingChange', { isPlaying: true });
  const session = new URL(h.pending[0].source.uri).searchParams.get('session');
  assert.ok(session);
  assert.deepEqual(h.activity.at(-1), { session, playing: true });
  h.hook.seek(30); await flush();
  h.app.currentState = 'background'; h.emit('appState', 'background');
  assert.deepEqual(h.activity.at(-1), { session, playing: false });
  h.pending[1].resolve(); await flush();
  assert.equal(h.player.playing, false);
  h.app.currentState = 'active'; h.emit('appState', 'active');
  h.hook.toggle(); assert.equal(h.player.playing, true, 'one tap resumes after returning from the background');
});

test('a failed native replacement does not block a later seek', async t => {
  const h = harness(t); await flush();
  h.pending[0].reject(Error('decoder failed')); await flush();
  h.hook.seek(30); await flush();
  assert.equal(h.pending.length, 2);
  h.pending[1].resolve(); await flush();
  assert.equal(h.player.playing, true);
});

test('a floating player keeps recording progress after a background source change', async t => {
  const h = harness(t); await flush();
  h.pending[0].resolve(); await flush();
  h.hook.pictureInPicture.started();
  h.app.currentState = 'background'; h.emit('appState', 'background');
  assert.equal(h.player.playing, true);
  h.hook.seek(30); await flush();
  h.pending[1].resolve(); await flush();
  assert.equal(h.player.playing, true);
  h.player.currentTime = .5; h.emit('timeUpdate');
  h.hook.pictureInPicture.stopped(); await flush();
  assert.equal(h.saved.at(-1).position, 30.5);
});

test('a saved volume above 100% plays at full player volume with the rest as boost', t => {
  const { hook, player, boosts } = harness(t, false, false, [], { volume: 1.3 });
  assert.equal((player as any).volume, 1);
  assert.equal(hook.volume, 1.3);
  assert.deepEqual(boosts, [130]);
  assert.equal(hook.setVolume(2), 1.5);
  assert.equal((player as any).volume, 1);
  assert.equal(hook.setVolume(.4), .4);
  assert.equal((player as any).volume, .4);
});

test('mobile data starts at its own quality and Wi-Fi keeps the everyday one', async t => {
  const mobile = harness(t, true, false, [], {}, 2, undefined, { metered: true, quality: '720p' }); await flush();
  assert.match(mobile.pending[0].source.uri, /\/transcode\?.*quality=720p/);
  const wifi = harness(t, true, false, [], {}, 2, undefined, { metered: false, quality: 'original' }); await flush();
  assert.match(wifi.pending[0].source.uri, /\/direct\?/);
});

test('a quality picked in the player on mobile data is not saved as the Wi-Fi quality', async t => {
  const mobile = harness(t, true, false, [], {}, 2, undefined, { metered: true, quality: '720p' }); await flush();
  mobile.pending[0].resolve(); await flush();
  mobile.hook.chooseQuality('480p'); await flush();
  assert.match(mobile.pending[1].source.uri, /quality=480p/);
  assert.deepEqual(mobile.qualitySaves, []);
  const wifi = harness(t, true, false, [], {}, 2, undefined, { metered: false, quality: 'original' }); await flush();
  wifi.pending[0].resolve(); await flush();
  wifi.hook.chooseQuality('1080p'); await flush();
  assert.deepEqual(wifi.qualitySaves, ['1080p']);
});

test('a quality picked after switching from Wi-Fi to mobile data mid-playback is not saved as the Wi-Fi quality', async t => {
  const h = harness(t, true, false, [], {}, 2, undefined, { metered: false, quality: 'original' }); await flush();
  h.pending[0].resolve(); await flush();
  h.setMetered(true);
  h.hook.chooseQuality('480p'); await flush();
  assert.match(h.pending[1].source.uri, /quality=480p/);
  assert.deepEqual(h.qualitySaves, []);
});

test('choosing a high-id uploaded subtitle routes to u<id> and remembers the upload instead of a sidecar', async t => {
  const h = harness(t, true); await flush(); h.pending[0].resolve(); await flush();
  h.hook.chooseSubtitle(subtitleIndex.uploadSubtitleIndex(10_042)); await flush();
  assert.equal(h.fetched.at(-1), 'http://server/api/items/movie/subtitles/u10042');
  assert.deepEqual({ ...(h.data.preferences.tracks as any).movie.subtitle }, { title: 'Polish upload', language: 'pl', codec: 'vtt' });

  h.hook.chooseSubtitle(subtitleIndex.sidecarSubtitleIndex(42)); await flush();
  assert.equal(h.fetched.at(-1), 'http://server/api/items/movie/subtitles/f42');
  assert.deepEqual({ ...(h.data.preferences.tracks as any).movie.subtitle }, { title: 'Sidecar', language: 'en', codec: 'srt' });
});

// An MKV the server marks direct-playable for Android: directPlay stays false (browsers), mkvDirect is true.
const mkvFile = { mkvDirect: true };
const playbackInfo = (h: { states: any[] }) => h.states.find(value => value && typeof value === 'object' && 'mode' in value);
const mode = (h: { states: any[] }) => playbackInfo(h)?.mode, reason = (h: { states: any[] }) => playbackInfo(h)?.reason;
const mkvHarness = (t: any, stream: { metered?: boolean; quality?: string; mkv?: boolean } = {}, bitrate?: number, extra: Record<string, unknown> = {}, initialPosition?: number) => harness(t, false, false, [], {}, 2, bitrate, stream, { ...mkvFile, ...extra }, initialPosition);

test('an MKV the server marks direct-playable plays as stored on Android, and is labelled Direct play', async t => {
  const h = mkvHarness(t); await flush();
  assert.match(h.pending[0].source.uri, /\/direct\?/);
  h.pending[0].resolve(); await flush();
  assert.equal(mode(h), 'Direct play');
  assert.equal((h.player as any).subtitleTrack, null, 'the app draws the subtitles, not ExoPlayer');
});

test('with Play MKV directly off the MKV goes through the transcode, and so does a server that does not offer it', async t => {
  const off = mkvHarness(t, { mkv: false }); await flush();
  assert.match(off.pending[0].source.uri, /\/transcode\?/);
  const old = harness(t, false, false, [], {}, 2, undefined, {}); await flush();
  assert.match(old.pending[0].source.uri, /\/transcode\?/);
});

test('mobile data keeps its quality: a capped quality transcodes the MKV, Original and an Auto that fits play it directly', async t => {
  const capped = mkvHarness(t, { metered: true, quality: '720p' }); await flush();
  assert.match(capped.pending[0].source.uri, /\/transcode\?.*quality=720p/);
  const original = mkvHarness(t, { metered: true, quality: 'original' }); await flush();
  assert.match(original.pending[0].source.uri, /\/direct\?/);
  const auto = mkvHarness(t, { metered: true, quality: 'auto' }, 4_000_000); await flush();
  assert.match(auto.pending[0].source.uri, /\/direct\?/);
  const heavy = mkvHarness(t, { metered: true, quality: 'auto' }, 40_000_000); await flush();
  assert.match(heavy.pending[0].source.uri, /\/transcode\?.*quality=1080p/);
});

test('an MKV decoder failure falls back to the transcode at the same position, once', async t => {
  const h = mkvHarness(t); await flush();
  h.pending[0].resolve(); await flush();
  h.hook.seek(75); await flush();
  h.player.currentTime = 75; h.emit('timeUpdate', { currentTime: 75 });
  h.player.status = 'error';
  h.emit('statusChange', { status: 'error' }); await flush();
  assert.match(h.pending[1].source.uri, /\/transcode\?.*t=75/);
  h.pending[1].resolve(); await flush();
  assert.notEqual(mode(h), 'Direct play');
  assert.match(reason(h), /compatibility/);
  h.hook.seek(120); await flush();
  assert.match(h.pending[2].source.uri, /\/transcode\?.*t=120/, 'later seeks stay on the transcode for this playback');
});

test('an MKV the player cannot open at all also falls back to the transcode', async t => {
  const h = mkvHarness(t, {}, undefined, { }); await flush();
  h.pending[0].reject(new Error('Decoder init failed')); await flush();
  assert.equal(h.pending.length, 2);
  assert.match(h.pending[1].source.uri, /\/transcode\?/);
  h.pending[1].reject(new Error('Server unreachable')); await flush();
  assert.equal(h.pending.length, 2, 'the transcode failing is reported, not retried forever');
  assert.ok(h.states.includes('Could not play this file.'));
});

test('audio delay, a bitmap subtitle or another audio track switch an MKV direct play to the transcode', async t => {
  const delayed = mkvHarness(t); await flush();
  delayed.pending[0].resolve(); await flush();
  delayed.hook.setAudioDelay?.(0.5);
  await new Promise(resolve => setTimeout(resolve, 450)); await flush();
  assert.match(delayed.pending[1].source.uri, /\/transcode\?.*adelay=0.5/);
  const bitmap = mkvHarness(t, {}, undefined, { embedded: [{ index: 3, bitmap: true }] }); await flush();
  bitmap.pending[0].resolve(); await flush();
  bitmap.hook.chooseSubtitle(3); await flush();
  assert.match(bitmap.pending[1].source.uri, /\/transcode\?.*burn=3/);
  const dubbed = mkvHarness(t, {}, undefined, { audio: [{ index: 1 }, { index: 2 }] }); await flush();
  dubbed.pending[0].resolve(); await flush();
  dubbed.hook.chooseAudio(2); await flush();
  assert.match(dubbed.pending[1].source.uri, /\/transcode\?.*audio=2/);
});

test('the player is pinned to the audio track the app reports for an MKV with several, and choosing another switches to transcode', async t => {
  const h = mkvHarness(t, {}, undefined, { audio: [{ index: 1, codec: 'aac' }, { index: 2, codec: 'ac3' }] }); await flush();
  assert.match(h.pending[0].source.uri, /\/direct\?/);
  h.pending[0].resolve(); await flush();
  const tracks = [{ id: 'a' }, { id: 'b' }];
  (h.player as any).audioTrack = tracks[1];
  h.emit('availableAudioTracksChange', { availableAudioTracks: tracks });
  assert.equal((h.player as any).audioTrack, tracks[0]);
  h.hook.chooseAudio(2); await flush();
  assert.match(h.pending[1].source.uri, /\/transcode\?.*audio=2/);
});

test('a saved copy with several audio tracks pins the one in use and switches between them without reloading', async t => {
  const h = harness(t, true, true, [], {}, 2, 800, {}, { audio: [{ index: 1 }, { index: 2 }] }); await flush();
  assert.match(h.pending[0].source.uri, /saved\.mp4/);
  h.pending[0].resolve(); await flush();
  const tracks = [{ id: 'a' }, { id: 'b' }];
  (h.player as any).availableAudioTracks = tracks; (h.player as any).audioTrack = tracks[1];
  h.emit('availableAudioTracksChange', { availableAudioTracks: tracks });
  assert.equal((h.player as any).audioTrack, tracks[0], 'the track the title opens with plays, not the loudest');
  h.hook.chooseAudio(2); await flush();
  assert.equal(h.pending.length, 1, 'the file is not reloaded');
  assert.equal((h.player as any).audioTrack, tracks[1]);
  h.hook.chooseAudio(1); await flush();
  assert.equal((h.player as any).audioTrack, tracks[0]);
});

test('an MKV without Cues that resets to zero on readyToPlay falls back to the transcode once', async t => {
  const h = mkvHarness(t, {}, undefined, {}, 60); await flush();
  assert.match(h.pending[0].source.uri, /\/direct\?/);
  h.pending[0].resolve(); await flush();
  // Simulate ExoPlayer ignoring the resume seek on an unseekable MKV and starting at 0.
  h.player.currentTime = 0;
  h.emit('statusChange', { status: 'readyToPlay' }); await flush();
  assert.equal(h.pending.length, 2);
  assert.match(h.pending[1].source.uri, /\/transcode\?.*t=60/);
  h.pending[1].resolve(); await flush();
  h.player.currentTime = 0;
  h.emit('statusChange', { status: 'readyToPlay' }); await flush();
  assert.equal(h.pending.length, 2, 'fallback runs at most once');

  const nearStart = mkvHarness(t, {}, undefined, {}, 3); await flush();
  nearStart.pending[0].resolve(); await flush();
  nearStart.player.currentTime = 0;
  nearStart.emit('statusChange', { status: 'readyToPlay' }); await flush();
  assert.equal(nearStart.pending.length, 1, 'starts <= 5 s do not trigger the no-Cues fallback');

  const seekable = mkvHarness(t, {}, undefined, {}, 60); await flush();
  seekable.pending[0].resolve(); await flush();
  seekable.player.currentTime = 60;
  seekable.emit('statusChange', { status: 'readyToPlay' }); await flush();
  assert.equal(seekable.pending.length, 1, 'a seek that landed stays on direct play');
});

test('the Play MKV directly switch on ServerPage is shown only on Android', () => {
  const pageCode = ts.transpileModule(readFileSync(new URL('../screens/ServerPage.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const render = (os: 'android' | 'ios') => {
    const createElement = (type: any, props: any, ...children: any[]) => ({ type, props, children });
    const SwitchRow = () => null;
    const stub = () => null;
    const modules: Record<string, any> = {
      react: { createElement, useEffect: () => {}, useState: (initial: any) => [typeof initial === 'function' ? initial() : initial, () => {}] },
      'react-native': { Alert: { alert: () => {} }, Platform: { OS: os }, ScrollView: 'ScrollView', StyleSheet: { create: (v: any) => v }, Text: 'Text', View: 'View' },
      'expo-file-system': { Paths: { availableDiskSpace: 0 } },
      '../lib/server': { logout: async () => {} },
      '../lib/rescan': { rescanFolders: async () => {} },
      '../../../../packages/core/client/library': { groupLibrary: () => [] },
      '../lib/offline': { savedBytes: () => 0, savedTitles: async () => [], watchOffline: () => () => {} },
      '../lib/storage': { loadMkvDirect: async () => true, loadMobileQuality: async () => 'auto', loadServerHistory: async () => [], removeServerFromHistory: async () => {}, saveMkvDirect: async () => {}, saveMobileQuality: async () => {} },
      '../lib/stream-choice': { mobileQualityPreference: () => 'auto' },
      '../lib/storage-meter': { totalSavedBytes: () => 0 },
      '../lib/server-history': { savedServers: () => [] },
      '../lib/exclusive': { exclusive: () => (fn: any) => fn() },
      '../lib/text': { plural: (n: number, w: string) => `${n} ${w}` },
      '../theme': { colors: {}, fonts: {}, radius: {}, themed: (fn: any) => fn() },
      '../components/Matro': { Chip: stub, Icon: stub, Pill: stub, Row: stub, SectionLabel: stub, styles: {} },
      '../components/BackRow': { BackRow: stub },
      '../components/ServerParts': { QualityPicker: stub, SavedServers: stub, StorageMeter: stub },
      '../player/sheetParts': { SwitchRow },
    };
    const context = { exports: {} as any, React: { createElement }, require: (name: string) => { assert.ok(modules[name], name); return modules[name]; } };
    vm.runInNewContext(pageCode, context);
    const tree = context.exports.default({
      base: 'http://server', data: { user: { id: 1, username: 'sam', role: 'viewer' }, items: [], progress: {}, preferences: {}, metadata: {} },
      offline: false, layout: { top: 0, bottom: 0 }, onGo: () => {}, onBrowseFolder: () => {}, onRefresh: () => {}, onChangeServer: () => {}, onSwitchServer: async () => {}, notify: () => {},
    });
    const hasSwitch = (node: any): boolean => {
      if (!node || typeof node !== 'object') return false;
      if (Array.isArray(node)) return node.some(hasSwitch);
      if (node.type === SwitchRow && node.props?.label === 'Play MKV directly') return true;
      return hasSwitch(node.children);
    };
    return hasSwitch(tree);
  };
  assert.equal(render('android'), true);
  assert.equal(render('ios'), false);
});

test('one-second progress ticks skip a slow server write and send the latest playhead next', async t => {
  const h = harness(t, true);
  await flush(); h.pending[0].resolve(); await flush();
  const release = h.holdSave();
  h.player.currentTime = 0; h.emit('timeUpdate');
  h.advanceClock(1000); h.player.currentTime = 1; h.emit('timeUpdate'); await flush();
  h.advanceClock(1000); h.player.currentTime = 2; h.emit('timeUpdate'); await flush();
  assert.deepEqual(h.saved.map(entry => entry.position), [1]);
  release(); await flush();
  h.advanceClock(1000); h.player.currentTime = 3; h.emit('timeUpdate'); await flush();
  assert.deepEqual(h.saved.map(entry => entry.position), [1, 3]);
});

test('mark watched saves the current checkpoint before completing the title', async t => {
  const h = harness(t, true);
  await flush(); h.pending[0].resolve(); await flush();
  h.player.currentTime = 0; h.emit('timeUpdate');
  h.advanceClock(1000); h.player.currentTime = 10; h.emit('timeUpdate'); await flush();
  await h.hook.markWatched((item: { id: string }) => {
    assert.equal(item.id, 'movie');
    assert.equal(h.saved.at(-1).position, 10);
    assert.equal(h.saved.at(-1).completed, false);
  });
  h.advanceClock(1000); h.player.currentTime = 11; h.emit('timeUpdate'); await flush();
  assert.equal(h.saved.at(-1).completed, true);
});

test('mute preserves the saved volume and changing volume unmutes', async t => {
  const h = harness(t, true, false, [], { volume: 1.25 });
  await flush(); h.pending[0].resolve(); await flush();
  h.hook.toggleMute();
  assert.equal(Reflect.get(h.player, 'muted'), true);
  assert.equal(Reflect.get(h.player, 'volume'), 1);
  assert.equal(h.data.preferences.volume, 1.25);
  h.hook.toggleMute();
  assert.equal(Reflect.get(h.player, 'muted'), false);
  h.hook.toggleMute();
  assert.equal(h.hook.setVolume(.6), .6);
  assert.equal(Reflect.get(h.player, 'muted'), false);
  assert.equal(Reflect.get(h.player, 'volume'), .6);
});

test('a saved text subtitle refreshes and switches captions without replacing playback', async t => {
  const h = harness(t, true);
  await flush(); h.pending[0].resolve(); await flush();
  await h.hook.reloadSubtitles(subtitleIndex.uploadSubtitleIndex(10_042));
  assert.equal(h.inspections(), 2);
  assert.equal(h.fetched.at(-1), 'http://server/api/items/movie/subtitles/u10042');
  assert.equal(h.pending.length, 1);
  assert.ok(h.states.includes('Subtitles saved.'));
});

test('repeated playback preferences send the final volume and subtitle size in one write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t, true);
  await flush(); h.pending[0].resolve(); await flush();
  h.hook.setPreference({ volume: .5, subtitles: { size: 1.1 } });
  t.mock.timers.tick(420);
  assert.equal(h.preferencesSent.length, 0, 'the first hold pause does not save an intermediate value');
  h.hook.setPreference({ volume: .55 });
  h.hook.setPreference({ subtitles: { size: 1.2 } });
  t.mock.timers.tick(45);
  h.hook.setPreference({ volume: .6 });
  h.hook.setPreference({ subtitles: { size: 1.3 } });
  t.mock.timers.tick(449);
  assert.equal(h.preferencesSent.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.preferencesSent)), [{ preferences: { volume: .6, subtitles: { size: 1.3 } } }]);
});

test('leaving near the end requires real playback, does not mark on background, and respects Off', async t => {
  const samplePlayback = (h: ReturnType<typeof harness>, start: number) => {
    h.player.playing = true;
    h.player.currentTime = start; h.emit('timeUpdate');
    h.player.currentTime = start + 1; h.emit('timeUpdate');
  };

  // Opening a film already saved near the end and leaving without playing must not mark it watched.
  const unplayed = harness(t, true, false, [], {}, 2, undefined, {}, { duration: 1200 }, 1020);
  await flush(); unplayed.pending[0].resolve(); await flush();
  await unplayed.hook.persist(false, false, true);
  assert.equal(unplayed.saved.at(-1).completed, false);

  // After real playback, seeking near the end does not mark mid-playback; leaving marks watched (manual: false).
  const on = harness(t, true, false, [], {}, 2, undefined, {}, { duration: 1200 });
  await flush(); on.pending[0].resolve(); await flush();
  samplePlayback(on, 0);
  on.hook.seek(1020); await flush();
  assert.equal(on.saved.at(-1).completed, false, 'seeking near the end does not mark watched mid-playback');
  await on.hook.persist(false, false, true);
  assert.equal(on.saved.at(-1).completed, true);
  assert.equal(on.saved.at(-1).manual, false);

  // App backgrounding saves position only and must not mark near-end watched.
  const bg = harness(t, true, false, [], {}, 2, undefined, {}, { duration: 1200 });
  await flush(); bg.pending[0].resolve(); await flush();
  samplePlayback(bg, 0);
  bg.hook.seek(1020); await flush();
  assert.equal(bg.saved.at(-1).completed, false);
  bg.app.currentState = 'background';
  bg.emit('appState', 'background'); await flush();
  assert.equal(bg.saved.at(-1).completed, false);

  // With near-end Off (0), leaving at duration - 3 min does not mark watched or emit an extra save.
  const off = harness(t, true, false, [], { nearEndMinutes: 0 }, 2, undefined, {}, { duration: 1200 });
  await flush(); off.pending[0].resolve(); await flush();
  samplePlayback(off, 0);
  off.hook.seek(1020); await flush();
  const callsBeforeLeave = off.saved.length;
  await off.hook.persist(false, false, true);
  assert.equal(off.saved.length, callsBeforeLeave);
  assert.equal(off.saved.at(-1).completed, false);
});

test('manual unwatched inside near-end holds across leaving, but reaching the true end still completes', async t => {
  const h = harness(t, true, false, [], {}, 2, undefined, {}, { duration: 1200 });
  h.data.progress = { movie: { position: 1020, duration: 1200, completed: true, updated: 1 } };
  await flush(); h.pending[0].resolve(); await flush();
  h.player.playing = true;
  h.player.currentTime = 0; h.emit('timeUpdate');
  h.player.currentTime = 1; h.emit('timeUpdate');
  h.hook.seek(1020); h.player.currentTime = 1020; h.emit('timeUpdate'); await flush();
  await h.hook.markWatched(() => { h.data.progress.movie.completed = false; return true; });
  // Periodic tick and leaving inside the near-end zone keep it unwatched.
  h.advanceClock(10_000); h.player.currentTime = 1025; h.emit('timeUpdate'); await flush();
  await h.hook.persist(false, false, true);
  assert.equal(h.saved.at(-1).completed, false);
  // Reaching the true end (within last 10 s) after the mark clears waitForReplay and completes.
  h.advanceClock(10_000); h.player.currentTime = 1195; h.emit('timeUpdate'); await flush();
  assert.equal(h.saved.at(-1).completed, true);
});
