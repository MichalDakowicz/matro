import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import * as smartPlan from '../../../../packages/core/client/smart-plan.js';
import * as client from '../../../../packages/core/client/server.ts';
import * as offlineStorage from './offline-storage.ts';
import * as offlineRules from '../../../../packages/core/client/offline-rules.js';

const ts = createRequire(import.meta.url)('typescript');
const transpile = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const offlineCode = transpile('./offline.ts'), bufferCode = transpile('../player/diskBuffer.ts');
const notificationsCode = transpile('./offline-notifications.ts');
const networkCode = transpile('./offline-network.ts');

const base = 'http://test.invalid', user = { id: 1, username: 'viewer', role: 'viewer' };
const prepared = { state: 'ready', version: 'a'.repeat(64), size: 3, type: 'video/mp4' };
const media = () => new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': 'bytes 0-2/3' } });
const items = (...ids: string[]) => ids.map(id => ({ id, title: id, kind: 'show', groupId: 'show', group: 'Show', season: 1, episode: 1, format: 'MP4' }));
const nameOf = (item: { title: string }) => item.title;
const never = () => new Promise<never>(() => {});

function setup(entries = new Map<string, string>(), files = new Map<string, number>(), texts = new Map<string, string>()) {
  type NetworkState = { type: string; isConnected: boolean };
  let onNetworkChange: ((state: NetworkState) => void) | undefined;
  let networkState: NetworkState = { type: 'WIFI', isConnected: true }, transport = 'WIFI', metered = false;
  let onTimeout: (() => void) | undefined;
  const holds = new Set<symbol>();
  const fixture = {
    get holds() { return holds.size; }, free: Infinity, failWrite: false, maxFileSize: 0,
    network(type: string, isMetered = false, notify = true, underlying = type) {
      transport = underlying;
      metered = isMetered;
      networkState = { type, isConnected: type !== 'NONE' };
      if (notify) onNetworkChange?.(networkState);
    },
    timeout() { holds.clear(); onTimeout?.(); },
    native: null as null | { readStorageRow(key: string): Promise<string | null> },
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
      multiRemove: async (keys: string[]) => { for (const key of keys) entries.delete(key); },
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
      get name() { return this.uri.split('/').pop()!; }
      get parentDirectory() { return new fixture.Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
      moveSync(target: { uri: string }) { files.set(target.uri, files.get(this.uri)!); texts.set(target.uri, texts.get(this.uri) ?? ''); files.delete(this.uri); texts.delete(this.uri); }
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
    '../../../../packages/core/client/smart-plan.js': smartPlan,
    expo: { requireOptionalNativeModule: () => ({
      isUnmeteredWifi: () => transport === 'WIFI' && !metered,
      readStorageRow: (key: string) => fixture.native ? fixture.native.readStorageRow(key) : Promise.reject(new Error('No native reader')),
    }) },
    'expo-network': {
      addNetworkStateListener(listener: typeof onNetworkChange) {
        onNetworkChange = listener;
        return { remove() { onNetworkChange = undefined; } };
      },
    },
    'react-native': { Platform: { OS: 'android' } },
    '@react-native-async-storage/async-storage': fixture.storage,
    'expo-file-system': fixture,
    'expo/fetch': { fetch: (...args: Parameters<typeof fixture.fetch>) => fixture.fetch(...args) },
    '../../../../packages/core/client/offline-rules.js': offlineRules,
    './offline-storage': offlineStorage,
    './storage': { recoveryScope: offlineStorage.recoveryScope, progressRecovery: { snapshot: async (_: string, _items: unknown, progress: unknown) => ({ progress }) } },
    './offline-notifications': {
      holdService() {
        const token = Symbol();
        holds.add(token);
        return () => holds.delete(token);
      },
      watchServiceTimeout(listener: () => void) { onTimeout = listener; },
      offlineNotice: () => ({ preparing() {}, progress() {}, done() {}, failed() {}, dismiss() {} }),
    },
    './server': {
      ...client,
      request: (_: string, path: string, init: { signal?: AbortSignal; beforeFetch?: () => void }) => { init.beforeFetch?.(); return fixture.request(path, init); },
      inspect: async (_: string, _id: string, _signal?: AbortSignal, _ms?: number, beforeFetch?: () => void) => { beforeFetch?.(); return fixture.info; },
    },
  };
  const load = <T>(code: string) => {
    const context = { exports: {}, require: (name: string) => { assert.ok(modules[name], name); return modules[name]; },
      setTimeout, clearTimeout, AbortController, URLSearchParams, Date, Error, Uint8Array,
    };
    vm.runInNewContext(code, context);
    return context.exports as T;
  };
  modules['./offline-network'] = load<typeof import('./offline-network.ts')>(networkCode);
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
  let onTimeout: () => void = () => {};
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
      addListener(event: string, callback: () => void) {
        assert.equal(event, 'onServiceTimeout');
        onTimeout = callback;
      },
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
    timeout() { onTimeout(); },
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

test('a native service timeout invalidates old holds and waits for activation before restarting', () => {
  const { holdService, offlineNotice, watchServiceTimeout, starts, timeout, activate, fixture } = notificationFixture();
  fixture.canStart = true;
  const releaseOld = holdService(), notice = offlineNotice('one', 'One');
  notice.preparing(null);
  let timeouts = 0;
  watchServiceTimeout(() => { timeouts++; });
  timeout();
  assert.equal(timeouts, 1);
  notice.preparing(0.5);
  assert.deepEqual(starts, ['Saving offline', 'Saving One']);
  activate();
  assert.deepEqual(starts, ['Saving offline', 'Saving One', 'Saving One']);
  const releaseNew = holdService();
  notice.dismiss();
  releaseOld();
  assert.equal(fixture.hides, 0);
  releaseNew();
  assert.equal(fixture.hides, 1);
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

test('Wi-Fi only releases the service while blocked and keeps manual pauses after reconnect', async () => {
  const { offline, fixture, records } = setup();
  const requests: AbortSignal[] = [];
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => {
    requests.push(signal!);
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  await offline.setWifiOnly(base, user, true);
  await offline.saveOfflineBatch(base, user, items('one', 'two', 'three', 'four'), nameOf);
  await until(() => requests.length === 2);
  fixture.network('CELLULAR');
  await until(() => offline.waitingForWifi(base, user) && offline.activeDownloads(base, user).length === 0);
  assert.ok(requests.every(signal => signal.aborted));
  assert.equal(fixture.holds, 0);
  assert.deepEqual((await records()).map(record => record.state), ['preparing', 'preparing', 'queued', 'queued']);
  await offline.pauseOffline(base, user, 'three');
  fixture.network('WIFI', true);
  await offline.resumeInterrupted(base, user);
  assert.equal(requests.length, 2);
  assert.equal(offline.waitingForWifi(base, user), true);

  fixture.request = async () => prepared;
  fixture.network('WIFI');
  await until(async () => (await records()).filter(record => record.complete).length === 3 && !fixture.holds);
  assert.equal((await records()).find(record => record.id === 'three')?.paused, true);
  assert.equal(offline.waitingForWifi(base, user), false);
});

test('a VPN over cellular blocks a save and a VPN over unmetered Wi-Fi resumes it', async () => {
  const { offline, fixture, records } = setup();
  fixture.network('VPN', false, true, 'CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(offline.waitingForWifi(base, user), true);
  assert.equal(fixture.holds, 0);
  assert.equal(offline.activeDownloads(base, user).length, 0);
  fixture.network('VPN', false, true, 'WIFI');
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);
});

test('foreground resume rechecks Wi-Fi after the last blocked save is paused or removed', async () => {
  const { offline, fixture, records } = setup();
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  const [item] = items('one');
  await offline.saveOffline(base, user, item, 'One');
  await offline.pauseOffline(base, user, item.id);
  assert.equal(offline.waitingForWifi(base, user), false);
  await offline.saveOffline(base, user, item, 'One');
  await offline.removeOffline(base, user, item.id);
  assert.equal(offline.waitingForWifi(base, user), false);
  await offline.saveOffline(base, user, item, 'One');
  fixture.network('WIFI', false, false);
  await offline.resumeInterrupted(base, user);
  await until(async () => (await records())[0]?.complete === true);
});

test('the queue reacquires its hold on activation after a native timeout', async () => {
  const { offline, fixture } = setup();
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  await offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(fixture.holds, 1);
  fixture.timeout();
  assert.equal(fixture.holds, 0);
  await offline.resumeInterrupted(base, user);
  assert.equal(fixture.holds, 1);
  await offline.removeOffline(base, user, 'one');
});

test('an interrupted Wi-Fi-only save waits after a relaunch and disabling the setting resumes it', async () => {
  const first = setup();
  first.fixture.network('NONE');
  await first.offline.setWifiOnly(base, user, true);
  await first.offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(first.offline.activeDownloads(base, user).length, 0);
  const next = setup(new Map(first.entries));
  next.fixture.network('CELLULAR');
  assert.equal(await next.offline.loadWifiOnly(base, user), true);
  await next.offline.resumeInterrupted(base, user, { online: false });
  assert.equal(next.offline.waitingForWifi(base, user), true);
  assert.equal(next.offline.activeDownloads(base, user).length, 0);
  await next.offline.setWifiOnly(base, user, false);
  await until(async () => (await next.records())[0]?.complete === true);
  assert.equal(next.offline.waitingForWifi(base, user), false);
});

test('a transfer checks metering before sending more requests even before the network event arrives', async () => {
  const { offline, fixture, records } = setup();
  let transfers = 0;
  fixture.fetch = async () => { transfers++; return media(); };
  fixture.request = async () => {
    fixture.network('WIFI', true, false);
    return prepared;
  };
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => offline.waitingForWifi(base, user) && offline.activeDownloads(base, user).length === 0);
  assert.equal(transfers, 0);
  fixture.request = async () => prepared;
  fixture.network('WIFI');
  await until(async () => (await records())[0]?.complete === true);
  assert.equal(transfers, 1);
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

test('manual saves remove smart ownership from active and Wi-Fi-blocked Android saves', async () => {
  const { offline, fixture, records } = setup();
  const [one, two] = items('one', 'two');
  const batch = { id: 'smart:show', label: 'Show' };
  const { promise, resolve } = Promise.withResolvers<typeof prepared>();
  fixture.request = () => promise;
  await offline.setWifiOnly(base, user, true);
  await offline.saveOfflineBatch(base, user, [one], nameOf, { batch });
  const job = offline.activeDownloads(base, user)[0];
  await offline.saveOffline(base, user, one, 'One');
  assert.equal(offline.activeDownloads(base, user)[0], job);
  resolve(prepared);
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);

  fixture.network('CELLULAR');
  await offline.saveOfflineBatch(base, user, [two], nameOf, { batch });
  await offline.saveOffline(base, user, two, 'Two');
  assert.ok((await records()).every(record => record.batch === undefined && record.batchLabel === undefined));
  fixture.network('WIFI');
  await until(async () => (await records()).every(record => record.complete));
  await offline.removeOffline(base, user, one.id, { smartOnly: true });
  await offline.removeOffline(base, user, two.id, { smartOnly: true });
  assert.equal((await records()).length, 2);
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
  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual(plain(saved.info.embedded.map(track => track.index)), [1]);
  assert.equal(await offline.savedCaption(saved, 1), 'WEBVTT');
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
  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual(plain(saved.info.embedded.map(track => track.index)), [1]);
  assert.equal(await offline.savedCaption(saved, 1), 'WEBVTT');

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

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

test('each caption and the full track info are kept in files beside the video, and the row keeps only what 0.8.0 plays', async () => {
  const { offline, fixture, entries, files, texts } = setup();
  fixture.info.embedded = [{ index: 1, text: true }, { index: 2, text: true }];
  Object.assign(fixture.info, { chapters: [{ start: 0, title: 'Opening' }] });
  fixture.fetch = async url => url.endsWith('/subtitles/e1') ? new Response('WEBVTT one') : url.endsWith('/subtitles/e2') ? new Response('WEBVTT two') : media();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  const [raw] = entries.values(), row = JSON.parse(raw);
  assert.ok(!raw.includes('WEBVTT') && !raw.includes('Opening'));
  assert.deepEqual([row.complete, row.text, row.info.embedded, row.info.uploaded, row.info.duration], [true, {}, [], [], 5]);

  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual(plain(saved.info.chapters), [{ start: 0, title: 'Opening' }]);
  assert.deepEqual(plain(saved.info.embedded.map(track => track.index)), [1, 2]);
  assert.deepEqual({ ...saved.text }, {});
  assert.equal(await offline.savedCaption(saved, 2), 'WEBVTT two');
  assert.equal(texts.get(saved.uri + '.caption-1.vtt'), 'WEBVTT one');
  assert.ok(![...files.keys()].some(uri => uri.endsWith('.tmp')));
});

test('a 0.8.0 save with inline captions moves them to files and gets a small row, and keeps playing its captions', async () => {
  const { offline, fixture, entries, files } = setup();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  const [key] = entries.keys(), row = JSON.parse(entries.get(key)!);
  for (const uri of [...files.keys()]) if (uri !== row.uri) files.delete(uri);
  // The row as 0.8.0 wrote it: the full info and every caption inline, nothing beside the video.
  entries.set(key, JSON.stringify({ ...row, sidecar: undefined, text: { 1: 'WEBVTT old' },
    info: { ...row.info, embedded: [{ index: 1, text: true }], chapters: [{ start: 5, title: 'Intro' }] } }));
  assert.equal(await offline.savedCaption((await offline.savedTitle(base, user, 'one'))!, 1), 'WEBVTT old');

  await offline.resumeInterrupted(base, user);
  const small = JSON.parse(entries.get(key)!);
  assert.deepEqual([small.sidecar, small.text, small.info.embedded, small.info.chapters], [true, {}, [], undefined]);
  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.equal(await offline.savedCaption(saved, 1), 'WEBVTT old');
  assert.deepEqual(plain(saved.info.chapters), [{ start: 5, title: 'Intro' }]);
  assert.ok(files.has(row.uri));
});

/** Two saved titles, then the first row grown past Android's 2 MB CursorWindow, as 0.8.0 could leave it. */
async function oversizedRow() {
  const context = setup(), { offline, fixture, entries, records } = context;
  await offline.saveOfflineBatch(base, user, items('big', 'small'), nameOf);
  await until(async () => (await records()).filter(record => record.complete).length === 2 && !fixture.holds);
  const key = [...entries.keys()].find(entry => entry.endsWith('big'))!, video: string = JSON.parse(entries.get(key)!).uri;
  entries.set(key, JSON.stringify({ ...JSON.parse(entries.get(key)!), sidecar: undefined, text: { 1: 'x'.repeat(2.5 * 1024 * 1024) } }));
  const tooBig = (entry: string) => (entries.get(entry)?.length ?? 0) > 2 * 1024 * 1024;
  const refuse = () => new Error('Row too big to fit into CursorWindow requiredPos=0, totalRows=1');
  fixture.storage.multiGet = async keys => { if (keys.some(tooBig)) throw refuse(); return keys.map(entry => [entry, entries.get(entry)]); };
  fixture.storage.getItem = async entry => { if (tooBig(entry)) throw refuse(); return entries.get(entry) ?? null; };
  return { ...context, key, video };
}

test('a row too big for Android to read hides no other save, stays listed with its video, and resuming rebuilds it from that file', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  const listed = await records(), broken = listed.find(record => record.id === 'big')!;
  assert.ok(await offline.savedTitle(base, user, 'small'));
  assert.deepEqual([broken.paused, broken.complete, broken.uri, broken.size], [true, false, video, 3]);
  assert.match(broken.error!, /could not be read/);
  assert.equal(offline.savedBytes(broken), 3);
  assert.equal(await offline.savedTitle(base, user, 'big'), undefined);

  await offline.saveOffline(base, user, items('next')[0], 'Next');
  await until(async () => (await records()).find(record => record.id === 'next')?.complete === true);

  let ranges = 0;
  fixture.fetch = async () => { ranges++; return media(); };
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  await until(async () => (await records()).find(record => record.id === 'big')?.complete === true);
  assert.equal(ranges, 0); // Nothing downloaded again: the video on disk is reused as it is.
  assert.ok(files.has(video) && entries.get(key)!.length < 4096);
  assert.equal((await offline.savedTitle(base, user, 'big'))?.uri, video);
});

test('a row that cannot be read is never rebuilt over a changed server copy, and only Remove deletes its video', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  fixture.request = async () => ({ ...prepared, version: 'b'.repeat(64) });
  const original = entries.get(key);
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  await until(async () => /can’t be checked/.test((await records()).find(record => record.id === 'big')?.error ?? ''));
  const [stopped] = (await records()).filter(record => record.id === 'big');
  assert.deepEqual([stopped.paused, stopped.uri, files.get(video)], [true, video, 3]);
  assert.doesNotMatch(stopped.error!, /Remove/);
  assert.equal(entries.get(key), original); // The real row is never replaced by the placeholder.
  assert.ok(![...files.keys()].some(uri => uri.includes('b'.repeat(64))));
  await offline.resumeInterrupted(base, user);
  assert.equal(offline.activeDownloads(base, user).length, 0);

  await offline.removeOffline(base, user, 'big');
  assert.ok(!files.has(video) && !entries.has(key));
  assert.ok(await offline.savedTitle(base, user, 'small'));
});

test('an oversized row read by the native reader keeps its choice and size, and its captions move to files', async () => {
  const { offline, fixture, entries, records, key } = await oversizedRow();
  const choice = { audio: 2, burn: null, quality: '720p' };
  entries.set(key, JSON.stringify({ ...JSON.parse(entries.get(key)!), choice, text: { 1: 'WEBVTT ' + 'x'.repeat(2.5 * 1024 * 1024) } }));
  let reads = 0;
  fixture.native = { readStorageRow: async entry => { reads++; return entries.get(entry) ?? null; } };
  let prepares = 0;
  fixture.request = async () => { prepares++; return prepared; };
  const listed = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([listed.complete, listed.repair, listed.error, plain(listed.choice)], [true, undefined, undefined, choice]);

  await offline.resumeInterrupted(base, user);
  const small = JSON.parse(entries.get(key)!);
  assert.ok(entries.get(key)!.length < 4096 && reads > 0 && prepares === 0);
  assert.deepEqual([small.sidecar, small.complete, small.size, small.choice], [true, true, 3, choice]);
  const saved = (await offline.savedTitle(base, user, 'big'))!;
  assert.match(await offline.savedCaption(saved, 1), /^WEBVTT x/);
});

test('an unreadable row stays untouched when its rebuild fails, is paused or its server copy is missing', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  const original = entries.get(key);
  await offline.pauseOffline(base, user, 'big');
  fixture.request = async () => { throw Object.assign(new Error('Sign in again'), { status: 401 }); };
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  await until(async () => /Sign in again/.test((await records()).find(record => record.id === 'big')?.error ?? ''));
  assert.equal(entries.get(key), original);

  // A larger leftover from an older version is listed, but the rebuild uses the server version's file and deletes neither.
  const older = video.replace(/-a+\.mp4$/, '-' + 'c'.repeat(64) + '.mp4');
  files.set(older, 7);
  fixture.request = async () => prepared;
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  await until(async () => (await records()).find(record => record.id === 'big')?.complete === true);
  assert.deepEqual([files.get(video), files.get(older), (await offline.savedTitle(base, user, 'big'))?.uri], [3, 7, video]);
});

test('batching, pausing, resuming and cancelling a batch with an unreadable row never write over that row or delete its video', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  const original = entries.get(key);
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  await offline.saveOfflineBatch(base, user, items('big', 'other'), nameOf);
  await until(() => offline.activeDownloads(base, user).length === 2);
  const batch = (await records()).find(record => record.id === 'big')!.batch!;
  assert.ok(batch && entries.get(key) === original);

  await offline.pauseBatch(base, user, batch);
  const paused = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([paused.paused, paused.batch, entries.get(key) === original], [true, batch, true]);
  assert.match(paused.error!, /could not be read/);

  await offline.resumeBatch(base, user, batch);
  await until(() => offline.activeDownloads(base, user).length === 2);
  assert.equal(entries.get(key), original);

  await offline.cancelBatch(base, user, batch);
  const kept = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([entries.get(key) === original, files.get(video), kept.paused, kept.batch], [true, 3, true, undefined]);
  assert.ok(!(await records()).some(record => record.id === 'other'));
  assert.ok(await offline.savedTitle(base, user, 'small'));
});

test('a rebuild of an unreadable row waits for Wi-Fi without writing over that row, then rebuilds from the video on disk', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  const original = entries.get(key);
  let prepares = 0, ranges = 0;
  fixture.request = async () => { prepares++; return prepared; };
  fixture.fetch = async () => { ranges++; return media(); };
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  assert.deepEqual([offline.waitingForWifi(base, user), offline.activeDownloads(base, user).length, prepares, fixture.holds], [true, 0, 0, 0]);
  assert.equal(entries.get(key), original);
  const waiting = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([waiting.paused, waiting.repair, files.get(video)], [false, true, 3]);

  fixture.network('WIFI');
  await until(async () => (await records()).find(record => record.id === 'big')?.complete === true && !fixture.holds);
  assert.equal(ranges, 0);
  assert.ok(entries.get(key)!.length < 4096);
  assert.equal((await offline.savedTitle(base, user, 'big'))?.uri, video);
});

test('removing watched smart saves never removes an unreadable save or its video', async () => {
  const context = setup(), { offline, fixture, entries, files, records } = context;
  await offline.saveOfflineBatch(base, user, items('big', 'small'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await records()).filter(record => record.complete).length === 2 && !fixture.holds);
  const key = [...entries.keys()].find(entry => entry.endsWith('big'))!, row = JSON.parse(entries.get(key)!);
  entries.set(key, JSON.stringify({ ...row, sidecar: undefined, text: { 1: 'x'.repeat(2.5 * 1024 * 1024) } }));
  const original = entries.get(key);
  const refuse = (entry: string) => (entries.get(entry)?.length ?? 0) > 2 * 1024 * 1024;
  fixture.storage.multiGet = async keys => { if (keys.some(refuse)) throw new Error('Row too big to fit into CursorWindow'); return keys.map(entry => [entry, entries.get(entry)]); };
  fixture.storage.getItem = async entry => { if (refuse(entry)) throw new Error('Row too big to fit into CursorWindow'); return entries.get(entry) ?? null; };

  await offline.removeOffline(base, user, 'big', { smartOnly: true });
  await offline.removeOffline(base, user, 'small', { smartOnly: true });
  assert.deepEqual([entries.get(key) === original, files.get(row.uri)], [true, 3]);
  assert.equal((await records()).map(record => `${record.id}:${record.placeholder}`).join(), 'big:true');
});

test('cancelling a Wi-Fi-blocked batch keeps an unreadable save paused outside the batch and deletes only the other titles', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  const original = entries.get(key);
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOfflineBatch(base, user, items('big', 'other'), nameOf);
  assert.equal(offline.waitingForWifi(base, user), true);
  const batch = (await records()).find(record => record.id === 'big')!.batch!;
  assert.ok(batch);

  await offline.cancelBatch(base, user, batch);
  const kept = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([entries.get(key) === original, files.get(video), kept.paused, kept.batch, kept.placeholder], [true, 3, true, undefined, true]);
  assert.ok(!(await records()).some(record => record.id === 'other'));
  assert.deepEqual([offline.waitingForWifi(base, user), fixture.holds], [false, 0]);
  fixture.network('WIFI');
  await setImmediate();
  assert.equal(offline.activeDownloads(base, user).length, 0);
});

const hangingFetch = async (_: string, init: RequestInit) => new Promise<Response>((_, reject) => {
  init.signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
});

test('cancelling a batch while a rebuild is fetching keeps the video it is rebuilt from', async () => {
  const { offline, fixture, entries, files, records, key, video } = await oversizedRow();
  files.set(video, 2); // Shorter than the server copy, so the rebuild has pieces left to fetch after its info is written.
  fixture.fetch = hangingFetch;
  await offline.saveOfflineBatch(base, user, items('big', 'other'), nameOf);
  await until(() => JSON.parse(entries.get(key) ?? '{}').sidecar === true);
  const batch = (await records()).find(record => record.id === 'big')!.batch!;
  assert.equal(JSON.parse(entries.get(key)!).repair, true);

  await offline.cancelBatch(base, user, batch);
  const kept = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([files.has(video), kept.paused, kept.batch], [true, true, undefined]);
  assert.ok(!(await records()).some(record => record.id === 'other'));
});

test('cancelling a batch deletes only partial files it created, never a video saved before the batch took it over', async () => {
  const { offline, fixture, files, records } = setup();
  fixture.fetch = hangingFetch;
  await offline.saveOffline(base, user, items('older')[0], 'Older');
  await until(async () => !!(await records())[0]?.uri && offline.activeDownloads(base, user).length === 1);
  await offline.pauseOffline(base, user, 'older');
  const older = (await records())[0].uri!;
  files.set(older, 2);

  await offline.saveOfflineBatch(base, user, items('older', 'fresh'), nameOf);
  await until(async () => (await records()).every(record => record.uri) && offline.activeDownloads(base, user).length === 2);
  const listed = await records(), fresh = listed.find(record => record.id === 'fresh')!.uri!;
  await offline.cancelBatch(base, user, listed[0].batch!);
  assert.deepEqual([files.has(older), files.has(fresh)], [true, false]);
  assert.deepEqual((await records()).map(record => [record.id, record.paused, record.batch]), [['older', true, undefined]]);
});

test('a row the native reader recovers keeps a manual save made while it was unreadable, so smart cleanup leaves it', async () => {
  const context = setup(), { offline, fixture, entries, files, records } = context;
  await offline.saveOfflineBatch(base, user, items('big', 'small'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await records()).filter(record => record.complete).length === 2 && !fixture.holds);
  const key = [...entries.keys()].find(entry => entry.endsWith('big'))!, row = JSON.parse(entries.get(key)!);
  entries.set(key, JSON.stringify({ ...row, sidecar: undefined, text: { 1: 'x'.repeat(2.5 * 1024 * 1024) } }));
  const refuse = (entry: string) => (entries.get(entry)?.length ?? 0) > 2 * 1024 * 1024;
  fixture.storage.multiGet = async keys => { if (keys.some(refuse)) throw new Error('Row too big to fit into CursorWindow'); return keys.map(entry => [entry, entries.get(entry)]); };
  fixture.storage.getItem = async entry => { if (refuse(entry)) throw new Error('Row too big to fit into CursorWindow'); return entries.get(entry) ?? null; };
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => { signal!.addEventListener('abort', () => reject(new Error('Cancelled.'))); });

  // The native reader fails at first, so the manual Save and pause land on the in-memory placeholder.
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  await offline.pauseOffline(base, user, 'big');
  fixture.native = { readStorageRow: async entry => entries.get(entry) ?? null };
  const recovered = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([recovered.complete, recovered.batch, recovered.placeholder], [true, undefined, undefined]);
  await offline.removeOffline(base, user, 'big', { smartOnly: true });
  assert.equal(files.get(row.uri), 3);
  assert.ok((await records()).some(record => record.id === 'big'));
});

test('an unfinished oversized row is slimmed once, so it is not read natively on every refresh', async () => {
  const { offline, fixture, entries, records, key } = await oversizedRow();
  entries.set(key, JSON.stringify({ ...JSON.parse(entries.get(key)!), complete: false, paused: true, have: 1 }));
  let reads = 0;
  fixture.native = { readStorageRow: async entry => { reads++; return entries.get(entry) ?? null; } };
  await offline.resumeInterrupted(base, user);
  const small = JSON.parse(entries.get(key)!);
  assert.ok(entries.get(key)!.length < 4096);
  assert.deepEqual([small.complete, small.paused, small.have, small.sidecar], [false, true, 1, true]);
  const before = reads;
  await records();
  assert.equal(reads, before);
});

test('a storage error other than an oversized row is not mistaken for one', async () => {
  const { offline, fixture } = await oversizedRow();
  fixture.storage.getItem = async () => { throw new Error('disk I/O error (code 10)'); };
  await assert.rejects(offline.savedTitle(base, user, 'big'), /disk I\/O/);
  await assert.rejects(offline.removeOffline(base, user, 'big'), /disk I\/O/);
});

test('a kill during an overwrite leaves only the temporary file, which is still read', async () => {
  const { offline, fixture, files, texts } = setup();
  fixture.info.embedded = [{ index: 1, text: true }];
  Object.assign(fixture.info, { chapters: [{ start: 0, title: 'Opening' }] });
  fixture.fetch = async url => url.endsWith('/subtitles/e1') ? new Response('WEBVTT') : media();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  const { uri } = (await offline.savedTitle(base, user, 'one'))!;
  for (const name of [uri + '.info.json', uri + '.caption-1.vtt']) {
    files.set(name + '.tmp', 1); texts.set(name + '.tmp', texts.get(name)!); files.delete(name); texts.delete(name);
  }
  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual(plain(saved.info.chapters), [{ start: 0, title: 'Opening' }]);
  assert.equal(await offline.savedCaption(saved, 1), 'WEBVTT');
  texts.set(uri + '.info.json.tmp', '{"duration":5,"aud');
  assert.equal((await offline.savedTitle(base, user, 'one'))!.info.chapters, undefined);
});

/** A save as an ec50858 build wrote it: full info in the row, no sidecar flag, every caption in `<video>.captions.json`. */
async function ec50858Save() {
  const context = setup(), { offline, fixture, entries, files, texts } = context;
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  const [key] = entries.keys(), row = JSON.parse(entries.get(key)!);
  for (const uri of [...files.keys()]) if (uri !== row.uri) { files.delete(uri); texts.delete(uri); }
  entries.set(key, JSON.stringify({ ...row, sidecar: undefined, text: {}, info: { ...row.info, embedded: [{ index: 1, text: true }], uploaded: [{ id: 4 }] } }));
  files.set(row.uri + '.captions.json', 1);
  texts.set(row.uri + '.captions.json', JSON.stringify({ 1: 'WEBVTT one', 10004: 'WEBVTT upload' }));
  return { ...context, key, row };
}

test('an ec50858 save has its captions file split into one file per track', async () => {
  const { offline, entries, files, key, row } = await ec50858Save();
  await offline.resumeInterrupted(base, user);
  assert.equal(JSON.parse(entries.get(key)!).sidecar, true);
  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual([await offline.savedCaption(saved, 1), await offline.savedCaption(saved, 10004)], ['WEBVTT one', 'WEBVTT upload']);
  assert.ok(files.has(row.uri + '.captions.json'));
});

test('a legacy row is slimmed only after its files read back as written', async () => {
  const { offline, fixture, entries, key } = await ec50858Save();
  const text = fixture.File.prototype.text;
  fixture.File.prototype.text = async function (this: { uri: string }) { return this.uri.endsWith('.vtt') ? '' : text.call(this); };
  await offline.resumeInterrupted(base, user);
  assert.equal(JSON.parse(entries.get(key)!).sidecar, undefined);
  fixture.File.prototype.text = text;
  await offline.resumeInterrupted(base, user);
  assert.equal(JSON.parse(entries.get(key)!).sidecar, true);
});

test('a half-written or foreign info file only loses captions, and temporary files go with the save', async () => {
  const { offline, fixture, files, texts } = setup();
  fixture.info.embedded = [{ index: 1, text: true }];
  fixture.fetch = async url => url.endsWith('/subtitles/e1') ? new Response('WEBVTT') : media();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  const { uri } = (await offline.savedTitle(base, user, 'one'))!;
  for (const broken of ['{"duration":5,"audio":[{"ind', '{"captions":"x"}', '[]', 'null', '']) {
    texts.set(uri + '.info.json', broken);
    const saved = (await offline.savedTitle(base, user, 'one'))!;
    assert.deepEqual([saved.info.duration, saved.info.embedded.length], [5, 0]);
  }
  const other = uri.replace(/\.mp4$/, '-other.mp4');
  for (const name of [uri + '.info.json.tmp', uri + '.caption-1.vtt.tmp', other]) files.set(name, 1);
  await offline.removeOffline(base, user, 'one');
  assert.deepEqual([...files.keys()], [other]);
});

test('a failure whose record cannot be written waits for the retry delay instead of restarting at once', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const { offline, fixture, entries } = setup();
  let writes = 0;
  // Queuing the save still writes; every write once it runs fails.
  fixture.storage.multiSet = async pairs => {
    if (pairs.some(([, value]) => JSON.parse(value).state !== 'queued')) { writes++; throw new Error('database or disk is full (code 13 SQLITE_FULL)'); }
    for (const [key, value] of pairs) entries.set(key, value);
  };
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => writes === 2);
  for (let turn = 0; turn < 20; turn++) await setImmediate();
  assert.equal(writes, 2);
  assert.equal(fixture.holds, 1);
  t.mock.timers.tick(30000);
  await until(() => writes === 4);
});

test('a stored retry time that has passed does not cut short the wait after a write fails, until the save is resumed', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const key = offlineStorage.offlineMediaPrefix(offlineStorage.offlineAccount(base, user)) + 'one';
  const entries = new Map([[key, JSON.stringify({ id: 'one', title: 'One', size: 0, have: 0, complete: false, retryAt: 1000 })]]);
  const { offline, fixture } = setup(entries);
  let writes = 0;
  // Queuing the save still writes; every write once it runs fails.
  fixture.storage.multiSet = async pairs => {
    if (pairs.some(([, value]) => JSON.parse(value).state !== 'queued')) { writes++; throw new Error('database or disk is full (code 13 SQLITE_FULL)'); }
    for (const [key, value] of pairs) entries.set(key, value);
  };
  await offline.resumeInterrupted(base, user);
  await until(() => writes === 2);
  for (let turn = 0; turn < 20; turn++) await setImmediate();
  assert.equal(writes, 2);
  t.mock.timers.tick(30000);
  await until(() => writes === 4);
  for (let turn = 0; turn < 20; turn++) await setImmediate();
  assert.equal(writes, 4);
  await offline.saveOffline(base, user, items('one')[0], 'One'); // An explicit resume starts at once.
  await until(() => writes === 6);
});

test('a resume needs room only for what is missing past the partial tail, plus room for its captions', async () => {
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

  const resume = (embedded: { index: number; text: boolean }[]) => {
    const next = setup(new Map(first.entries), new Map(first.files), new Map(first.texts));
    Object.assign(next.fixture, { free: 1, request: async () => ({ ...prepared, size }) });
    next.fixture.info.embedded = embedded;
    next.fixture.fetch = async url => url.includes('/subtitles/') ? new Response('WEBVTT')
      : new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': `bytes ${piece}-${size - 1}/${size}` } });
    return next;
  };
  const withCaption = resume([{ index: 1, text: true }]);
  await withCaption.offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => /Not enough storage/.test((await withCaption.records())[0]?.error ?? ''));
  assert.equal(withCaption.files.get(paused.uri!), piece + 2);

  const plainResume = resume([]);
  await plainResume.offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await plainResume.records())[0]?.complete === true);
  assert.equal((await plainResume.offline.savedTitle(base, user, 'one'))?.size, size);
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

test('a storage error while reconnecting to Wi-Fi is retried instead of leaving the queue waiting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { offline, fixture, records } = setup();
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(offline.waitingForWifi(base, user), true);
  const { getAllKeys } = fixture.storage;
  let failures = 0;
  fixture.storage.getAllKeys = async () => { failures++; throw new Error('database is locked'); };
  fixture.network('WIFI');
  await until(() => failures === 1);
  for (let turn = 0; turn < 10; turn++) await setImmediate();
  assert.deepEqual([failures, offline.waitingForWifi(base, user)], [1, true]);

  fixture.storage.getAllKeys = getAllKeys;
  t.mock.timers.tick(5000);
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);
  assert.equal(offline.waitingForWifi(base, user), false);
});

test('a smart save whose prepared size would pass the storage cap waits as capped without fetching, and saves once there is room', async () => {
  const { offline, fixture, entries, records } = setup();
  const settings = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user));
  entries.set(settings, JSON.stringify({ rules: {}, capBytes: 5 }));
  await offline.saveOffline(base, user, items('manual')[0], 'Manual');
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);
  let ranges = 0;
  fixture.fetch = async () => { ranges++; return media(); };
  const batch = { id: 'smart:show', label: 'Show' };
  await offline.saveOfflineBatch(base, user, items('next'), nameOf, { batch });
  await until(async () => (await records()).find(record => record.id === 'next')?.capped === true && !fixture.holds);
  const capped = (await records()).find(record => record.id === 'next')!;
  assert.deepEqual([capped.paused, capped.complete, capped.size, capped.uri, ranges], [true, false, 3, undefined, 0]);
  assert.match(capped.error!, /storage cap/);

  entries.set(settings, JSON.stringify({ rules: {}, capBytes: 10 }));
  await offline.saveOfflineBatch(base, user, items('next'), nameOf, { batch });
  await until(async () => (await records()).find(record => record.id === 'next')?.complete === true);
  assert.equal((await records()).find(record => record.id === 'next')!.capped, undefined);
});
