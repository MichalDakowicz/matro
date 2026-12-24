import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import * as smartPlan from '../../../../packages/core/client/smart-plan.js';
import { offlineRows } from '../../../../packages/core/client/offline-rows.js';
import * as client from '../../../../packages/core/client/server.ts';
import * as library from '../../../../packages/core/client/library.ts';
import { subtitleTracks } from '../../../../packages/core/client/library.ts';
import { attachSubtitle, detachSubtitle, reconcileSubtitle } from './offline-subtitles.ts';
import * as subtitleIndex from '../../../../packages/core/client/subtitle-index.js';
import * as trackPreferences from '../../../../packages/core/client/track-preferences.js';
import * as subtitleVtt from '../../../../packages/core/client/subtitle-vtt.js';
import * as offlineSubtitles from './offline-subtitles.ts';
import * as subtitleQueueModule from './subtitle-queue.ts';
import * as pendingWrites from './pending-writes.ts';
import * as names from './names.ts';
import * as playbackStatus from '../../../../packages/core/client/playback-status.js';
const { sidecarSubtitleIndex, uploadSubtitleIndex } = subtitleIndex;
import * as offlineStorage from './offline-storage.ts';
import * as offlineView from './offline-view.ts';
import * as offlineRules from '../../../../packages/core/client/offline-rules.js';
import * as quality from '../../../../packages/core/client/quality.js';
import * as recovery from '../../../../packages/core/client/recovery.ts';
import * as serverHistory from './server-history.ts';
import * as streamChoice from './stream-choice.ts';

const ts = createRequire(import.meta.url)('typescript');
const transpile = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const offlineCode = transpile('./offline.ts'), bufferCode = transpile('../player/diskBuffer.ts');
const notificationsCode = transpile('./offline-notifications.ts');
const networkCode = transpile('./offline-network.ts');
const storageCode = transpile('./storage.ts');
const smartCode = transpile('./smart-offline.ts');
const serverCode = transpile('./server.ts'), uploadsCode = transpile('./subtitle-uploads.ts');

const base = 'http://test.invalid', user = { id: 1, username: 'viewer', role: 'viewer' };
const prepared = { state: 'ready', version: 'a'.repeat(64), size: 3, type: 'video/mp4', sourceRevision: '300:1234:2' };
const media = () => new Response(new Uint8Array(3), { status: 206, headers: { 'content-range': 'bytes 0-2/3' } });
const items = (...ids: string[]) => ids.map(id => ({ id, title: id, kind: 'show', groupId: 'show', group: 'Show', season: 1, episode: 1, format: 'MP4' }));
const nameOf = (item: { title: string }) => item.title;
const never = () => new Promise<never>(() => {});

function setup(entries = new Map<string, string>(), files = new Map<string, number>(), texts = new Map<string, string>(), { nativeWifiResume = true } = {}) {
  type NetworkState = { type: string; isConnected: boolean };
  let onNetworkChange: ((state: NetworkState) => void) | undefined;
  let networkState: NetworkState = { type: 'WIFI', isConnected: true }, transport = 'WIFI', metered = false;
  let onTimeout: (() => void) | undefined;
  const appStateListeners = new Set<(state: string) => void>();
  const AppState = {
    currentState: 'background',
    addEventListener(_event: string, listener: (state: string) => void) {
      appStateListeners.add(listener);
      return { remove() { appStateListeners.delete(listener); } };
    },
  };
  const holds = new Set<symbol>();
  const wifiWork: ('schedule' | 'cancel')[] = [];
  const fixture = {
    get holds() { return holds.size; }, free: Infinity, failWrite: false, maxFileSize: 0, dismiss: () => {},
    wifiWork,
    get wifiScheduled() { return wifiWork.at(-1) === 'schedule'; },
    setAppState(state: string) {
      AppState.currentState = state;
      for (const listener of [...appStateListeners]) listener(state);
    },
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
      constructor(dir: string | { uri: string }, name?: string) { this.uri = typeof dir === 'string' ? dir : dir.uri + '/' + encodeURI(name!); }
      get name() {
        const raw = this.uri.split('/').pop()!;
        try { return decodeURIComponent(raw); } catch { return raw; }
      }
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
  const nativeModule = {
    isUnmeteredWifi: () => transport === 'WIFI' && !metered,
    readStorageRow: (key: string) => fixture.native ? fixture.native.readStorageRow(key) : Promise.reject(new Error('No native reader')),
    ...(nativeWifiResume ? {
      scheduleWifiResume: () => { wifiWork.push('schedule'); },
      cancelWifiResume: () => { wifiWork.push('cancel'); },
    } : {}),
  };
  const modules: Record<string, unknown> = {
    '../../../../packages/core/client/smart-plan.js': smartPlan,
    '../../../../packages/core/client/quality.js': quality,
    '../../../../packages/core/client/recovery': recovery,
    './server-history': serverHistory,
    './stream-choice': streamChoice,
    expo: { requireOptionalNativeModule: () => nativeModule },
    'expo-network': {
      addNetworkStateListener(listener: typeof onNetworkChange) {
        onNetworkChange = listener;
        return { remove() { onNetworkChange = undefined; } };
      },
      getNetworkStateAsync: async () => networkState,
    },
    'react-native': { Platform: { OS: 'android' }, AppState },
    '@react-native-async-storage/async-storage': fixture.storage,
    'expo-file-system': fixture,
    'expo/fetch': { fetch: (...args: Parameters<typeof fixture.fetch>) => fixture.fetch(...args) },
    '../../../../packages/core/client/offline-rules.js': offlineRules,
    '../../../../packages/core/client/subtitle-index.js': subtitleIndex,
    '../../../../packages/core/client/track-preferences.js': trackPreferences,
    './offline-storage': offlineStorage,
    './offline-view': offlineView,
    './offline-notifications': {
      holdService() {
        const token = Symbol();
        holds.add(token);
        return () => holds.delete(token);
      },
      watchServiceTimeout(listener: () => void) { onTimeout = listener; },
      offlineNotice: () => ({ preparing() {}, progress() {}, done() {}, failed() {}, dismiss() { fixture.dismiss(); } }),
    },
    './server': {
      ...client,
      request: (_: string, path: string, init: { signal?: AbortSignal; beforeFetch?: () => void }) => { init.beforeFetch?.(); return fixture.request(path, init); },
      inspect: async (_: string, _id: string, _signal?: AbortSignal, _ms?: number, beforeFetch?: () => void) => { beforeFetch?.(); return fixture.info; },
    },
  };
  const load = <T>(code: string) => {
    const context = { exports: {}, require: (name: string) => { assert.ok(modules[name], name); return modules[name]; },
      setTimeout, clearTimeout, AbortController, URLSearchParams, Date, Error, Uint8Array, console,
    };
    vm.runInNewContext(code, context);
    return context.exports as T;
  };
  modules['./offline-network'] = load<typeof import('./offline-network.ts')>(networkCode);
  const storage = load<typeof import('./storage.ts')>(storageCode);
  modules['./storage'] = storage;
  const offline = load<typeof import('./offline.ts')>(offlineCode);
  const buffer = () => load<typeof import('../player/diskBuffer.ts')>(bufferCode);
  const records = () => offline.savedTitles(base, user);
  modules['./offline'] = offline;
  modules['../../../../packages/core/client/library'] = library;
  const smart = load<typeof import('./smart-offline.ts')>(smartCode);
  return { fixture, entries, files, texts, offline, storage, buffer, records, smart, modules, load };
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
    '../../../../packages/core/client/playback-status.js': playbackStatus,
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
  assert.equal((await offline.savedTitle(base, user, item.id))?.sourceRevision, prepared.sourceRevision);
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

/** Android refuses any row over its 2 MB CursorWindow, for one key or a batch read that includes it. */
function refuseOversized({ fixture, entries }: ReturnType<typeof setup>) {
  const tooBig = (entry: string) => (entries.get(entry)?.length ?? 0) > 2 * 1024 * 1024;
  const refuse = () => new Error('Row too big to fit into CursorWindow requiredPos=0, totalRows=1');
  fixture.storage.multiGet = async keys => { if (keys.some(tooBig)) throw refuse(); return keys.map(entry => [entry, entries.get(entry)]); };
  fixture.storage.getItem = async entry => { if (tooBig(entry)) throw refuse(); return entries.get(entry) ?? null; };
}
/** Two saved titles, then the first row grown past Android's 2 MB CursorWindow, as 0.8.0 could leave it. */
async function oversizedRow(batch?: { id: string; label: string }) {
  const context = setup(), { offline, fixture, entries, records } = context;
  await offline.saveOfflineBatch(base, user, items('big', 'small'), nameOf, { batch });
  await until(async () => (await records()).filter(record => record.complete).length === 2 && !fixture.holds);
  const key = [...entries.keys()].find(entry => entry.endsWith('big'))!, video: string = JSON.parse(entries.get(key)!).uri;
  entries.set(key, JSON.stringify({ ...JSON.parse(entries.get(key)!), sidecar: undefined, text: { 1: 'x'.repeat(2.5 * 1024 * 1024) } }));
  refuseOversized(context);
  return { ...context, key, video };
}
/** The unreadable row and every file of its title, byte for byte as the fixture holds them. */
const untouched = ({ entries, files, texts }: ReturnType<typeof setup>, key: string) =>
  JSON.stringify([entries.get(key), [...files].filter(([uri]) => uri.includes('/big-')), [...texts].filter(([uri]) => uri.includes('/big-'))]);

test('a row neither reader can read is listed read-only, and nothing but Remove changes its row or video', async () => {
  const context = await oversizedRow({ id: 'smart:show', label: 'Show' }), { offline, fixture, entries, files, texts, records, key, video } = context;
  const before = untouched(context, key);
  const broken = (await records()).find(record => record.id === 'big')!;
  assert.deepEqual([broken.unreadable, broken.complete, broken.paused, broken.uri, broken.batch], [true, false, true, undefined, undefined]);
  assert.equal(broken.error, 'This save can’t be read on this version. Its video is kept on the phone.');
  assert.equal(await offline.savedTitle(base, user, 'big'), undefined);
  assert.ok(await offline.savedTitle(base, user, 'small'));

  let prepares = 0;
  fixture.request = (_, { signal } = {}) => { prepares++; return new Promise((_, reject) => { signal!.addEventListener('abort', () => reject(new Error('Cancelled.'))); }); };
  // Manual Save and Resume all never start it.
  await offline.saveOffline(base, user, items('big')[0], 'Big');
  await offline.resumeInterrupted(base, user);
  assert.deepEqual([offline.activeDownloads(base, user).length, prepares, untouched(context, key)], [0, 0, before]);

  // A batch holding it starts only the other title, and Pause all, Resume all and Cancel batch leave it.
  await offline.saveOfflineBatch(base, user, items('big', 'other'), nameOf);
  await until(() => offline.activeDownloads(base, user).length === 1);
  const batch = (await records()).find(record => record.id === 'other')!.batch!;
  assert.equal((await records()).find(record => record.id === 'big')!.batch, undefined);
  await offline.pauseBatch(base, user, batch);
  assert.equal(untouched(context, key), before);
  await offline.resumeBatch(base, user, batch);
  await until(() => offline.activeDownloads(base, user).length === 1);
  assert.deepEqual(plain(offline.activeDownloads(base, user).map(job => job.id)), ['other']);
  await offline.cancelBatch(base, user, batch);
  assert.ok(!(await records()).some(record => record.id === 'other'));
  assert.equal(untouched(context, key), before);

  // Smart requeue and smart cleanup leave it, though its unreadable row came from a smart batch.
  await offline.saveOfflineBatch(base, user, items('big'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await offline.removeOffline(base, user, 'big', { smartOnly: true });
  await offline.pauseOffline(base, user, 'big');
  assert.deepEqual([offline.activeDownloads(base, user).length, untouched(context, key)], [0, before]);

  // After a restart it is still listed read-only and untouched.
  const restarted = setup(entries, files, texts);
  refuseOversized(restarted);
  restarted.fixture.request = fixture.request;
  await restarted.offline.resumeInterrupted(base, user);
  assert.equal((await restarted.records()).find(record => record.id === 'big')?.unreadable, true);
  assert.deepEqual([restarted.offline.activeDownloads(base, user).length, untouched(context, key)], [0, before]);

  // Remove deletes the row, its video and the files beside it, and nothing of the other save.
  await restarted.offline.removeOffline(base, user, 'big');
  assert.ok(!entries.has(key) && !files.has(video) && ![...files.keys()].some(uri => uri.includes('/big-')));
  assert.ok(await restarted.offline.savedTitle(base, user, 'small'));
});

test('Save on an unreadable row reports it skipped, and the row is a manual save once the native reader reads it', async () => {
  const { offline, entries, files, texts, video } = await oversizedRow({ id: 'smart:show', label: 'Show' });
  assert.deepEqual(plain(await offline.saveOfflineBatch(base, user, items('big', 'other'), nameOf)), ['big']);
  assert.deepEqual(plain(await offline.saveOfflineBatch(base, user, items('small'), nameOf)), []);

  const restarted = setup(entries, files, texts);
  refuseOversized(restarted);
  restarted.fixture.native = { readStorageRow: async entry => entries.get(entry) ?? null };
  const recovered = (await restarted.records()).find(record => record.id === 'big')!;
  assert.deepEqual([recovered.unreadable, recovered.complete, recovered.batch], [undefined, true, undefined]);
  // Watched cleanup removes only smart saves, so it keeps the video the user asked to save.
  await restarted.offline.removeOffline(base, user, 'big', { smartOnly: true });
  assert.ok(files.has(video) && await restarted.offline.savedTitle(base, user, 'big'));
  await restarted.offline.removeOffline(base, user, 'big');
  assert.ok(!files.has(video) && ![...entries.keys()].some(entry => entry.endsWith(':big')));
});

/** The folder offline.ts saves a scope's videos in. */
const savedFolder = (scope: string) =>
  ['/documents/matro-saved', ...Array.from(scope, character => character.charCodeAt(0).toString(16).padStart(2, '0')).join('').match(/.{1,100}/g)!].join('/');
const version = 'a'.repeat(64), otherAccount = savedFolder(offlineStorage.offlineAccount(base, { ...user, id: 2 }));

test('Remove deletes a row’s video only if it is that title’s own file directly in one of the account’s folders', async () => {
  const { offline, entries, files } = setup(), scope = offlineStorage.offlineAccount(base, user), own = savedFolder(scope);
  const uris = {
    another: `${own}/victim-${version}.mp4`, account: `${otherAccount}/account-${version}.mp4`, parent: `${own}/../parent-${version}.mp4`,
    valid: `${own}/valid-${version}.mp4`,
  };
  for (const [id, uri] of Object.entries(uris)) {
    files.set(uri, 3);
    entries.set(offlineStorage.offlineMediaPrefix(scope) + id, JSON.stringify({ id, title: id, size: 3, have: 3, complete: true, uri, version }));
  }
  files.set(uris.valid + '.info.json', 3);
  for (const id of Object.keys(uris)) await offline.removeOffline(base, user, id);
  assert.deepEqual([...files.keys()], [uris.another, uris.account, uris.parent]);
  assert.deepEqual([...entries.keys()], []);
});

test('Remove of an unreadable row deletes only that title’s videos in the account’s folders, whatever a stored file key points to', async () => {
  const legacy = encodeURIComponent(`${base}:account-v2:legacy:${user.id}:${user.username}`), scope = offlineStorage.offlineAccount(base, user);
  for (const forged of [`${savedFolder(scope)}/small-${version}.mp4`, `${otherAccount}/big-${version}.mp4`, `${savedFolder(scope)}/../big-${version}.mp4`]) {
    const { offline, entries, files, video } = await oversizedRow(), legacyVideo = `${savedFolder(legacy)}/big-${'b'.repeat(64)}.mp4`;
    for (const uri of [forged, legacyVideo]) files.set(uri, 3);
    entries.set(`matro:offline:file:${scope}:big`, forged);
    await offline.removeOffline(base, user, 'big');
    assert.deepEqual([files.has(forged), files.has(video), files.has(legacyVideo)], [true, false, false], forged);
  }
});

/** A finished save of `victim`, and its row and files byte for byte as the fixture holds them. Later saves resolve to a new version. */
async function victimSave() {
  const context = setup(), { offline, fixture, entries, files, texts, records } = context;
  await offline.saveOffline(base, user, items('victim')[0], 'Victim');
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);
  const scope = offlineStorage.offlineAccount(base, user), prefix = offlineStorage.offlineMediaPrefix(scope), key = prefix + 'victim';
  const video: string = JSON.parse(entries.get(key)!).uri;
  const snapshot = () => JSON.stringify([entries.get(key), [...files].filter(([uri]) => uri.includes('/victim-')), [...texts].filter(([uri]) => uri.includes('/victim-'))]);
  fixture.request = async () => ({ ...prepared, version: 'b'.repeat(64) });
  return { ...context, scope, forgedKey: prefix + 'forged', video, snapshot, before: snapshot() };
}

test('a resumed save never deletes another title’s video that a forged pending row points to', async () => {
  for (const forged of ['own id', 'other id', 'other replacement id']) {
    const context = await victimSave(), { offline, fixture, entries, files, scope, forgedKey, video, snapshot, before } = context;
    const pending = { title: 'Forged', size: 5, have: 0, complete: false, state: 'queued', uri: video, version: 'c'.repeat(64) };
    const ownUri = `${savedFolder(scope)}/forged-${version}.mp4`;
    files.set(ownUri, 3);
    entries.set(forgedKey, JSON.stringify(forged === 'own id' ? { id: 'forged', ...pending }
      : forged === 'other id' ? { id: 'victim', ...pending }
      : { id: 'forged', title: 'Forged', size: 3, have: 3, complete: true, uri: ownUri, version, info: fixture.info, text: {}, replacement: { id: 'victim', ...pending } }));
    // A row that drives the wrong title's save restarts it each time it ends, so a second preparation is held, never answered.
    let prepares = 0;
    fixture.request = async () => ++prepares > 1 ? never() : { ...prepared, version: 'b'.repeat(64) };
    await offline.resumeInterrupted(base, user);
    await until(() => prepares > 1 || (!offline.activeDownloads(base, user).length && !fixture.holds));
    assert.equal(snapshot(), before, forged);
    assert.equal(prepares, forged === 'own id' ? 1 : 0, forged);
    assert.equal((await offline.savedTitle(base, user, 'victim'))?.uri, video, forged);
  }
});

test('a row stored under one title with another title’s id is listed read-only, and Cancel and Remove never delete that other video', async () => {
  const context = await victimSave(), { offline, entries, records, forgedKey, video, snapshot, before } = context;
  const batch = 'b-forged';
  entries.set(forgedKey, JSON.stringify({ id: 'victim', title: 'Forged', size: 5, have: 2, complete: false, paused: true, uri: video, version, batch, fileBatch: batch }));
  const listed = await records();
  assert.deepEqual(plain(listed.map(record => [record.id, !!record.unreadable, record.uri, record.batch]).sort()), [['forged', true, null, null], ['victim', false, video, null]]);

  await offline.resumeInterrupted(base, user);
  await offline.pauseBatch(base, user, batch);
  await offline.resumeBatch(base, user, batch);
  await offline.cancelBatch(base, user, batch);
  // Cancel leaves an unreadable row as it is; only Remove clears it.
  await offline.removeOffline(base, user, 'forged', { cancel: true });
  assert.equal(entries.has(forgedKey), true);
  assert.equal(snapshot(), before);
  entries.set(forgedKey, JSON.stringify({ id: 'victim', title: 'Forged', size: 3, have: 3, complete: true, uri: video, version }));
  await offline.removeOffline(base, user, 'forged');
  assert.equal(entries.has(forgedKey), false);
  assert.equal(snapshot(), before);
  assert.equal((await offline.savedTitle(base, user, 'victim'))?.uri, video);
});

test('every way a row is read checks its id, so Cancel, Pause and resume of a forged row never touch another title', async () => {
  for (const read of ['together', 'one at a time', 'natively']) {
    const context = await victimSave(), { offline, fixture, entries, files, scope, forgedKey, video, snapshot, before } = context;
    const ownUri = `${savedFolder(scope)}/forged-${version}.mp4`, big = { 1: 'x'.repeat(2.5 * 1024 * 1024) };
    files.set(ownUri, 3);
    const replacement = { id: 'victim', title: 'Forged', size: 3, have: 3, complete: false, paused: true, uri: video, version };
    entries.set(forgedKey, JSON.stringify({
      id: 'victim', title: 'Forged', size: 3, have: 3, complete: true, uri: ownUri, version, info: fixture.info, sidecar: true, replacement,
      text: read === 'natively' ? big : {},
    }));
    // An oversized row makes the batch read fail, so every row is read on its own; read natively when it is the forged one.
    if (read === 'one at a time') entries.set(offlineStorage.offlineMediaPrefix(scope) + 'filler', JSON.stringify({ id: 'filler', text: big }));
    if (read !== 'together') refuseOversized(context);
    if (read === 'natively') fixture.native = { readStorageRow: async entry => entries.get(entry) ?? null };
    await offline.resumeInterrupted(base, user);
    await until(() => !offline.activeDownloads(base, user).length && !fixture.holds);
    await offline.pauseOffline(base, user, 'forged');
    await offline.removeOffline(base, user, 'forged', { cancel: true });
    assert.equal(snapshot(), before, read);
    assert.ok(files.has(ownUri), read);
    assert.equal((await offline.savedTitle(base, user, 'victim'))?.uri, video, read);
  }
});

test('compacting an old row writes its info and captions only beside that title’s own video', async () => {
  const { offline, fixture, entries, forgedKey, video, snapshot, before } = await victimSave();
  entries.set(forgedKey, JSON.stringify({ id: 'forged', title: 'Forged', size: 5, have: 0, complete: false, paused: true, uri: video, version, info: fixture.info, text: { 0: 'forged' } }));
  await offline.resumeInterrupted(base, user);
  assert.equal(snapshot(), before);
});

test('Cancel batch clears a dropped row’s keep key, so a later smart save of that title stays a smart save', async () => {
  const { offline, fixture, entries, records } = setup(), keep = offlineStorage.offlineKeepKey(offlineStorage.offlineAccount(base, user), 'one');
  fixture.request = (_, { signal } = {}) => new Promise((_, reject) => { signal!.addEventListener('abort', () => reject(new Error('Cancelled.'))); });
  await offline.saveOfflineBatch(base, user, items('one', 'two'), nameOf);
  entries.set(keep, '1');
  await offline.cancelBatch(base, user, (await records())[0].batch!);
  assert.equal(entries.has(keep), false);
  await offline.saveOfflineBatch(base, user, items('one'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  assert.equal((await records()).find(record => record.id === 'one')?.batch, 'smart:show');
  await offline.cancelBatch(base, user, 'smart:show');
});

test('a failed metadata removal leaves the video intact for a retry of Remove, Cancel, or Cancel batch', async () => {
  for (const action of ['remove', 'cancel', 'batch']) {
    const { offline, fixture, entries, files } = setup();
    const scope = offlineStorage.offlineAccount(base, user), key = offlineStorage.offlineMediaPrefix(scope) + 'one';
    const uri = `${savedFolder(scope)}/one-${prepared.version}.mp4`, batch = 'smart:show';
    entries.set(key, JSON.stringify({ id: 'one', title: 'One', complete: false, paused: true, size: 3, have: 1, uri, batch, fileBatch: batch }));
    files.set(uri, 1);
    const { multiRemove } = fixture.storage;
    fixture.storage.multiRemove = async () => { throw new Error('Storage write failed'); };
    const remove = () => action === 'batch'
      ? offline.cancelBatch(base, user, batch)
      : offline.removeOffline(base, user, 'one', { cancel: action === 'cancel' });
    await assert.rejects(remove(), /Storage write failed/);
    assert.ok(files.has(uri), action);
    assert.ok(entries.has(key), action);

    fixture.storage.multiRemove = multiRemove;
    await remove();
    assert.equal(files.has(uri), false, action);
    assert.equal(entries.has(key), false, action);
    assert.deepEqual(skippedIds(entries), ['one']);
  }
});

test('Remove of a migrated row that later can’t be read deletes its video from the earlier account’s folder', async () => {
  const context = setup(), { offline, fixture, entries, files, texts } = context;
  const legacy = encodeURIComponent(`${base}:account-v2:legacy:${user.id}:${user.username}`), folder = savedFolder(legacy);
  const video = `${folder}/big-${'a'.repeat(64)}.mp4`, other = `${folder}/small-${'a'.repeat(64)}.mp4`;
  for (const uri of [video, video + '.info.json', other]) files.set(uri, 3);
  const row = { id: 'big', title: 'Big', size: 3, have: 3, complete: true, uri: video, version: 'a'.repeat(64), info: fixture.info, text: { 1: 'x'.repeat(2.5 * 1024 * 1024) } };
  entries.set(offlineStorage.offlineMediaPrefix(legacy) + 'big', JSON.stringify(row));
  refuseOversized(context);
  await offlineStorage.migrateOfflineAccount(fixture.storage, base, user, async key => entries.get(key) ?? null);
  assert.equal((await context.records()).find(record => record.id === 'big')?.unreadable, true);

  await offline.removeOffline(base, user, 'big');
  assert.deepEqual([...files.keys()], [other]);
  assert.deepEqual([...entries.keys()], []);
  assert.equal(texts.size, 0);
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
  assert.deepEqual([listed.complete, listed.unreadable, listed.error, plain(listed.choice)], [true, undefined, undefined, choice]);

  await offline.resumeInterrupted(base, user);
  const small = JSON.parse(entries.get(key)!);
  assert.ok(entries.get(key)!.length < 4096 && reads > 0 && prepares === 0);
  assert.deepEqual([small.sidecar, small.complete, small.size, small.choice], [true, true, 3, choice]);
  const saved = (await offline.savedTitle(base, user, 'big'))!;
  assert.match(await offline.savedCaption(saved, 1), /^WEBVTT x/);
});

test('an unreadable save is left as it is while Wi-Fi blocks its batch and after Wi-Fi comes back', async () => {
  const context = await oversizedRow(), { offline, fixture, records, key } = context;
  const before = untouched(context, key);
  let prepares = 0;
  fixture.request = async () => { prepares++; return prepared; };
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOfflineBatch(base, user, items('big', 'other'), nameOf);
  assert.deepEqual([offline.waitingForWifi(base, user), prepares, untouched(context, key)], [true, 0, before]);
  const batch = (await records()).find(record => record.id === 'other')!.batch!;
  await offline.pauseBatch(base, user, batch);
  await offline.resumeBatch(base, user, batch);
  assert.equal(untouched(context, key), before);

  fixture.network('WIFI');
  await until(async () => (await records()).find(record => record.id === 'other')?.complete === true && !fixture.holds);
  assert.equal(prepares, 1);
  assert.equal((await records()).find(record => record.id === 'big')?.unreadable, true);
  assert.equal(untouched(context, key), before);
});

const hangingFetch = async (_: string, init: RequestInit) => new Promise<Response>((_, reject) => {
  init.signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
});

const replacementChoice = { audio: null, burn: null, quality: '480p' };
const replacementOptions = { batch: { id: 'replacement', label: 'Replacement' }, choices: new Map([['movie', replacementChoice]]) };

test('preparing the same direct-play version stamps a legacy Android save without fetching media', async () => {
  const { offline, entries, files, fixture } = setup();
  const movie = items('movie')[0], scope = offlineStorage.offlineAccount(base, user);
  const key = offlineStorage.offlineMediaPrefix(scope) + movie.id;
  const uri = `${savedFolder(scope)}/movie-${prepared.version}.mp4`;
  files.set(uri, prepared.size);
  entries.set(key, JSON.stringify({ id: movie.id, title: movie.title, uri, version: prepared.version,
    size: prepared.size, have: prepared.size, complete: true, info: fixture.info, text: {} }));
  let fetches = 0;
  fixture.fetch = async () => { fetches++; return media(); };

  assert.equal((await offline.savedTitle(base, user, movie.id))?.sourceRevision, undefined);
  await offline.saveOfflineBatch(base, user, [movie], nameOf, replacementOptions);
  await until(() => !fixture.holds);
  assert.equal(fetches, 0);
  const restarted = setup(entries, files).offline;
  const copy = await restarted.savedTitle(base, user, movie.id);
  assert.equal(copy?.uri, uri);
  assert.equal(copy?.sourceRevision, prepared.sourceRevision);
});

async function movieForReplacement({ foreign = false, complete = true } = {}) {
  const context = setup(), { fixture, entries, files } = context;
  const account = { ...user, accountKey: 'test-key', legacyScope: true };
  const source = offlineStorage.offlineAccount(base, user), target = offlineStorage.offlineAccount(base, account);
  const movie = { ...items('movie')[0], kind: 'movie' } as const;
  const uri = `${foreign ? otherAccount : savedFolder(source)}/movie-${version}.mp4`;
  const newVersion = 'b'.repeat(64), newUri = `${savedFolder(target)}/movie-${newVersion}.mp4`;
  const key = offlineStorage.offlineMediaPrefix(target) + movie.id;
  files.set(uri, 3);
  entries.set(offlineStorage.offlineMediaPrefix(source) + movie.id, JSON.stringify({
    id: movie.id, title: movie.title, uri, version, size: 3, have: 3, complete, info: fixture.info, text: { 1: 'WEBVTT old' },
  }));
  await offlineStorage.migrateOfflineAccount(fixture.storage, base, account);
  fixture.request = async () => ({ ...prepared, version: newVersion });
  return { ...context, account, movie, uri, newUri, key };
}

test('a migrated movie stays playable until the replacement row has been written', async () => {
  for (const foreign of [false, true]) {
    const { offline, fixture, account, movie, files, uri, newUri, key } = await movieForReplacement({ foreign });
    const originalWrite = fixture.storage.multiSet;
    let committing = false, finishCommit: () => void = () => {};
    fixture.storage.multiSet = async pairs => {
      if (pairs.some(([k, raw]) => k === key && JSON.parse(raw).complete && JSON.parse(raw).uri === newUri)) {
        committing = true;
        await new Promise<void>(resolve => { finishCommit = resolve; });
      }
      return originalWrite(pairs);
    };
    await offline.saveOfflineBatch(base, account, [movie], nameOf, replacementOptions);
    try {
      await until(() => committing);
      assert.equal(files.get(newUri), 3);
      const saved = (await offline.savedTitle(base, account, movie.id))!;
      assert.equal(saved.uri, uri);
      assert.equal(await offline.savedCaption(saved, 1), 'WEBVTT old');
    } finally { finishCommit(); }
    await until(() => !offline.activeDownloads(base, account).length);
    assert.equal((await offline.savedTitle(base, account, movie.id))?.uri, newUri);
    assert.equal(files.has(uri), foreign);
    if (!foreign) assert.equal(files.has(uri + '.caption-1.vtt'), false);
  }
});

test('a failed replacement commit and a cancelled replacement keep the completed movie across relaunch', async () => {
  const { offline, fixture, account, movie, files, uri, newUri, key, entries, texts } = await movieForReplacement();
  fixture.fetch = hangingFetch;
  await offline.saveOfflineBatch(base, account, [movie], nameOf, replacementOptions);
  await until(() => files.has(newUri));
  await offline.pauseOffline(base, account, movie.id);

  const restarted = setup(entries, files, texts);
  restarted.fixture.request = fixture.request;
  const originalWrite = restarted.fixture.storage.multiSet;
  restarted.fixture.storage.multiSet = async pairs => {
    if (pairs.some(([k, raw]) => k === key && JSON.parse(raw).complete && JSON.parse(raw).uri === newUri)) {
      throw new Error('Could not commit replacement');
    }
    return originalWrite(pairs);
  };
  await restarted.offline.resumeBatch(base, account, replacementOptions.batch.id);
  await until(() => !restarted.offline.activeDownloads(base, account).length);
  assert.equal(files.get(newUri), 3);
  assert.equal((await restarted.offline.savedTitle(base, account, movie.id))?.uri, uri);
  await restarted.offline.cancelBatch(base, account, replacementOptions.batch.id);
  assert.equal(files.has(newUri), false);
  assert.equal(JSON.parse(entries.get(key)!).complete, true);
  const saved = (await restarted.offline.savedTitle(base, account, movie.id))!;
  assert.equal(saved.uri, uri);
  assert.equal(await restarted.offline.savedCaption(saved, 1), 'WEBVTT old');
});

test('a replacement blocked by Wi-Fi mid-download leaves the old movie complete and playable', async () => {
  const { offline, fixture, account, movie, files, uri, newUri, key, entries } = await movieForReplacement();
  fixture.fetch = hangingFetch;
  await offline.setWifiOnly(base, account, true);
  await offline.saveOfflineBatch(base, account, [movie], nameOf, replacementOptions);
  await until(() => files.has(newUri));
  fixture.network('CELLULAR');
  await until(() => offline.waitingForWifi(base, account) && !offline.activeDownloads(base, account).length);
  const row = JSON.parse(entries.get(key)!);
  assert.deepEqual([row.complete, row.uri, files.get(uri)], [true, uri, 3]);
  const saved = (await offline.savedTitle(base, account, movie.id))!;
  assert.equal(saved.uri, uri);
  assert.equal(await offline.savedCaption(saved, 1), 'WEBVTT old');
});

test('a replacement that hits the storage cap keeps the old movie and deletes nothing', async () => {
  const { offline, fixture, account, movie, files, uri, newUri, key, entries } = await movieForReplacement();
  // The old copy stays on disk beside the new one, so 3 + 3 bytes pass a cap of 5.
  entries.set(offlineStorage.smartKey(offlineStorage.offlineAccount(base, account)), JSON.stringify({ rules: {}, capBytes: 5 }));
  const row = JSON.parse(entries.get(key)!);
  entries.set(key, JSON.stringify({ ...row, replacement: { id: movie.id, title: movie.title, size: 0, have: 0, complete: false, state: 'queued', batch: 'smart:movie' } }));
  const before = [...files];
  await offline.resumeInterrupted(base, account);
  await until(() => JSON.parse(entries.get(key)!).replacement?.capped === true && !fixture.holds);
  const after = JSON.parse(entries.get(key)!);
  assert.deepEqual([after.complete, after.uri, before.every(([file, size]) => files.get(file) === size), files.has(newUri)], [true, uri, true, false]);
  assert.equal((await offline.savedTitle(base, account, movie.id))?.uri, uri);
});

test('startup recovers a fully written migrated movie before a changed server version can replace it', async () => {
  const { offline, fixture, account, movie, entries, files, uri, newUri, key } = await movieForReplacement({ complete: false });
  let prepares = 0;
  const prepare = fixture.request;
  fixture.request = async (...args) => { prepares++; return prepare(...args); };
  await offline.resumeInterrupted(base, account);
  assert.equal(prepares, 0);
  assert.equal(files.has(uri), true);
  assert.equal(files.has(newUri), false);
  assert.equal(JSON.parse(entries.get(key)!).complete, true);
  assert.equal((await offline.savedTitle(base, account, movie.id))?.uri, uri);
});

test('a replacement running in a scope that is migrated cannot delete the movie copied to the new scope', async () => {
  const { offline, fixture, entries, files } = setup();
  const scope = offlineStorage.offlineAccount(base, user), key = offlineStorage.offlineMediaPrefix(scope) + 'movie';
  const uri = `${savedFolder(scope)}/movie-${version}.mp4`;
  const account = { ...user, accountKey: 'test-key', legacyScope: true };
  files.set(uri, 3);
  entries.set(key, JSON.stringify({ id: 'movie', title: 'Movie', uri, version, size: 3, have: 3, complete: true, info: fixture.info, text: {} }));
  fixture.request = async () => ({ ...prepared, version: 'b'.repeat(64) });
  let fetching = false, finishFetch: () => void = () => {};
  fixture.fetch = () => new Promise(resolve => { fetching = true; finishFetch = () => resolve(media()); });
  await offline.saveOfflineBatch(base, user, items('movie'), nameOf, replacementOptions);
  await until(() => fetching);
  await offlineStorage.migrateOfflineAccount(fixture.storage, base, account);
  finishFetch();
  await until(() => !offline.activeDownloads(base, user).length);
  assert.equal(entries.has(key), false);
  assert.equal((await offline.savedTitle(base, account, 'movie'))?.uri, uri);
  assert.equal(files.get(uri), 3);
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

test('cancelling a batch keeps an empty partial file that existed before the batch opened it', async () => {
  const { offline, fixture, files, records } = setup();
  fixture.fetch = hangingFetch;
  await offline.saveOffline(base, user, items('older')[0], 'Older');
  await until(async () => !!(await records())[0]?.uri && offline.activeDownloads(base, user).length === 1);
  await offline.pauseOffline(base, user, 'older');
  const older = (await records())[0].uri!;
  files.set(older, 0);

  await offline.saveOfflineBatch(base, user, items('older', 'fresh'), nameOf);
  await until(async () => (await records()).every(record => record.uri) && offline.activeDownloads(base, user).length === 2);
  await offline.cancelBatch(base, user, (await records())[0].batch!);
  assert.deepEqual([files.has(older), files.has(older + '.info.json')], [true, true]);
  assert.deepEqual((await records()).map(record => record.id), ['older']);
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
  assert.deepEqual([await offline.savedCaption(saved, 1), await offline.savedCaption(saved, uploadSubtitleIndex(4))], ['WEBVTT one', 'WEBVTT upload']);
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
  const { offline, fixture, entries, records, smart } = setup();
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

  const withRoom = keep(1, 10);
  await smart.saveSmart(base, user, withRoom);
  assert.equal(offline.canResumeDownload(capped), false);
  await offline.resumeBatch(base, user, batch.id);
  assert.equal(offline.activeDownloads(base, user).length, 0);
  assert.equal((await records()).find(record => record.id === 'next')!.paused, true);
  await smart.reconcileSmart(base, libraryOf('next'), withRoom, () => true);
  await until(async () => (await records()).find(record => record.id === 'next')?.complete === true);
  assert.equal((await records()).find(record => record.id === 'next')!.capped, undefined);
});

test('a save dialog pick that Smart Keep queued meanwhile is left alone, and one waiting under the cap is taken over', async () => {
  const { offline, fixture, entries, records } = setup();
  const settings = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user));
  entries.set(settings, JSON.stringify({ rules: {}, capBytes: 5 }));
  await offline.saveOffline(base, user, items('manual')[0], 'Manual');
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);
  const batch = { id: 'smart:show', label: 'Show' };
  await offline.saveOfflineBatch(base, user, items('waiting'), nameOf, { batch });
  await until(async () => (await records()).find(record => record.id === 'waiting')?.capped === true && !fixture.holds);
  const [busy, waiting] = [items('busy')[0], items('waiting')[0]];
  const { promise, resolve } = Promise.withResolvers<typeof prepared>();
  fixture.request = () => promise;
  await offline.saveOfflineBatch(base, user, [busy], nameOf, { batch: { id: 'smart:other', label: 'Other' } });
  const job = offline.activeDownloads(base, user)[0];
  const skipped: string[] = [];
  await offline.saveOfflineBatch(base, user, [busy, waiting, ...items('manual')], nameOf, { batch: { id: 'b1', label: 'Show' }, fresh: true, skipped });
  assert.deepEqual(skipped, ['busy', 'manual']);
  assert.equal(offline.activeDownloads(base, user)[0], job);
  const rows = await records();
  assert.equal(rows.find(record => record.id === 'busy')!.batch, 'smart:other');
  assert.equal(rows.find(record => record.id === 'waiting')!.capped, undefined);
  assert.equal(rows.find(record => record.id === 'waiting')!.batch, 'b1');
  resolve(prepared);
  await until(async () => (await records()).find(record => record.id === 'waiting')?.complete === true && !fixture.holds);
});

test('only an unqueued file or a smart download waiting under the cap can still be saved from the dialog', () => {
  const { offline } = setup();
  const record = { id: 'x', title: 'x', size: 0, have: 0, complete: false, paused: true } as never;
  assert.equal(offline.savableFresh(undefined, false), true);
  assert.equal(offline.savableFresh(undefined, true), false);
  assert.equal(offline.savableFresh(record, false), false);
  assert.equal(offline.savableFresh({ ...(record as object), capped: true, batch: 'smart:show' } as never, false), true);
  assert.equal(offline.savableFresh({ ...(record as object), capped: true, batch: 'b1' } as never, false), false);
  assert.equal(offline.savableFresh({ ...(record as object), capped: true, batch: 'smart:show' } as never, true), false);
});

test('a notification that fails to dismiss still ends its job and lets the smart queue go on and release its hold', async () => {
  const { offline, fixture, entries, records } = setup();
  entries.set(offlineStorage.smartKey(offlineStorage.offlineAccount(base, user)), JSON.stringify({ rules: {}, capBytes: 9 }));
  fixture.dismiss = () => { throw new Error('Notification service went away'); };
  await offline.saveOfflineBatch(base, user, items('one', 'two', 'three'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await records()).every(record => record.complete) && !fixture.holds && !offline.activeDownloads(base, user).length);
});

test('two smart saves preparing at once cannot both take the last room under the cap', async () => {
  const { offline, fixture, entries, records } = setup();
  entries.set(offlineStorage.smartKey(offlineStorage.offlineAccount(base, user)), JSON.stringify({ rules: {}, capBytes: 5 }));
  await offline.saveOfflineBatch(base, user, items('one', 'two'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await records()).every(record => record.complete || record.capped) && !fixture.holds);
  assert.deepEqual((await records()).map(record => record.complete ? 'saved' : 'capped').sort(), ['capped', 'saved']);
});

test('a pause that aborts a smart save just before its cap wait listens leaves the queue working', async () => {
  const { offline, fixture, entries, records } = setup();
  entries.set(offlineStorage.smartKey(offlineStorage.offlineAccount(base, user)), JSON.stringify({ rules: {}, capBytes: 100 }));
  let paused: Promise<void> | undefined;
  // `type` is read right before the cap wait, so the abort lands after preparation and before the listener.
  fixture.request = async () => paused ? prepared : { ...prepared, get type() {
    paused = offline.pauseOffline(base, user, 'one');
    offline.activeDownloads(base, user).find(job => job.id === 'one')!.controller.abort();
    return prepared.type;
  } };
  await offline.saveOfflineBatch(base, user, items('one'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  let settled = false;
  await until(() => !!paused);
  void paused!.then(() => { settled = true; });
  await until(() => settled);
  await offline.saveOffline(base, user, items('two')[0], 'Two');
  await until(async () => (await records()).find(record => record.id === 'two')?.complete === true && !fixture.holds);
  assert.equal((await records()).find(record => record.id === 'one')?.paused, true);
  let removed = false;
  void offline.removeOffline(base, user, 'one').then(() => { removed = true; });
  await until(() => removed);
});

test('a cap check that reads a stale row of a save that then finishes still counts that save', async () => {
  const { offline, fixture, entries, records } = setup();
  const scope = offlineStorage.offlineAccount(base, user), settings = offlineStorage.smartKey(scope), first = offlineStorage.offlineMediaPrefix(scope) + 'one';
  entries.set(settings, JSON.stringify({ rules: {}, capBytes: 5 }));
  const { getItem, multiGet } = fixture.storage;
  let checks = 0, stale: string | undefined;
  fixture.storage.getItem = async key => {
    if (key === settings && ++checks === 1) stale = entries.get(first); // The first save's row before its size is known.
    return getItem(key);
  };
  // The second check's read returns that old row, and only after the first save has finished and left the queue.
  fixture.storage.multiGet = async keys => {
    if (checks !== 2) return multiGet(keys);
    checks++;
    const rows = (await multiGet(keys)).map(([key, value]) => [key, key === first ? stale : value]);
    await until(() => !offline.activeDownloads(base, user).some(job => job.id === 'one'));
    return rows;
  };
  await offline.saveOfflineBatch(base, user, items('one', 'two'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await records()).every(record => record.complete || record.capped) && !fixture.holds);
  assert.ok(checks > 2);
  assert.deepEqual((await records()).map(record => [record.id, record.complete ? 'saved' : 'capped']), [['one', 'saved'], ['two', 'capped']]);
});

test('a manual Save made while the cap is checked keeps the title manual, so smart saves never take it back or clean it up', async () => {
  const { offline, fixture, entries, files, records } = setup();
  const settings = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user));
  entries.set(settings, JSON.stringify({ rules: {}, capBytes: 5 }));
  await offline.saveOffline(base, user, items('manual')[0], 'Manual');
  await until(async () => (await records())[0]?.complete === true && !fixture.holds);

  // Hold the cap check open, then press Save on the title it is checking.
  let release = () => {}, checking = false;
  const { getItem } = fixture.storage;
  fixture.storage.getItem = async key => {
    if (key === settings) { checking = true; await new Promise<void>(resolve => { release = resolve; }); }
    return getItem(key);
  };
  const batch = { id: 'smart:show', label: 'Show' };
  await offline.saveOfflineBatch(base, user, items('next'), nameOf, { batch });
  await until(() => checking);
  fixture.storage.getItem = getItem;
  const manual = offline.saveOffline(base, user, items('next')[0], 'Next');
  release();
  await manual;
  await until(async () => (await records()).find(record => record.id === 'next')?.complete === true && !fixture.holds);
  const saved = (await records()).find(record => record.id === 'next')!;
  assert.deepEqual([saved.batch, saved.capped], [undefined, undefined]);

  await offline.saveOfflineBatch(base, user, items('next'), nameOf, { batch });
  await offline.removeOffline(base, user, 'next', { smartOnly: true });
  const kept = (await records()).find(record => record.id === 'next')!;
  assert.deepEqual([kept.complete, kept.batch, files.get(kept.uri!)], [true, undefined, 3]);
});

test('Remove deletes the video and sidecars of a title whose id has special characters', async () => {
  const context = setup(), { offline, fixture, entries, files } = context;
  const id = 'a b/ç%';
  fixture.info.embedded = [{ index: 1, text: true }];
  Object.assign(fixture.info, { uploaded: [{ id: 4 }] });
  fixture.fetch = async url => url.includes('/subtitles/') ? new Response('WEBVTT') : media();
  await offline.saveOffline(base, user, items(id)[0], 'Special');
  await until(() => !fixture.holds);
  const saved = (await offline.savedTitle(base, user, id))!;
  assert.ok(saved.uri.includes('%25'), saved.uri);
  files.set(saved.uri + '.captions.json', 1);
  files.set(saved.uri + '.info.json.tmp', 1);
  assert.deepEqual(
    [files.has(saved.uri), files.has(saved.uri + '.info.json'), files.has(saved.uri + '.caption-1.vtt'), files.has(saved.uri + `.caption-${uploadSubtitleIndex(4)}.vtt`)],
    [true, true, true, true],
  );
  await offline.removeOffline(base, user, id);
  assert.deepEqual([...files.keys()], []);
  assert.deepEqual([...entries.keys()], []);

  // Unreadable rows locate files via videosOf -> ownVideo and must handle special-character ids too.
  const scope = offlineStorage.offlineAccount(base, user), key = offlineStorage.offlineMediaPrefix(scope) + id;
  files.set(saved.uri, 3);
  files.set(saved.uri + '.info.json', 1);
  files.set(saved.uri + '.caption-1.vtt', 1);
  entries.set(key, JSON.stringify({ ...saved, sidecar: undefined, text: { 1: 'x'.repeat(2.5 * 1024 * 1024) } }));
  refuseOversized(context);
  assert.equal((await context.records()).find(record => record.id === id)?.unreadable, true);
  await offline.removeOffline(base, user, id);
  assert.deepEqual([...files.keys()], []);
  assert.deepEqual([...entries.keys()], []);
});

test('Remove leaves files beside a video whose suffix is not a known sidecar, and ignores malformed or non-string URIs', async () => {
  const { offline, fixture, entries, files } = setup(), scope = offlineStorage.offlineAccount(base, user), own = savedFolder(scope);
  fixture.info.embedded = [{ index: 1, text: true }];
  fixture.fetch = async url => url.includes('/subtitles/') ? new Response('WEBVTT') : media();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);
  const { uri } = (await offline.savedTitle(base, user, 'one'))!;
  const known = [uri + '.info.json.tmp', uri + '.caption-1.vtt.tmp', uri + '.captions.json', uri + '.captions.json.tmp'];
  const kept = [uri + '.anything-else', uri + '.tmp', uri + '.info.json.bak', uri + '.caption-abc.vtt', uri + '.caption-.vtt', uri + '.caption-1.vtt.extra'];
  for (const name of [...known, ...kept]) files.set(name, 1);
  await offline.removeOffline(base, user, 'one');
  assert.deepEqual([...files.keys()], kept);

  const malformed = `${own}/bad%ZZ-${version}.mp4`, encodedSlash = `${own}/..%2Fvictim-${version}.mp4`;
  for (const file of [malformed, encodedSlash]) files.set(file, 3);
  entries.set(offlineStorage.offlineMediaPrefix(scope) + 'bad', JSON.stringify({ id: 'bad', title: 'Bad', size: 3, have: 3, complete: true, uri: malformed, version }));
  entries.set(offlineStorage.offlineMediaPrefix(scope) + '../victim', JSON.stringify({ id: '../victim', title: 'Victim', size: 3, have: 3, complete: true, uri: encodedSlash, version }));
  entries.set(offlineStorage.offlineMediaPrefix(scope) + 'nonstring', JSON.stringify({ id: 'nonstring', title: 'Nonstring', size: 3, have: 3, complete: true, uri: 123, version }));
  for (const id of ['bad', '../victim', 'nonstring']) await offline.removeOffline(base, user, id);
  assert.deepEqual([...files.keys()], [...kept, malformed, encodedSlash]);
  assert.deepEqual([...entries.keys()], []);
});

test('a season batch starts episodes in batch order even when storage keys sort differently', async () => {
  const { offline, fixture, entries, records } = setup();
  fixture.storage.getAllKeys = async () => [...entries.keys()].sort();
  const started: string[] = [];
  const release = new Map<string, () => void>();
  fixture.request = (route, { signal } = {}) => new Promise((resolve, reject) => {
    const id = decodeURIComponent(route.split('/')[3]);
    started.push(id);
    release.set(id, () => resolve(prepared));
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  const season = [
    { ...items('ep-c')[0], title: 'Episode 1', episode: 1 },
    { ...items('ep-b')[0], title: 'Episode 2', episode: 2 },
    { ...items('ep-a')[0], title: 'Episode 3', episode: 3 },
  ];
  await offline.saveOfflineBatch(base, user, season, nameOf);
  await until(() => started.length === 2);
  assert.deepEqual(started, ['ep-c', 'ep-b']);
  assert.equal((await records()).find(record => record.id === 'ep-a')?.state, 'queued');

  release.get('ep-c')!();
  await until(() => started.length === 3);
  assert.deepEqual(started, ['ep-c', 'ep-b', 'ep-a']);

  release.get('ep-b')!();
  release.get('ep-a')!();
  await until(async () => (await records()).every(record => record.complete) && !fixture.holds);
});

test('separate batches, single saves and older unordered rows keep their relative queue order', async () => {
  const scope = offlineStorage.offlineAccount(base, user), pfx = offlineStorage.offlineMediaPrefix(scope);
  const entries = new Map<string, string>([
    [pfx + 'a-old1', JSON.stringify({ id: 'a-old1', title: 'Old 1', size: 0, have: 0, complete: false, state: 'queued' })],
    [pfx + 'b-old2', JSON.stringify({ id: 'b-old2', title: 'Old 2', size: 0, have: 0, complete: false, state: 'queued' })],
  ]);
  const { offline, fixture, records } = setup(entries);
  fixture.storage.getAllKeys = async () => [...entries.keys()].sort();
  const started: string[] = [];
  const release = new Map<string, () => void>();
  fixture.request = (route, { signal } = {}) => new Promise((resolve, reject) => {
    const id = decodeURIComponent(route.split('/')[3]);
    started.push(id);
    release.set(id, () => resolve(prepared));
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });

  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('z-first')[0], 'First');
  await offline.saveOfflineBatch(base, user, items('y-ep1', 'x-ep2'), nameOf);
  await offline.saveOffline(base, user, items('c-last')[0], 'Last');
  assert.deepEqual(started, []);

  fixture.network('WIFI');
  await until(() => started.length === 2);
  assert.deepEqual(started, ['z-first', 'y-ep1']);
  for (const [done, count] of [['z-first', 3], ['y-ep1', 4], ['x-ep2', 5], ['c-last', 6]] as const) {
    release.get(done)!();
    await until(() => started.length === count);
  }
  assert.deepEqual(started, ['z-first', 'y-ep1', 'x-ep2', 'c-last', 'a-old1', 'b-old2']);

  release.get('a-old1')!();
  release.get('b-old2')!();
  await until(async () => (await records()).every(record => record.complete) && !fixture.holds);
});

test('a new save starts after a seeded pending row whose queueOrder is ahead of the clock', async () => {
  const scope = offlineStorage.offlineAccount(base, user), pfx = offlineStorage.offlineMediaPrefix(scope);
  const entries = new Map<string, string>([
    [pfx + 'z-seeded', JSON.stringify({ id: 'z-seeded', title: 'Seeded', size: 0, have: 0, complete: false, state: 'queued', queueOrder: Date.now() + 1e9 })],
  ]);
  const { offline, fixture, records } = setup(entries);
  fixture.storage.getAllKeys = async () => [...entries.keys()].sort();
  const started: string[] = [];
  const release = new Map<string, () => void>();
  fixture.request = (route, { signal } = {}) => new Promise((resolve, reject) => {
    const id = decodeURIComponent(route.split('/')[3]);
    started.push(id);
    release.set(id, () => resolve(prepared));
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });

  await offline.saveOffline(base, user, items('a-new')[0], 'New');
  await until(() => started.length === 2);
  assert.deepEqual(Array.from(offline.activeDownloads(base, user), job => job.id), ['z-seeded', 'a-new']);
  assert.deepEqual(started, ['z-seeded', 'a-new']);

  release.get('z-seeded')!();
  release.get('a-new')!();
  await until(async () => (await records()).every(record => record.complete) && !fixture.holds);
});

test('sidecar subtitle files are saved as caption VTTs and listed in saved info, while old saves without files keep working', async () => {
  const { offline, fixture, entries, texts } = setup();
  const english = { id: 42, language: 'en', title: 'Subtitle file', codec: 'srt', forced: false, sdh: false };
  const broken = { id: 99, language: 'und', title: 'Broken', codec: 'srt', forced: false, sdh: false };
  Object.assign(fixture.info, {
    embedded: [{ index: 1, language: 'de', title: 'German', text: true }],
    uploaded: [{ id: 4, language: 'pl', name: 'Polish' }],
    files: [english, broken],
  });
  const sidecarVtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSidecar line';
  fixture.fetch = async url => {
    if (url.endsWith('/subtitles/e1')) return new Response('WEBVTT embedded');
    if (url.endsWith('/subtitles/u4')) return new Response('WEBVTT uploaded');
    if (url.endsWith('/subtitles/f42')) return new Response(sidecarVtt);
    if (url.endsWith('/subtitles/f99')) return new Response('unreadable', { status: 422 });
    return media();
  };
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(() => !fixture.holds);

  const [raw] = entries.values(), row = JSON.parse(raw);
  assert.ok(!raw.includes('Sidecar line') && !raw.includes('Subtitle file'));
  assert.deepEqual(row.info.files, []);

  const saved = (await offline.savedTitle(base, user, 'one'))!;
  assert.deepEqual(plain(saved.info.files), [english]);
  assert.equal(texts.get(`${saved.uri}.caption-20042.vtt`), sidecarVtt);
  assert.ok(!texts.has(`${saved.uri}.caption-20099.vtt`));
  assert.deepEqual([
    await offline.savedCaption(saved, 1),
    await offline.savedCaption(saved, uploadSubtitleIndex(4)),
    await offline.savedCaption(saved, sidecarSubtitleIndex(42)),
  ], ['WEBVTT embedded', 'WEBVTT uploaded', sidecarVtt]);
  assert.deepEqual(plain(subtitleTracks(saved.info).map(track => [track.index, track.language, track.title, track.text])), [
    [1, 'de', 'German', true],
    [uploadSubtitleIndex(4), 'pl', 'Polish', true],
    [sidecarSubtitleIndex(42), 'en', 'Subtitle file', true],
  ]);

  // An older saved info file written without a `files` field still loads and lists its other tracks.
  const legacyInfo = JSON.parse(texts.get(saved.uri + '.info.json')!);
  delete legacyInfo.files;
  texts.set(saved.uri + '.info.json', JSON.stringify(legacyInfo));
  const legacySaved = (await offline.savedTitle(base, user, 'one'))!;
  assert.equal(legacySaved.info.files, undefined);
  assert.deepEqual(plain(subtitleTracks(legacySaved.info).map(track => track.index)), [1, uploadSubtitleIndex(4)]);

  // Disk budget reserves room for sidecar subtitle files too.
  const tight = setup();
  Object.assign(tight.fixture, { free: 1024 });
  Object.assign(tight.fixture.info, { files: [english] });
  await tight.offline.saveOffline(base, user, items('tight')[0], 'Tight');
  await until(async () => /Not enough storage/.test((await tight.records())[0]?.error ?? ''));
});

test('older saves with caption-10005.vtt still load uploaded captions, and high upload ids stay separate from sidecars', async () => {
  const { offline, fixture, entries, files, texts } = setup();
  await offline.saveOffline(base, user, items('legacy')[0], 'Legacy');
  await until(() => !fixture.holds);
  const saved = (await offline.savedTitle(base, user, 'legacy'))!;

  // Seed an existing pre-fix save: info.json lists uploaded id 5 and disk holds caption-10005.vtt.
  texts.set(saved.uri + '.info.json', JSON.stringify({
    duration: 5, directPlay: true, audio: [], embedded: [],
    uploaded: [{ id: 5, language: 'pl', name: 'Polish' }],
  }));
  files.set(`${saved.uri}.caption-10005.vtt`, 1);
  texts.set(`${saved.uri}.caption-10005.vtt`, 'WEBVTT legacy upload 5');

  const reloaded = (await offline.savedTitle(base, user, 'legacy'))!;
  const [uploadedTrack] = subtitleTracks(reloaded.info);
  assert.equal(uploadedTrack.index, uploadSubtitleIndex(5));
  assert.equal(await offline.savedCaption(reloaded, uploadedTrack.index), 'WEBVTT legacy upload 5');

  // An uncompacted 0.8.0 inline save with text["10005"] also resolves under the new uploaded index.
  const scope = offlineStorage.offlineAccount(base, user), key = offlineStorage.offlineMediaPrefix(scope) + 'inline';
  files.set(saved.uri, 3);
  entries.set(key, JSON.stringify({
    id: 'inline', title: 'Inline', size: 3, have: 3, complete: true, uri: saved.uri, version,
    info: { duration: 5, directPlay: true, audio: [], embedded: [], uploaded: [{ id: 5, language: 'pl', name: 'Polish' }] },
    text: { 10005: 'WEBVTT inline upload 5' },
  }));
  const inlineSaved = (await offline.savedTitle(base, user, 'inline'))!;
  assert.equal(await offline.savedCaption(inlineSaved, uploadSubtitleIndex(5)), 'WEBVTT inline upload 5');

  // New save with upload id 10042 and sidecar id 42 writes distinct digits-only files and never falls back onto the sidecar.
  const fresh = setup();
  Object.assign(fresh.fixture.info, {
    embedded: [],
    uploaded: [{ id: 10_042, language: 'pl', name: 'High upload' }],
    files: [{ id: 42, language: 'en', title: 'Sidecar', codec: 'srt', forced: false, sdh: false }],
  });
  fresh.fixture.fetch = async url => {
    if (url.endsWith('/subtitles/u10042')) return new Response('WEBVTT high upload');
    if (url.endsWith('/subtitles/f42')) return new Response('WEBVTT sidecar 42');
    return media();
  };
  await fresh.offline.saveOffline(base, user, items('both')[0], 'Both');
  await until(() => !fresh.fixture.holds);
  const both = (await fresh.offline.savedTitle(base, user, 'both'))!;
  const uploadPath = `${both.uri}.caption-${uploadSubtitleIndex(10_042)}.vtt`;
  const sidecarPath = `${both.uri}.caption-${sidecarSubtitleIndex(42)}.vtt`;
  assert.equal(fresh.texts.get(uploadPath), 'WEBVTT high upload');
  assert.equal(fresh.texts.get(sidecarPath), 'WEBVTT sidecar 42');
  assert.equal(await fresh.offline.savedCaption(both, uploadSubtitleIndex(10_042)), 'WEBVTT high upload');
  assert.equal(await fresh.offline.savedCaption(both, sidecarSubtitleIndex(42)), 'WEBVTT sidecar 42');

  // If the uploaded caption file is absent, fallback must not silently return the colliding sidecar file.
  fresh.files.delete(uploadPath); fresh.texts.delete(uploadPath);
  assert.equal(await fresh.offline.savedCaption(both, uploadSubtitleIndex(10_042)), '');

  // Remove cleans up both digits-only caption files.
  fresh.files.set(uploadPath, 1);
  await fresh.offline.removeOffline(base, user, 'both');
  assert.deepEqual([...fresh.files.keys()], []);
});

async function seedAccount(storage: ReturnType<typeof setup>['storage'], account = user) {
  await storage.saveServer(base);
  await storage.rememberLibrary(base, { user: account, items: [], progress: {}, folders: [], preferences: {} } as never);
}

test('blocking on Wi-Fi schedules background resume, unblocking keeps it scheduled until idle, and clearing or signing out cancels it', async () => {
  const { offline, storage, fixture, records } = setup();
  await seedAccount(storage);
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);

  // Blocking schedules background work; pausing the last blocked save cancels it.
  await offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(fixture.wifiScheduled, true);
  await offline.pauseOffline(base, user, 'one');
  assert.equal(fixture.wifiScheduled, false);

  // Removing the last blocked save cancels it.
  await offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(fixture.wifiScheduled, true);
  await offline.removeOffline(base, user, 'one');
  assert.equal(fixture.wifiScheduled, false);

  // Cancelling the last blocked batch cancels it.
  await offline.saveOfflineBatch(base, user, items('a', 'b'), nameOf);
  assert.equal(fixture.wifiScheduled, true);
  const batch = (await records())[0].batch!;
  await offline.cancelBatch(base, user, batch);
  assert.equal(fixture.wifiScheduled, false);

  // Disabling Wi-Fi-only while blocked cancels it and finishes the save.
  await offline.saveOffline(base, user, items('two')[0], 'Two');
  assert.equal(fixture.wifiScheduled, true);
  await offline.setWifiOnly(base, user, false);
  await until(async () => (await records()).find(record => record.id === 'two')?.complete === true);
  assert.equal(fixture.wifiScheduled, false);

  // Unblocking when Wi-Fi returns keeps WorkManager scheduled while the save runs, then clearWifiWait cancels it once idle.
  let releaseThree = () => {};
  const defaultRequest = fixture.request;
  fixture.request = () => new Promise(resolve => { releaseThree = () => resolve(prepared); });
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('three')[0], 'Three');
  assert.equal(fixture.wifiScheduled, true);
  fixture.network('WIFI');
  await until(() => offline.activeDownloads(base, user).length === 1);
  assert.equal(offline.waitingForWifi(base, user), false);
  assert.equal(fixture.wifiScheduled, true);
  releaseThree();
  await until(async () => (await records()).find(record => record.id === 'three')?.complete === true && !fixture.holds);
  assert.equal(fixture.wifiScheduled, false);
  fixture.request = defaultRequest;

  // Signing out cancels it (both while blocked and on a cold instance with no in-memory queue).
  fixture.network('CELLULAR');
  await offline.saveOffline(base, user, items('four')[0], 'Four');
  assert.equal(fixture.wifiScheduled, true);
  await offline.forgetOfflineAccount(base);
  assert.equal(fixture.wifiScheduled, false);
  assert.equal(offline.waitingForWifi(base, user), false);

  const cold = setup();
  await cold.offline.forgetOfflineAccount(base);
  assert.deepEqual(cold.fixture.wifiWork, ['cancel']);
});

test('resumeWaitingForWifi resumes a blocked queue in the background and resolves when idle or blocked again', async () => {
  const first = setup();
  await seedAccount(first.storage);
  first.fixture.network('CELLULAR');
  await first.offline.setWifiOnly(base, user, true);
  await first.offline.saveOfflineBatch(base, user, items('one', 'two', 'three'), nameOf);
  assert.equal(first.fixture.wifiScheduled, true);
  assert.equal(first.offline.activeDownloads(base, user).length, 0);

  // Simulate a killed app woken by WorkManager once unmetered Wi-Fi is back.
  const woken = setup(new Map(first.entries));
  const release = new Map<string, () => void>();
  woken.fixture.request = (route, { signal } = {}) => new Promise((resolve, reject) => {
    const id = decodeURIComponent(route.split('/')[3]);
    release.set(id, () => resolve(prepared));
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  let resolved = false;
  const task = woken.offline.resumeWaitingForWifi().then(() => { resolved = true; });
  await until(() => release.has('one') && release.has('two'));
  assert.equal(resolved, false);
  assert.deepEqual(woken.fixture.wifiWork, []);

  // Complete all three titles across slots; the headless task resolves and cancels only once the whole queue is idle.
  release.get('one')!();
  await until(() => release.has('three'));
  assert.equal(resolved, false);
  assert.deepEqual(woken.fixture.wifiWork, []);
  release.get('two')!();
  release.get('three')!();
  await task;
  assert.equal(resolved, true);
  assert.deepEqual(woken.fixture.wifiWork, ['cancel']);
  assert.deepEqual((await woken.records()).map(record => record.complete), [true, true, true]);

  // If Wi-Fi drops mid-download, resumeWaitingForWifi reschedules and resolves once aborted jobs clean up.
  const interrupted = setup(new Map(first.entries));
  const signals: AbortSignal[] = [];
  interrupted.fixture.request = (_, { signal } = {}) => new Promise((_, reject) => {
    signals.push(signal!);
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });
  let blockedDone = false;
  const blockedTask = interrupted.offline.resumeWaitingForWifi().then(() => { blockedDone = true; });
  await until(() => signals.length === 2);
  assert.equal(blockedDone, false);
  interrupted.fixture.network('CELLULAR');
  await blockedTask;
  assert.equal(blockedDone, true);
  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(interrupted.offline.activeDownloads(base, user).length, 0);
  assert.equal(interrupted.offline.waitingForWifi(base, user), true);
  assert.equal(interrupted.fixture.wifiScheduled, true);
});

test('resumeWaitingForWifi reschedules without starting on non-Wi-Fi networks or errors, and skips signed-out accounts', async () => {
  const seed = setup();
  await seedAccount(seed.storage);
  seed.fixture.network('CELLULAR');
  await seed.offline.setWifiOnly(base, user, true);
  await seed.offline.saveOffline(base, user, items('one')[0], 'One');

  // If Wi-Fi dropped before the headless task ran (or on API 24-27 unmetered non-Wi-Fi), re-enqueue without starting transfers.
  for (const [type, isMetered] of [['ETHERNET', false], ['CELLULAR', false], ['WIFI', true], ['NONE', false]] as const) {
    const nonWifi = setup(new Map(seed.entries));
    let requests = 0;
    nonWifi.fixture.request = async () => { requests++; return prepared; };
    nonWifi.fixture.network(type, isMetered, false);
    await nonWifi.offline.resumeWaitingForWifi();
    assert.equal(requests, 0);
    assert.deepEqual(nonWifi.fixture.wifiWork, ['schedule']);
    assert.equal(nonWifi.fixture.wifiScheduled, true);
    assert.equal(nonWifi.offline.activeDownloads(base, user).length, 0);
  }

  // Storage failure inside resumeWaitingForWifi logs, reschedules, and resolves cleanly.
  const failing = setup(new Map(seed.entries));
  failing.fixture.storage.getAllKeys = async () => { throw new Error('Storage unavailable'); };
  const warn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args) => { warnings.push(args); };
  try {
    await failing.offline.resumeWaitingForWifi();
  } finally {
    console.warn = warn;
  }
  assert.equal(failing.fixture.wifiScheduled, true);
  assert.equal(warnings.length, 1);

  // Signing out mid-run (while resumeWaitingForWifi is loading the saved server) cancels and resumes nothing for the signed-out account.
  const midSignOut = setup(new Map(seed.entries));
  let requests = 0;
  midSignOut.fixture.request = async () => { requests++; return prepared; };
  const origGetItem = midSignOut.fixture.storage.getItem;
  let releaseServer = () => {}, readingServer = false;
  midSignOut.fixture.storage.getItem = async key => {
    if (key === 'matro.server') {
      readingServer = true;
      await new Promise<void>(resolve => { releaseServer = resolve; });
    }
    return origGetItem(key);
  };
  const run = midSignOut.offline.resumeWaitingForWifi();
  await until(() => readingServer);
  await midSignOut.offline.forgetOfflineAccount(base);
  releaseServer();
  await run;
  assert.equal(requests, 0);
  assert.equal(midSignOut.offline.activeDownloads(base, user).length, 0);
  assert.equal((await midSignOut.records())[0]?.complete, false);
  assert.equal(midSignOut.fixture.wifiScheduled, false);
});

test('resumeWaitingForWifi cancels when there is no account or nothing waiting, and hands off immediately when active', async () => {
  // No saved server / account -> cancel and resolve.
  const empty = setup();
  await empty.offline.resumeWaitingForWifi();
  assert.deepEqual(empty.fixture.wifiWork, ['cancel']);

  // Saved account with nothing pending -> cancel and resolve.
  const idle = setup();
  await seedAccount(idle.storage);
  await idle.offline.resumeWaitingForWifi();
  assert.equal(idle.fixture.wifiScheduled, false);
  assert.ok(idle.fixture.wifiWork.includes('cancel'));

  // Active UI -> trigger resumeInterrupted and resolve without waiting for transfers to finish.
  const active = setup();
  await seedAccount(active.storage);
  active.fixture.network('CELLULAR');
  await active.offline.setWifiOnly(base, user, true);
  await active.offline.saveOffline(base, user, items('one')[0], 'One');
  const next = setup(new Map(active.entries));
  next.fixture.setAppState('active');
  let finish = () => {};
  next.fixture.request = () => new Promise(resolve => { finish = () => resolve(prepared); });
  await next.offline.resumeWaitingForWifi();
  assert.equal(next.offline.activeDownloads(base, user).length, 1);
  finish();
  await until(async () => (await next.records())[0]?.complete === true);

  // Becoming active mid-download resolves the background waiter immediately while downloads keep running.
  const handoff = setup(new Map(active.entries));
  let finishHandoff = () => {};
  handoff.fixture.request = () => new Promise(resolve => { finishHandoff = () => resolve(prepared); });
  let handedOff = false;
  const waiting = handoff.offline.resumeWaitingForWifi().then(() => { handedOff = true; });
  await until(() => handoff.offline.activeDownloads(base, user).length === 1);
  assert.equal(handedOff, false);
  handoff.fixture.setAppState('active');
  await waiting;
  assert.equal(handedOff, true);
  assert.equal(handoff.offline.activeDownloads(base, user).length, 1);
  finishHandoff();
  await until(async () => (await handoff.records())[0]?.complete === true);
});

test('overlapping resumeWaitingForWifi and resumeInterrupted calls do not double-start transfers', async () => {
  const seed = setup();
  await seedAccount(seed.storage);
  seed.fixture.network('CELLULAR');
  await seed.offline.setWifiOnly(base, user, true);
  await seed.offline.saveOfflineBatch(base, user, items('one', 'two'), nameOf);

  const woken = setup(new Map(seed.entries));
  const started: string[] = [];
  const release = new Map<string, () => void>();
  woken.fixture.request = (route, { signal } = {}) => new Promise((resolve, reject) => {
    const id = decodeURIComponent(route.split('/')[3]);
    started.push(id);
    release.set(id, () => resolve(prepared));
    signal!.addEventListener('abort', () => reject(new Error('Cancelled.')));
  });

  const firstCall = woken.offline.resumeWaitingForWifi();
  await until(() => started.length === 2);
  const secondCall = woken.offline.resumeWaitingForWifi();
  await woken.offline.resumeInterrupted(base, user);
  assert.deepEqual(started, ['one', 'two']);
  assert.equal(woken.offline.activeDownloads(base, user).length, 2);

  release.get('one')!();
  release.get('two')!();
  await Promise.all([firstCall, secondCall]);
  assert.deepEqual(started, ['one', 'two']);
  assert.deepEqual((await woken.records()).map(record => record.complete), [true, true]);
});

test('missing native Wi-Fi resume functions on an older APK do not crash', async () => {
  const { offline, storage, fixture, records } = setup(undefined, undefined, undefined, { nativeWifiResume: false });
  await seedAccount(storage);
  fixture.network('CELLULAR');
  await offline.setWifiOnly(base, user, true);
  await offline.saveOffline(base, user, items('one')[0], 'One');
  assert.equal(offline.waitingForWifi(base, user), true);
  fixture.network('WIFI');
  await offline.resumeWaitingForWifi();
  assert.equal((await records())[0]?.complete, true);
  await offline.forgetOfflineAccount(base);
});

const episodes = (...ids: string[]) => ids.map((id, index) => ({ ...items(id)[0], episode: index + 1 }));
const libraryOf = (...ids: string[]) => ({ user, items: episodes(...ids), progress: {}, metadata: {} }) as unknown as client.Library;
const ROOM = 100 * 1024 ** 3; // Far above the 1 GB guess for an episode of unknown size.
const keep = (count: number, capBytes: number | null = null) => ({ rules: { show: { keep: count, removeWatched: false } }, capBytes });
const smartRow = (entries: Map<string, string>) => JSON.parse(entries.get(offlineStorage.smartKey(offlineStorage.offlineAccount(base, user))) ?? 'null');
const skippedIds = (entries: Map<string, string>) => Object.keys(smartRow(entries)?.skipped ?? {}).sort();
const hang = (_: string, { signal }: { signal?: AbortSignal } = {}) => new Promise<typeof prepared>((_, reject) => { signal!.addEventListener('abort', () => reject(new Error('Cancelled.'))); });
const ids = async (records: () => Promise<{ id: string }[]>) => plain((await records()).map(record => record.id).sort()) as string[];

/** A show with a keep rule whose first episodes are queued as smart saves and never finish preparing. */
async function smartQueue(count = 2) {
  const context = setup(), { fixture, smart } = context;
  fixture.request = hang;
  await smart.saveSmart(base, user, keep(count));
  const reconcile = (settings = keep(count)) => smart.reconcileSmart(base, libraryOf('e1', 'e2', 'e3'), settings, () => true);
  await reconcile();
  return { ...context, reconcile };
}

test('waiting saves list in queue order, not storage key order', async () => {
  const { offline, fixture, records } = setup();
  fixture.request = hang;
  await offline.saveOfflineBatch(base, user, items('c', 'a', 'd', 'b'), nameOf);
  const stored = (await records()).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(plain(offline.pendingInQueueOrder(stored).map(record => record.id)), ['c', 'a', 'd', 'b']);
  await offline.cancelBatch(base, user, stored[0].batch!);
});

test('a replacement takes its own place in the queue order, and a row without an order lists last', () => {
  const { offline } = setup();
  const row = (id: string, queueOrder?: number) => ({ id, title: id, size: 0, have: 0, complete: false, queueOrder });
  const rows = [row('old'), row('second', 2), { ...row('movie'), complete: true, replacement: row('movie', 1) }, { ...row('done'), complete: true }];
  assert.deepEqual(plain(offline.pendingInQueueOrder(rows).map(record => record.id)), ['movie', 'second', 'old']);
});

test('mobile download rows overlay jobs in queue order and append jobs awaiting a stored row', () => {
  const { offline } = setup();
  const row = (id: string, queueOrder: number) => ({ id, title: id, size: 0, have: 0, complete: false, queueOrder });
  const downloads = offline.pendingInQueueOrder([row('newer', 2), row('older', 1)]);
  const job = { id: 'newer', have: 5 }, jobOnly = { id: 'newest', have: 0 };
  const rows = offlineRows(downloads, [jobOnly, job], job => job.id);
  assert.deepEqual(plain(rows.map(row => row.id)), ['older', 'newer', 'newest']);
  assert.equal(rows[1].job, job);
  assert.equal(rows[2].record, undefined);
});

test('cancelling a smart batch skips its episodes, so smart saves do not bring them back', async () => {
  const { offline, entries, records, reconcile } = await smartQueue();
  assert.deepEqual(await ids(records), ['e1', 'e2']);
  await offline.cancelBatch(base, user, 'smart:show');
  assert.deepEqual(smartRow(entries), { ...keep(2), skipped: { e1: 'smart:show', e2: 'smart:show' } });
  await reconcile();
  assert.deepEqual(await ids(records), []);
});

test('a cap change keeps skipped episodes, while changing or stopping the show rule brings them back, as on the web', async () => {
  const { offline, fixture, smart, entries, records, reconcile } = await smartQueue();
  await offline.cancelBatch(base, user, 'smart:show');
  const key = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user));
  const row = smartRow(entries);
  entries.set(key, JSON.stringify({ ...row, skipped: { ...row.skipped, other: 'smart:elsewhere' } }));

  await smart.saveSmart(base, user, keep(2, ROOM));
  assert.deepEqual(skippedIds(entries), ['e1', 'e2', 'other']);
  await smart.saveSmart(base, user, { rules: { show: { removeWatched: false, keep: 2 } }, capBytes: ROOM });
  assert.deepEqual(skippedIds(entries), ['e1', 'e2', 'other']);
  await reconcile(keep(2, ROOM));
  assert.deepEqual(await ids(records), []);

  await smart.saveSmart(base, user, keep(3, ROOM));
  assert.deepEqual(skippedIds(entries), ['other']);
  fixture.request = hang;
  await reconcile(keep(3, ROOM));
  assert.deepEqual(await ids(records), ['e1', 'e2', 'e3']);
  await offline.cancelBatch(base, user, 'smart:show');
  await smart.saveSmart(base, user, { rules: {}, capBytes: ROOM });
  assert.deepEqual(skippedIds(entries), ['other']);
});

test('Cancel and Remove on one smart save skip it; smart cleanup and manual saves write no skip', async () => {
  const { offline, entries, records, reconcile } = await smartQueue();
  await offline.removeOffline(base, user, 'e1', { cancel: true });
  assert.deepEqual(skippedIds(entries), ['e1']);
  await offline.removeOffline(base, user, 'e2');
  assert.deepEqual(skippedIds(entries), ['e1', 'e2']);
  await reconcile();
  assert.deepEqual(await ids(records), []);

  const other = setup();
  await other.offline.saveOffline(base, user, items('manual')[0], 'Manual');
  await other.offline.saveOfflineBatch(base, user, items('cleaned'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await other.records()).every(record => record.complete) && !other.fixture.holds);
  await other.offline.removeOffline(base, user, 'manual', { cancel: true });
  await other.offline.removeOffline(base, user, 'manual');
  await other.offline.removeOffline(base, user, 'cleaned', { cancel: true }); // Cancel keeps a finished video.
  await other.offline.removeOffline(base, user, 'cleaned', { smartOnly: true });
  assert.deepEqual([await ids(other.records), smartRow(other.entries)], [[], null]);
});

test('a settings save made while a removal writes its skip loses neither the cap nor the skip', async () => {
  const { offline, fixture, smart, entries } = await smartQueue();
  const key = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user)), { getItem } = fixture.storage;
  let saved: Promise<unknown> | undefined;
  // The settings are saved after the removal has read the row and before it writes it back.
  fixture.storage.getItem = async read => {
    const value = await getItem(read);
    if (read === key && !saved) {
      saved = Promise.all([smart.saveSmart(base, user, keep(2, 50)), smart.saveSmart(base, user, keep(2, ROOM))]);
      await setImmediate();
    }
    return value;
  };
  await offline.removeOffline(base, user, 'e1');
  await saved;
  assert.deepEqual(smartRow(entries), { ...keep(2, ROOM), skipped: { e1: 'smart:show' } });
  await offline.cancelBatch(base, user, 'smart:show');
});

test('a damaged smart setting is replaced by the next save or skip instead of blocking it', async () => {
  const { offline, smart, entries, reconcile } = await smartQueue();
  const key = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user));
  entries.set(key, '{broken');
  await offline.removeOffline(base, user, 'e1');
  assert.deepEqual(skippedIds(entries), ['e1']);
  entries.set(key, '{broken');
  await smart.saveSmart(base, user, keep(1));
  assert.deepEqual(smartRow(entries), { ...keep(1), skipped: {} });
  await reconcile(keep(1));
  await offline.cancelBatch(base, user, 'smart:show');
});

test('a capped smart save cancelled while smart saves are planning it again stays cancelled', async () => {
  const { offline, fixture, smart, entries, records } = setup();
  await smart.saveSmart(base, user, keep(1, 2));
  const reconcile = (cap: number) => smart.reconcileSmart(base, libraryOf('e1'), keep(1, cap), () => true);
  await offline.saveOfflineBatch(base, user, items('e1'), nameOf, { batch: { id: 'smart:show', label: 'Show' } });
  await until(async () => (await records())[0]?.capped === true && !fixture.holds);
  const key = offlineStorage.smartKey(offlineStorage.offlineAccount(base, user)), { getItem } = fixture.storage;
  let cancelled: Promise<void> | undefined;
  fixture.storage.getItem = async read => {
    const value = await getItem(read);
    if (read === key && !cancelled) cancelled = offline.cancelBatch(base, user, 'smart:show');
    return value;
  };
  await reconcile(100);
  await cancelled;
  assert.deepEqual([await ids(records), skippedIds(entries)], [[], ['e1']]);
});

test('a queued smart cleanup keeps a watched video when its rule changes', async () => {
  const { offline, fixture, smart, records } = setup();
  const settings = { rules: { show: { keep: 1, removeWatched: true } }, capBytes: null };
  await smart.saveSmart(base, user, settings);
  await smart.reconcileSmart(base, libraryOf('e1'), settings, () => true);
  await until(async () => (await records())[0]?.complete && !fixture.holds);
  const watched = { ...libraryOf('e1'), progress: { e1: { completed: true } } } as client.Library;

  const gate = Promise.withResolvers<void>();
  const blocked = offline.editQueue(() => gate.promise);
  const update = smart.saveSmart(base, user, keep(1));
  let checks = 0;
  const reconcile = smart.reconcileSmart(base, watched, settings, () => { checks++; return true; });
  await until(() => checks >= 2); // The stale plan has reached the queue.
  gate.resolve();
  await Promise.all([blocked, update, reconcile]);
  assert.ok(await offline.savedTitle(base, user, 'e1'));
});

test('a queued smart save skips the planned episodes when the rule is stopped', async () => {
  const { offline, fixture, smart, records } = setup();
  fixture.request = hang;
  const settings = keep(2);
  await smart.saveSmart(base, user, settings);

  const gate = Promise.withResolvers<void>();
  const blocked = offline.editQueue(() => gate.promise);
  const stopped = smart.saveSmart(base, user, { rules: {}, capBytes: null });
  let checks = 0;
  const reconcile = smart.reconcileSmart(base, libraryOf('e1', 'e2'), settings, () => { checks++; return true; });
  await until(() => checks >= 2);
  gate.resolve();
  await Promise.all([blocked, stopped, reconcile]);
  assert.deepEqual(await ids(records), []);
  await offline.cancelBatch(base, user, 'smart:show');
});

test('a subtitle added on the phone plays from the saved copy, then is swapped for the server track or removed', async () => {
  const { offline, records } = setup();
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await records()).some(record => record.complete));
  const tracks = async () => plain((await offline.savedTitle(base, user, 'one'))!.info.uploaded.map(track => track.id));
  const caption = async (id: number) => offline.savedCaption((await offline.savedTitle(base, user, 'one'))!, uploadSubtitleIndex(id));
  const attach = (key: string, id: number) => offline.changeSavedSubtitles(base, user, 'one', info => attachSubtitle(info, key, { id, language: 'pl', name: key, kind: 'full' }, `WEBVTT ${key}`));
  assert.deepEqual(await Promise.all([attach('a', -1), attach('b', -2)]), [true, true]);
  const [first, second] = await tracks();
  assert.equal(await caption(first), 'WEBVTT a');
  await offline.changeSavedSubtitles(base, user, 'one', (info, read) => reconcileSubtitle(info, 'a', { id: 9, language: 'pl', name: 'a' }, read));
  assert.deepEqual(await tracks(), [second, 9]);
  assert.equal(await caption(9), 'WEBVTT a');
  assert.equal(await caption(first), '', 'the local caption file is gone');
  await offline.changeSavedSubtitles(base, user, 'one', info => detachSubtitle(info, 'b'));
  assert.deepEqual(await tracks(), [9]);
  assert.equal(await offline.changeSavedSubtitles(base, user, 'one', info => detachSubtitle(info, 'b')), false);
  assert.equal(await offline.changeSavedSubtitles(base, user, 'missing', info => ({ info })), false);
});

// The app's own server.ts, storage.ts and subtitle-uploads.ts, with one title saved on the phone and a server in memory.
async function added(uploaded: { id: number; language: string; name: string }[] = []) {
  const made = setup(), { offline, fixture, modules, load, records } = made;
  const sent: { preferences: any }[] = [], request = fixture.fetch;
  fixture.info = { ...fixture.info, uploaded };
  fixture.fetch = async (url, ...rest) => /\/subtitles\/u\d+$/.test(String(url)) ? new Response('WEBVTT') : request(url, ...rest);
  await offline.saveOffline(base, user, items('one')[0], 'One');
  await until(async () => (await records()).some(record => record.complete));
  const library = { user, api: 3, items: items('one'), progress: {}, preferences: { tracks: { show: { off: true } } }, metadata: {} };
  await made.storage.rememberLibrary(base, structuredClone(library));
  // The server: `failure` is what a save answers with; `rows` is every write of the upload queue.
  const app = { failure: undefined as Error | undefined, tries: 0, onSave: async () => {}, rows: [] as string[], library: async () => { throw new Error('offline'); } };
  modules['../../../../packages/core/client/server'] = { ...client, library: () => app.library(),
    writeWatchState: async (_: string, __: number, body: any) => { app.tries++; await app.onSave(); if (app.failure) throw app.failure; sent.push(body); return {}; } };
  const { setItem } = fixture.storage;
  fixture.storage.setItem = async (key, value) => { if (key.startsWith('matro:subtitle-uploads:')) app.rows.push(value); await setItem(key, value); };
  Object.assign(modules, { './pending-writes': pendingWrites, './subtitle-queue': subtitleQueueModule });
  const server = load<typeof import('./server.ts')>(serverCode);
  Object.assign(modules, {
    './server': server, './names': names, './offline-subtitles': offlineSubtitles,
    '../../../../packages/core/client/subtitle-vtt.js': subtitleVtt,
    './admin': { uploadSubtitle: async () => ({ subtitle: { id: 8, language: 'pl', name: 'Mine' } }) },
    './upload-session': { uploadSession: { signal: () => new AbortController().signal, retry: { reset() {} } } },
  });
  const uploads = load<typeof import('./subtitle-uploads.ts')>(uploadsCode);
  const queue = () => uploads.addSubtitle(base, user, true, 'one', { name: 'mine.srt', size: 3,
    text: async () => '1\n00:00:01,000 --> 00:00:02,000\nHi\n', copy: async (to: { uri: string }) => { made.files.set(to.uri, 3); } } as never, { name: 'Mine', language: 'pl', kind: 'full' }, 'show');
  const cached = async () => plain((await made.storage.cachedLibrary(base))!.preferences.tracks!.show);
  const reload = () => made.storage.rememberLibrary(base, structuredClone(library));
  const listed = async () => plain((await offline.savedTitle(base, user, 'one'))!.info.uploaded.map(track => track.id));
  return { ...made, client: app, server, uploads, library, sent, queue, cached, reload, listed };
}

test('a subtitle added online is still the choice in the offline library before it loads again', async () => {
  const { server, library, cached } = await added();
  await server.updateWatchOptions(base, library as never, { preferences: { tracks: { show: { added: { one: 7 } } } } });
  assert.deepEqual(await cached(), { off: true, added: { one: 7 } });
});

// Bug: subtitles turned off without a connection are back on after reconnecting, and the server never hears of it.
test('a track picked offline reaches the server with the next library and holds until the server has it', async () => {
  const { server, storage, library, cached, sent, client: app } = await added();
  const old = { show: { subtitle: { language: 'pl', title: '' }, added: { one: 7 } } };
  const online = () => { app.library = async () => structuredClone({ ...library, preferences: { tracks: old } }) as never; };
  online();
  await storage.rememberPreferences(base, user, { tracks: { show: { off: false, subtitle: { language: 'en', title: '' }, added: { one: 9 } } } });
  await storage.rememberPreferences(base, user, { tracks: { show: { off: true, subtitle: null, added: { one: null } } } });
  const picked = { off: true, subtitle: null };
  app.failure = new client.ServerError('Down', 500);
  assert.deepEqual(plain((await server.library(base)).preferences.tracks!.show), picked, 'the send failed: the library still loads, with the pick');
  assert.deepEqual(await cached(), picked);
  assert.equal(sent.length, 0);
  app.failure = undefined;
  assert.deepEqual(plain((await server.library(base)).preferences.tracks!.show), picked);
  assert.deepEqual(plain(sent), [{ preferences: { tracks: { show: { ...picked, added: { one: null } } } } }]);
  assert.deepEqual(plain((await server.library(base)).preferences.tracks!.show), old.show, 'delivered: from now on the server decides');
  assert.equal(sent.length, 1);
});

// Bug: a track picked while the library loads jumps back to the server's older one until the next load.
test('a track picked while the library loads is in it, whether the server has it already or not', async () => {
  const { server, storage, library, cached, client: app } = await added();
  const pick = (id: number) => ({ tracks: { show: { off: false, added: { one: id } } } });
  // Picked and taken by the server while it was still sending the older library, every time it was asked.
  app.library = async () => { await server.updateWatchOptions(base, library as never, { preferences: pick(7) }); return structuredClone(library) as never; };
  assert.deepEqual(plain((await server.library(base)).preferences.tracks!.show), pick(7).tracks.show);
  assert.deepEqual(await cached(), pick(7).tracks.show);
  // Picked after the library arrived, while an earlier pick was being sent.
  app.library = async () => structuredClone(library) as never;
  await storage.rememberPreferences(base, user, pick(8));
  app.onSave = async () => { app.onSave = async () => {}; await storage.rememberPreferences(base, user, pick(9)); };
  assert.deepEqual(plain((await server.library(base)).preferences.tracks!.show), pick(9).tracks.show);
});

// Bug: a pick the server cannot take is sent with every library load for good, and hides what the server has.
test('a pick the server refuses, or keeps failing on, is given up', async () => {
  const { server, storage, library, client: app } = await added();
  app.library = async () => structuredClone(library) as never;
  const pick = () => storage.rememberPreferences(base, user, { tracks: { show: { off: false, added: { one: 9 } } } });
  const loads = async (error: Error) => {
    app.failure = error; app.tries = 0;
    await pick();
    for (let n = 0; n < 12; n++) await server.library(base);
    return [app.tries, plain((await server.library(base)).preferences.tracks!.show)];
  };
  assert.deepEqual(await loads(new client.ServerError('Bad preferences.', 400)), [1, { off: true }]);
  assert.deepEqual(await loads(new client.ServerError('Broken', 500)), [5, { off: true }]);
});

// Bug: the app is killed while a file is being added or its choice is being saved, and the file is never the choice.
test('a file whose adding or uploading was cut off is still the choice', async () => {
  const { uploads, queue, cached, entries, server, library, sent, client: app } = await added();
  app.library = async () => structuredClone(library) as never;
  const { local } = await queue();
  // Killed right after the file was copied: the last write of the queue row is missing.
  const key = [...entries.keys()].find(name => name.startsWith('matro:subtitle-uploads:'))!;
  const [first] = app.rows, [row] = JSON.parse(entries.get(key)!);
  assert.equal(JSON.parse(first)[0].local, local, 'the row knows its choice from its first write');
  entries.set(key, first);
  // Killed while the choice was being sent: nothing after that ran.
  app.failure = new TypeError('Network request failed');
  await uploads.subtitleQueue(base, user).flush();
  assert.deepEqual((await cached()).added, { one: 8 });
  app.failure = undefined;
  assert.deepEqual(plain((await server.library(base)).preferences.tracks!.show.added), { one: 8 });
  assert.deepEqual(plain(sent), [{ preferences: { tracks: { show: { added: { one: 8 } } } } }]);
  assert.ok(row.key);
});

test('a file added while offline is the choice at once, survives a reload and moves to the server id', async () => {
  const { uploads, queue, cached, reload, sent } = await added();
  const { local } = await queue();
  assert.deepEqual((await cached()).added, { one: local });
  await reload(); // The server cannot know about it yet.
  assert.deepEqual((await cached()).added, { one: local });
  await uploads.subtitleQueue(base, user).flush();
  assert.deepEqual(plain(sent), [{ preferences: { tracks: { show: { added: { one: 8 } } } } }]);
  assert.deepEqual((await cached()).added, { one: 8 });
});

test('another pick made while a file waits to upload is not overwritten by it, and the server never sees a local id', async () => {
  const { server, uploads, library, queue, cached, sent } = await added();
  const { local } = await queue();
  await server.updateWatchOptions(base, library as never, { preferences: { tracks: { show: { added: { one: local! } } } } });
  await server.updateWatchOptions(base, library as never, { preferences: { tracks: { show: { off: true, added: { one: null } } } } });
  await uploads.subtitleQueue(base, user).flush();
  assert.deepEqual(plain(sent.map(body => body.preferences.tracks.show.added)), [{ one: null }, { one: null }]);
  assert.equal((await cached()).added, undefined);
});

test('a discarded file is no longer the choice, also after a reload', async () => {
  const { uploads, queue, cached, reload } = await added();
  await queue();
  const waiting = uploads.subtitleQueue(base, user);
  await waiting.discard((await waiting.list())[0].key);
  await reload();
  assert.deepEqual(await cached(), { off: true });
});

test('a queue change is announced once the saved library has the server id, which the open app then reads', async () => {
  const { uploads, queue, cached } = await added();
  await queue();
  const seen: unknown[] = [], waiting = uploads.subtitleQueue(base, user);
  waiting.onChange(() => { seen.push(cached()); });
  await waiting.flush();
  assert.deepEqual((await seen.at(-1) as any).added, { one: 8 });
});

test('a saved copy forgets what was deleted, here or on the server, and keeps a file still waiting to upload', async () => {
  const { uploads, queue, listed } = await added([{ id: 7, language: 'en', name: 'Mine' }, { id: 9, language: 'en', name: 'Mine' }]);
  const { local } = await queue();
  await uploads.dropUnlisted(base, user, 'one', { uploaded: [{ id: 9, language: 'en', name: 'Mine' }] } as never);
  assert.deepEqual(await listed(), [9, local]);
  await uploads.forgetOnPhone(base, user, 9);
  assert.deepEqual(await listed(), [local]);
});
