import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import * as smartPlan from './smart-plan.ts';
import * as client from '../../../../packages/core/client/server.ts';
import * as offlineStorage from './offline-storage.ts';
import * as offlineRules from '../../../../packages/core/client/offline-rules.js';

const ts = createRequire(import.meta.url)('typescript');
const transpile = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const offlineCode = transpile('./offline.ts'), bufferCode = transpile('../player/diskBuffer.ts');
const notificationsCode = transpile('./offline-notifications.ts');

const base = 'http://test.invalid', user = { id: 1, username: 'viewer', role: 'viewer' };
const prepared = { state: 'ready', version: 'a'.repeat(64), size: 3, type: 'video/mp4' };
const media = () => new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': 'bytes 0-2/3' } });
const items = (...ids: string[]) => ids.map(id => ({ id, title: id, kind: 'show', groupId: 'show', group: 'Show', season: 1, episode: 1, format: 'MP4' }));
const nameOf = (item: { title: string }) => item.title;
const never = () => new Promise<never>(() => {});

function setup(entries = new Map<string, string>(), files = new Map<string, number>(), texts = new Map<string, string>()) {
  const fixture = {
    holds: 0, free: Infinity, failWrite: false, maxFileSize: 0,
    info: { duration: 5, directPlay: true, audio: [], uploaded: [], embedded: [] as { index: number; text: boolean }[] },
    fetch: async (_: string, _init: RequestInit) => media(),
    request: async (_: string, _init?: { signal?: AbortSignal }) => prepared as { state: string; progress?: number },
    storage: {
      getAllKeys: async () => [...entries.keys()],
      getItem: async (key: string) => entries.get(key) ?? null,
      setItem: async (key: string, value: string) => { entries.set(key, value); },
      removeItem: async (key: string) => { entries.delete(key); },
      multiGet: async (keys: string[]) => keys.map(key => [key, entries.get(key)]),
      multiSet: async (pairs: [string, string][]) => { for (const [key, value] of pairs) entries.set(key, value); },
    },
    Directory: class {
      uri: string;
      constructor(dir: string | { uri: string }, ...parts: string[]) { this.uri = [typeof dir === 'string' ? dir : dir.uri, ...parts].join('/'); }
      create() {}
      list() { return [...files.keys()].filter(uri => uri.startsWith(this.uri + '/')).map(uri => new fixture.File(uri)); }
    },
    File: class {
      uri: string;
      constructor(dir: string | { uri: string }, name?: string) { this.uri = typeof dir === 'string' ? dir : dir.uri + '/' + name; }
      get name() { return this.uri.split('/').pop(); }
      get exists() { return files.has(this.uri); }
      get size() { return files.get(this.uri) ?? 0; }
      create() { files.set(this.uri, 0); }
      delete() { files.delete(this.uri); texts.delete(this.uri); }
      write(content: string) { files.set(this.uri, content.length); texts.set(this.uri, content); }
      async text() { return texts.get(this.uri) ?? ''; }
      open() {
        const file = this;
        return { offset: 0, close() {}, writeBytes(bytes: Uint8Array) {
          if (fixture.failWrite) throw new Error('write failed: ENOSPC (No space left on device)');
          this.offset += bytes.byteLength;
          const size = Math.max(file.size, this.offset);
          files.set(file.uri, size);
          fixture.maxFileSize = Math.max(fixture.maxFileSize, size);
        } };
      }
    },
    Paths: { document: '/documents', cache: { list: () => new fixture.Directory('/cache').list(), uri: '/cache' }, get availableDiskSpace() { return fixture.free; } },
  };
  const modules: Record<string, unknown> = {
    './smart-plan': smartPlan,
    '@react-native-async-storage/async-storage': fixture.storage,
    'expo-file-system': fixture,
    'expo/fetch': { fetch: (...args: Parameters<typeof fixture.fetch>) => fixture.fetch(...args) },
    '../../../../packages/core/client/offline-rules.js': offlineRules,
    './offline-storage': offlineStorage,
    './storage': { recoveryScope: offlineStorage.recoveryScope, progressRecovery: { snapshot: async (_: string, _items: unknown, progress: unknown) => ({ progress }) } },
    './offline-notifications': {
      holdService() { fixture.holds++; return () => { fixture.holds--; }; },
      offlineNotice: () => ({ preparing() {}, progress() {}, done() {}, failed() {}, dismiss() {} }),
    },
    './server': {
      ...client, request: (_: string, path: string, init: { signal?: AbortSignal }) => fixture.request(path, init),
      inspect: async () => fixture.info,
    },
  };
  const load = <T>(code: string) => {
    const context = { exports: {}, require: (name: string) => { assert.ok(modules[name], name); return modules[name]; },
      setTimeout, clearTimeout, AbortController, URLSearchParams, Date, Error, Uint8Array,
    };
    vm.runInNewContext(code, context);
    return context.exports as T;
  };
  const offline = load<typeof import('./offline.ts')>(offlineCode);
  const buffer = () => load<typeof import('../player/diskBuffer.ts')>(bufferCode);
  const records = () => offline.savedTitles(base, user);
  return { fixture, entries, files, texts, offline, buffer, records };
}

async function until(condition: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await condition()) return;
    await setImmediate();
  }
  assert.fail('Download did not reach the expected state');
}

function notificationFixture(storage = new Map<string, string>()) {
  const starts: string[] = [], intents: string[] = [], alerts: { text: string; onPress?: () => void }[][] = [];
  const fixture = { canStart: false, hides: 0, permissionRequests: 0, results: 0 };
  let onStateChange: (state: string) => void = () => {};
  const AppState = {
    currentState: 'background',
    addEventListener: (_event: string, callback: typeof onStateChange) => { onStateChange = callback; },
  };
  const modules: Record<string, unknown> = {
    'react-native': { Platform: { OS: 'android' }, AppState,
      Alert: { alert: (_title: string, _message: string, buttons: typeof alerts[number]) => alerts.push(buttons) },
      Linking: { sendIntent: async (intent: string) => { intents.push(intent); } },
    },
    '@react-native-async-storage/async-storage': {
      getItem: async (key: string) => storage.get(key),
      setItem: async (key: string, value: string) => { storage.set(key, value); },
    },
    expo: { requireOptionalNativeModule: () => ({
      show(title: string) { starts.push(title); return fixture.canStart; },
      hide() { fixture.hides++; },
      isIgnoringBatteryOptimizations: () => false,
    }) },
    'expo-notifications': {
      setNotificationHandler() {}, setNotificationChannelAsync: async () => {}, AndroidImportance: { LOW: 1 },
      getPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
      requestPermissionsAsync: async () => { fixture.permissionRequests++; return { granted: false }; },
      scheduleNotificationAsync: async () => { fixture.results++; },
    },
    './movie-request-alerts': { requestAlertKind: 'movie-request' },
  };
  const context = { exports: {}, require: (name: string) => modules[name] };
  vm.runInNewContext(notificationsCode, context);
  return { ...context.exports as typeof import('./offline-notifications.ts'), fixture, starts, intents, alerts,
    activate() { AppState.currentState = 'active'; onStateChange('active'); },
  };
}

test('a rejected foreground service start is retried when the app becomes active even without notification permission', async () => {
  const { holdService, offlineNotice, fixture, starts, activate } = notificationFixture();
  const release = holdService(), notice = offlineNotice('one', 'One');
  notice.preparing(null);
  await setImmediate();
  assert.equal(fixture.permissionRequests, 0);
  fixture.canStart = true;
  activate();
  assert.deepEqual(starts, ['Saving offline', 'Saving One', 'Saving One']);
  await until(() => fixture.permissionRequests === 1);
  notice.preparing(null);
  assert.equal(starts.length, 3);
  notice.done();
  await setImmediate();
  assert.equal(fixture.hides, 0);
  assert.equal(fixture.results, 0);
  release();
  assert.equal(fixture.hides, 1);
});

test('the battery settings offer waits until the app is active and is remembered across relaunches', async () => {
  const storage = new Map<string, string>(), first = notificationFixture(storage);
  first.offlineNotice('one', 'One').preparing(null);
  await setImmediate();
  assert.equal(first.alerts.length, 0);
  first.activate();
  await until(() => first.alerts.length === 1);
  assert.deepEqual(Array.from(first.alerts[0], button => button.text), ['Keep optimized', 'Open settings']);
  assert.deepEqual(first.intents, []);
  first.alerts[0][1].onPress?.();
  assert.deepEqual(first.intents, ['android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS']);

  const next = notificationFixture(storage);
  next.activate();
  next.offlineNotice('two', 'Two').preparing(null);
  await setImmediate();
  assert.equal(next.alerts.length, 0);
});

test('relaunch restores queued and preparing records and respects a pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = setup(), { offline, fixture, records } = first;
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  const season = items('one', 'two', 'three', 'four');
  await offline.saveOfflineBatch(base, user, season, nameOf);
  await offline.pauseOffline(base, user, 'two');
  await until(async () => (await records()).filter(record => record.state === 'preparing' && !record.paused).length === 2);
  assert.equal((await records()).find(record => record.id === 'four')?.state, 'queued');
  assert.equal(fixture.holds, 1);
  const persisted = new Map(first.entries);
  for (const id of ['four', 'two', 'three', 'one']) await offline.removeOffline(base, user, id);
  assert.equal(fixture.holds, 0);

  const next = setup(persisted);
  await next.offline.resumeInterrupted(base, user);
  await until(async () => (await next.records()).filter(record => record.complete).length === 3 && !next.fixture.holds);
  assert.ok((await next.records()).find(record => record.id === 'two')?.paused);
  assert.ok(await next.offline.savedTitle(base, user, 'four'));
  const saved = (await next.offline.savedTitle(base, user, 'one'))!;
  next.files.set(saved.uri, saved.size - 1);
  assert.equal(await next.offline.savedTitle(base, user, 'one'), undefined);
});

test('smart cleanup keeps manual saves and does not stop an active smart download', async () => {
  const { offline, fixture, records } = setup();
  const [manual, smart, active] = items('manual', 'smart', 'active');
  const batch = { id: 'smart:show', label: 'Show' };
  await offline.saveOffline(base, user, manual, manual.title);
  await offline.saveOfflineBatch(base, user, [smart], nameOf, { batch });
  await until(async () => (await records()).filter(record => record.complete).length === 2 && !fixture.holds);
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  await offline.saveOfflineBatch(base, user, [active], nameOf, { batch });
  await offline.removeOffline(base, user, manual.id, { smartOnly: true });
  await offline.removeOffline(base, user, active.id, { smartOnly: true });
  await offline.removeOffline(base, user, smart.id, { smartOnly: true });
  assert.ok(await offline.savedTitle(base, user, manual.id));
  assert.equal(offline.activeDownloads(base, user)[0]?.id, active.id);
  assert.equal(await offline.savedTitle(base, user, smart.id), undefined);
  await offline.removeOffline(base, user, active.id);
});

test('the chosen offline variant survives a pause and is used for preparation and media ranges', async () => {
  const { fixture, offline, records } = setup();
  const [item] = items('one');
  const choice = { audio: 2, burn: 3, quality: '480p' };
  let attempt = 0;
  fixture.request = async (route, { signal } = {}) => {
    const query = new URL(route, base).searchParams;
    assert.deepEqual(Object.fromEntries(query), { audio: '2', burn: '3', quality: '480p' });
    if (attempt++ === 0) await new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new Error('Cancelled.'))));
    return prepared;
  };
  fixture.fetch = async url => {
    const query = new URL(url).searchParams;
    assert.deepEqual(Object.fromEntries(query), { audio: '2', burn: '3', quality: '480p', version: prepared.version });
    return media();
  };
  await offline.saveOfflineBatch(base, user, [item], nameOf, { choices: new Map([[item.id, choice]]) });
  await until(() => attempt === 1);
  await offline.pauseOffline(base, user, item.id);
  assert.equal(JSON.stringify((await records())[0].choice), JSON.stringify(choice));
  await offline.saveOffline(base, user, item, item.title);
  await until(async () => (await records()).some(record => record.complete));
});

test('a stalled caption and a 502 or stalled range retry before completing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { offline, fixture, records } = setup();
  fixture.info.embedded = [{ index: 1, text: true }, { index: 2, text: true }];
  let captions = 0, ranges = 0;
  const signals: AbortSignal[] = [];
  fixture.fetch = async (url, { signal }) => {
    signals.push(signal!);
    if (url.endsWith('/subtitles/e1')) return ++captions === 1 ? never() : new Response('WEBVTT');
    if (url.endsWith('/subtitles/e2')) return new Response(null, { status: 410 });
    if (++ranges === 1) return new Response(null, { status: 502 });
    if (ranges === 2) {
      return new Response(new ReadableStream({ pull: never }), { status: 206, headers: { 'content-range': 'bytes 0-2/3' } });
    }
    return media();
  };
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => captions === 1);
  t.mock.timers.tick(15000);
  await setImmediate();
  assert.ok(signals[0].aborted);
  t.mock.timers.tick(1500);
  await until(() => ranges === 1);
  await setImmediate();
  t.mock.timers.tick(1500);
  await until(() => ranges === 2);
  await setImmediate();
  t.mock.timers.tick(30000);
  await setImmediate();
  assert.ok(signals[4].aborted);
  t.mock.timers.tick(3000);
  await until(async () => (await records())[0]?.complete === true);
  const saved = await offline.savedTitle(base, user, 'one');
  assert.deepEqual({ ...saved?.text }, { 1: 'WEBVTT' });
  assert.equal(ranges, 3);
});

test('a caption the server cannot read is left out, while a sign-in failure stops the save', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { offline, fixture, records } = setup();
  fixture.info.embedded = [{ index: 1, text: true }, { index: 2, text: true }];
  let broken = 0;
  fixture.fetch = async url => {
    if (url.endsWith('/subtitles/e1')) return new Response('WEBVTT');
    if (url.endsWith('/subtitles/e2')) { broken++; return new Response(null, { status: 502 }); }
    return media();
  };
  await offline.saveOffline(base, user, items('one')[0], 'One');
  for (const delay of [1500, 3000, 6000, 12000, 24000, 30000]) {
    const expected = broken + 1;
    await until(() => broken === expected);
    await setImmediate();
    t.mock.timers.tick(delay);
  }
  await until(async () => (await records())[0]?.complete === true);
  assert.equal(broken, 7);
  assert.deepEqual({ ...(await offline.savedTitle(base, user, 'one'))?.text }, { 1: 'WEBVTT' });

  const signedOut = setup();
  signedOut.fixture.info.embedded = [{ index: 1, text: true }];
  signedOut.fixture.fetch = async url => url.endsWith('/subtitles/e1') ? new Response(null, { status: 401 }) : media();
  await signedOut.offline.saveOffline(base, user, items('two')[0], 'Two');
  await until(async () => !!(await signedOut.records())[0]?.error);
  assert.notEqual((await signedOut.records())[0].complete, true);
});

test('after a connection outage and relaunch, a download resumes at its last complete range', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const first = setup(), { offline, fixture, records } = first;
  const piece = 8 * 1024 * 1024, size = piece + 3;
  fixture.request = async () => ({ ...prepared, size });
  let failedRanges = 0;
  fixture.fetch = async (_, init) => {
    if ((init.headers as Record<string, string>).range === `bytes=0-${piece - 1}`) {
      return new Response(new Uint8Array(piece), { status: 206, headers: { 'content-range': `bytes 0-${piece - 1}/${size}` } });
    }
    failedRanges++;
    return new Response(null, { status: 503 });
  };
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await records())[0]?.have === piece && failedRanges === 1);
  for (const delay of [1500, 3000, 6000, 12000, 24000, 30000]) {
    const expected = failedRanges + 1;
    await setImmediate();
    t.mock.timers.tick(delay);
    await until(() => failedRanges === expected);
  }
  await until(async () => /503/.test((await records())[0]?.error ?? ''));
  const [waiting] = await records();
  assert.equal(waiting.paused, false);
  assert.equal(fixture.holds, 1); // The service stays up for the retry.

  const next = setup(new Map(first.entries), new Map(first.files));
  next.fixture.request = async () => ({ ...prepared, size });
  next.fixture.fetch = async (_, init) => {
    assert.equal((init.headers as Record<string, string>).range, `bytes=${piece}-${size - 1}`);
    return new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': `bytes ${piece}-${size - 1}/${size}` } });
  };
  await next.offline.resumeInterrupted(base, user);
  assert.equal(next.offline.activeDownloads(base, user).length, 0);
  t.mock.timers.tick(30000);
  await next.offline.retryInterrupted(base, user);
  await until(async () => (await next.records())[0]?.complete === true);
  assert.equal((await next.offline.savedTitle(base, user, 'one'))?.size, size);
});

test('captions are kept beside the video instead of in the queue record, and older inline captions still load', async () => {
  const { offline, fixture, entries, files, texts } = setup();
  fixture.info.embedded = [{ index: 1, text: true }];
  fixture.fetch = async url => url.endsWith('/subtitles/e1') ? new Response('WEBVTT big') : media();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  assert.ok(![...entries.values()].some(value => value.includes('WEBVTT')));
  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual({ ...saved.text }, { 1: 'WEBVTT big' });

  const [key] = entries.keys();
  files.delete(saved.uri + '.captions.json');
  entries.set(key, JSON.stringify({ ...JSON.parse(entries.get(key)!), text: { 1: 'WEBVTT old' } }));
  assert.deepEqual({ ...(await offline.savedTitle(base, user, 'one'))?.text }, { 1: 'WEBVTT old' });

  texts.set(saved.uri + '.captions.json', '{"1":"WEBVTT big"}');
  files.set(saved.uri + '.captions.json', 1);
  await offline.removeOffline(base, user, 'one');
  assert.deepEqual([...files.keys()], []);
});

test('a failure whose record cannot be written waits for the retry delay instead of restarting at once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { offline, fixture } = setup();
  let writes = 0;
  fixture.storage.setItem = async () => { writes++; throw new Error('database or disk is full (code 13 SQLITE_FULL)'); };
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => writes === 2);
  for (let turn = 0; turn < 20; turn++) await setImmediate();
  assert.equal(writes, 2);
  assert.equal(fixture.holds, 1);
  t.mock.timers.tick(30000);
  await until(() => writes === 4);
});

test('a partial piece left by a kill or a full disk resumes from the last whole piece', async () => {
  const piece = 8 * 1024 * 1024, size = piece + 3;
  const first = setup();
  first.fixture.request = async () => ({ ...prepared, size });
  first.fixture.fetch = async (_, init) => (init.headers as Record<string, string>).range === `bytes=0-${piece - 1}`
    ? new Response(new Uint8Array(piece), { status: 206, headers: { 'content-range': `bytes 0-${piece - 1}/${size}` } })
    : never();
  await first.offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await first.records())[0]?.have === piece);
  await first.offline.pauseOffline(base, user, 'one');
  const [paused] = await first.records();
  first.files.set(paused.uri!, piece + 2);

  const next = setup(new Map(first.entries), new Map(first.files), new Map(first.texts));
  next.fixture.request = async () => ({ ...prepared, size });
  const ranges: string[] = [];
  next.fixture.fetch = async (_, init) => {
    ranges.push((init.headers as Record<string, string>).range);
    return new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': `bytes ${piece}-${size - 1}/${size}` } });
  };
  await next.offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await next.records())[0]?.complete === true);
  assert.deepEqual(ranges, [`bytes=${piece}-${size - 1}`]);
  assert.equal((await next.offline.savedTitle(base, user, 'one'))?.size, size);
});

test('a retry that becomes due in a full queue starts as soon as a slot frees up', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const key = offlineStorage.offlineMediaPrefix(offlineStorage.offlineAccount(base, user)) + 'retry';
  const entries = new Map([[key, JSON.stringify({ id: 'retry', title: 'Retry', size: 0, have: 0, complete: false, retryAt: 31000 })]]);
  const { offline, fixture, records } = setup(entries);
  fixture.request = async (route, { signal } = {}) => {
    if (!route.includes('/retry/')) await new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new Error('Cancelled.'))));
    return prepared;
  };
  await offline.saveOfflineBatch(base, user, items('one', 'two'), nameOf);
  assert.equal(offline.activeDownloads(base, user).length, 2);
  t.mock.timers.tick(30000);
  assert.equal(fixture.holds, 1);
  await offline.pauseOffline(base, user, 'one');
  await until(async () => (await records()).find(record => record.id === 'retry')?.complete === true);
  assert.equal(fixture.holds, 1);
  await offline.removeOffline(base, user, 'two');
  assert.equal(fixture.holds, 0);
});

test('preparation persists a server restart and retries a stalled record', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { offline, fixture, records } = setup();
  let progress = 0.8;
  fixture.request = async () => ({ state: 'preparing', progress });
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await records())[0]?.prepared === 0.8);
  await setImmediate();
  progress = 0.1;
  t.mock.timers.tick(15 * 60 * 1000);
  await until(async () => (await records())[0]?.prepared === 0.1);
  assert.equal((await records())[0]?.progressAt, 1000);
  await setImmediate();
  progress = 0.3;
  t.mock.timers.tick(16 * 60 * 1000);
  await until(async () => (await records())[0]?.prepared === 0.3);
  assert.equal((await records())[0]?.progressAt, Date.now());
  assert.equal(offline.activeDownloads(base, user).length, 1);
  await setImmediate();
  t.mock.timers.tick(31 * 60 * 1000);
  await until(async () => !!(await records())[0]?.error);
  const [stalled] = await records();
  assert.equal(stalled.state, 'preparing');
  assert.match(stalled.error!, /not advanced/);
  fixture.request = async () => prepared;
  assert.equal(fixture.holds, 1);
  t.mock.timers.tick(30000); // The retry timer fires without any foreground poll.
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);
});

test('version conflicts and disk-full failures retain a reason and require manual resume', async () => {
  const { offline, fixture, records } = setup();
  const item = items('one')[0];
  let ranges = 0;
  fixture.fetch = async () => { ranges++; return new Response(null, { status: 409 }); };
  await offline.saveOffline(base, user, item, item.title);
  await until(() => !fixture.holds);
  assert.match((await records())[0].error!, /prepared file changed/);
  assert.equal(ranges, 1);
  await offline.resumeInterrupted(base, user);
  assert.equal(offline.activeDownloads(base, user).length, 0);

  fixture.free = 2;
  await offline.saveOffline(base, user, item, item.title);
  await until(() => !fixture.holds);
  assert.match((await records())[0].error!, /Not enough storage/);
  assert.equal(ranges, 1);

  fixture.free = 100;
  fixture.failWrite = true;
  fixture.fetch = async () => media();
  await offline.saveOffline(base, user, item, item.title);
  await until(() => !fixture.holds);
  const [failed] = await records();
  assert.match(failed.error!, /Not enough storage/);
  assert.ok(failed.paused && failed.uri);
  await offline.resumeInterrupted(base, user);
  assert.equal(offline.activeDownloads(base, user).length, 0);

  fixture.failWrite = false;
  await offline.saveOffline(base, user, item, item.title);
  await until(async () => (await records())[0]?.complete === true);
  assert.equal((await records())[0].error, undefined);
});

test('temporary playback files are swept and a large chunked transcode is discarded at the cap', async () => {
  const { fixture, files, buffer } = setup();
  const { clearPlaybackCache, downloadPlayback } = buffer();
  files.set('/cache/matro-playback-old.mp4', 30);
  files.set('/cache/artwork.jpg', 10);
  clearPlaybackCache();
  assert.deepEqual([...files.keys()], ['/cache/artwork.jpg']);

  const chunk = { byteLength: 96 * 1024 * 1024 };
  let reads = 0, signal: AbortSignal | undefined;
  fixture.fetch = async (_, init) => {
    signal = init.signal!;
    return new Response(new ReadableStream({
      pull(controller) { if (++reads < 4) controller.enqueue(chunk); else controller.close(); },
    }));
  };
  let ready = false;
  downloadPlayback(base + '/transcode', {}, () => { ready = true; });
  await until(() => Boolean(signal?.aborted) && files.size === 1);
  assert.equal(ready, false);
  assert.equal(fixture.maxFileSize, chunk.byteLength * 2);
});
