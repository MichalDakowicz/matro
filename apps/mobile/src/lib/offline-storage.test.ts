import test from 'node:test';
import assert from 'node:assert/strict';
import { activeOfflineAccountKey, migrateOfflineAccount, offlineAccount, offlineKeepKey, offlineLibraryKey, offlineMediaPrefix, savesNeedingAttention } from './offline-storage.ts';

const base = 'https://matro.example:8484';
const identity = { id: 7, username: 'viewer', role: 'viewer' };
const unkeyed = encodeURIComponent(base + ':account:7:viewer');
const testBuild = encodeURIComponent(base + ':account-v2:legacy:7:viewer');
const memory = (entries: readonly (readonly [string, string])[]) => {
  const disk = new Map<string, string>(entries);
  let writingFails = false;
  return {
    disk, fail: (value: boolean) => { writingFails = value; },
    getAllKeys: async () => [...disk.keys()],
    getItem: async (key: string) => disk.get(key) ?? null,
    multiGet: async (keys: string[]) => keys.map(key => [key, disk.get(key) ?? null] as const),
    multiSet: async (entries: [string, string][]) => {
      const partial = writingFails ? entries.slice(0, 1) : entries;
      for (const [key, value] of partial) disk.set(key, value);
      if (writingFails) throw new Error('Write failed');
    },
    multiRemove: async (keys: string[]) => { for (const key of keys) disk.delete(key); }
  };
};

test('an unkeyed server keeps the 0.7.12 scope, so earlier saves stay listed without moving', async () => {
  assert.equal(offlineAccount(base, identity), unkeyed);
  const saved = JSON.stringify({ id: 'clip', uri: 'file:///documents/legacy/clip.mp4', complete: true });
  const old = [[activeOfflineAccountKey(base), unkeyed], [offlineMediaPrefix(unkeyed) + 'clip', saved]] as const;
  const store = memory(old);
  await migrateOfflineAccount(store, base, identity);
  assert.deepEqual([...store.disk], old);
});

test('an unkeyed server adopts saves a test build wrote under account-v2:legacy and keeps conflicting records', async () => {
  const kept = JSON.stringify({ id: 'clip', complete: true }), duplicate = JSON.stringify({ id: 'clip', complete: false });
  const store = memory([
    [activeOfflineAccountKey(base), testBuild],
    [offlineLibraryKey(testBuild), JSON.stringify({ user: identity, items: [] })],
    [offlineMediaPrefix(unkeyed) + 'clip', kept],
    [offlineMediaPrefix(testBuild) + 'clip', duplicate],
    [offlineMediaPrefix(testBuild) + 'fresh', 'fresh record'],
    [`matro:recovery:v2:${testBuild}`, 'pending'],
  ]);
  await migrateOfflineAccount(store, base, identity);
  assert.equal(store.disk.get(activeOfflineAccountKey(base)), unkeyed);
  assert.equal(store.disk.get(offlineMediaPrefix(unkeyed) + 'clip'), kept);
  assert.equal(store.disk.get(offlineMediaPrefix(testBuild) + 'clip'), duplicate, 'a conflicting record is never dropped');
  assert.equal(store.disk.get(offlineMediaPrefix(unkeyed) + 'fresh'), 'fresh record');
  assert.equal(store.disk.has(offlineMediaPrefix(testBuild) + 'fresh'), false);
  assert.equal(store.disk.get(`matro:recovery:v2:${unkeyed}`), 'pending');
  assert.ok(store.disk.has(offlineLibraryKey(unkeyed)));
});

test('native migrates legacy offline metadata and recovery only after the server confirms the account', async () => {
  const user = { ...identity, accountKey: 'original', legacyScope: true } as const;
  const replacement = { ...identity, accountKey: 'replacement' };
  const from = unkeyed, to = offlineAccount(base, user);
  const active = activeOfflineAccountKey(base);
  const saved = JSON.stringify({ id: 'clip', uri: 'file:///documents/legacy/clip.mp4', complete: true });
  const progress = JSON.stringify({ position: 25, duration: 100, updated: 42 });
  const old = [
    [active, from],
    [offlineLibraryKey(from), JSON.stringify({ user: identity, items: [{ id: 'clip' }] })],
    [offlineMediaPrefix(from) + 'clip', saved],
    [offlineMediaPrefix(from) + 'newer', 'old record'],
    [offlineMediaPrefix(testBuild) + 'later', 'test build record'],
    [`matro:recovery:v1:${from}:clip`, progress],
    [offlineMediaPrefix(to) + 'newer', 'new record']
  ] as const;
  const store = memory(old);
  store.fail(true);

  await migrateOfflineAccount(store, base, replacement);
  assert.deepEqual([...store.disk], old);
  await assert.rejects(migrateOfflineAccount(store, base, user), /Write failed/);
  for (const [key, value] of old) assert.equal(store.disk.get(key), value);

  store.fail(false);
  await migrateOfflineAccount(store, base, user);
  await migrateOfflineAccount(store, base, user);
  const { disk } = store;
  assert.equal(disk.get(active), to);
  assert.deepEqual(JSON.parse(disk.get(offlineLibraryKey(to))!), { user, items: [{ id: 'clip' }] });
  assert.equal(disk.get(offlineMediaPrefix(to) + 'clip'), saved);
  assert.equal(disk.get(offlineMediaPrefix(to) + 'later'), 'test build record');
  assert.equal(disk.get(offlineMediaPrefix(to) + 'newer'), 'new record');
  assert.equal(disk.get(offlineMediaPrefix(from) + 'newer'), 'old record', 'a conflicting record is never dropped');
  assert.equal(disk.get(`matro:recovery:v1:${to}:clip`), progress);
  assert.deepEqual([...disk.keys()].filter(key => key.includes(from) || key.includes(testBuild)), [offlineMediaPrefix(from) + 'newer']);
});

test('a row too big to read is moved only once the native reader reads it, and is never dropped or written over', async () => {
  const user = { ...identity, accountKey: 'original', legacyScope: true } as const, to = offlineAccount(base, user);
  const big = JSON.stringify({ id: 'big', text: 'x'.repeat(64) }), stuck = offlineMediaPrefix(to) + 'stuck';
  const store = memory([
    [offlineMediaPrefix(unkeyed) + 'big', big], [offlineMediaPrefix(unkeyed) + 'small', 'small record'],
    [offlineMediaPrefix(unkeyed) + 'stuck', 'old stuck'], [stuck, big],
  ]);
  const tooBig = (key: string) => (store.disk.get(key)?.length ?? 0) > 32;
  store.getItem = async key => { if (tooBig(key)) throw new Error('Row too big to fit into CursorWindow'); return store.disk.get(key) ?? null; };
  store.multiGet = async () => { throw new Error('Row too big to fit into CursorWindow'); };

  await migrateOfflineAccount(store, base, user);
  assert.equal(store.disk.get(offlineMediaPrefix(unkeyed) + 'big'), big);
  assert.equal(store.disk.has(offlineMediaPrefix(to) + 'big'), false);
  assert.equal(store.disk.get(offlineMediaPrefix(to) + 'small'), 'small record');
  assert.deepEqual([store.disk.get(stuck), store.disk.get(offlineMediaPrefix(unkeyed) + 'stuck')], [big, 'old stuck']);

  await migrateOfflineAccount(store, base, user, async key => store.disk.get(key) ?? null);
  assert.equal(store.disk.get(offlineMediaPrefix(to) + 'big'), big);
  assert.equal(store.disk.has(offlineMediaPrefix(unkeyed) + 'big'), false);
  assert.equal(store.disk.get(stuck), big);

  store.getItem = async () => { throw new Error('disk I/O error (code 10)'); };
  await assert.rejects(migrateOfflineAccount(store, base, user), /disk I\/O/);
});

test('a keep key moves with its row, and stays beside a row that is not moved', async () => {
  const user = { ...identity, accountKey: 'original', legacyScope: true } as const, to = offlineAccount(base, user);
  const store = memory([
    [offlineMediaPrefix(unkeyed) + 'moved', 'row'], [offlineKeepKey(unkeyed, 'moved'), '1'],
    [offlineMediaPrefix(unkeyed) + 'clash', 'old row'], [offlineKeepKey(unkeyed, 'clash'), '1'], [offlineMediaPrefix(to) + 'clash', 'new row'],
  ]);
  await migrateOfflineAccount(store, base, user);
  assert.deepEqual([...store.disk].sort(), [
    [offlineMediaPrefix(to) + 'moved', 'row'], [offlineKeepKey(to, 'moved'), '1'],
    [offlineMediaPrefix(unkeyed) + 'clash', 'old row'], [offlineKeepKey(unkeyed, 'clash'), '1'], [offlineMediaPrefix(to) + 'clash', 'new row'],
  ].sort());
});

test('the Saved badge counts running, waiting and failed saves once, and leaves out finished and paused ones', () => {
  const records = [
    { id: 'done', complete: true }, { id: 'waiting', complete: false }, { id: 'running', complete: false },
    { id: 'paused', complete: false, paused: true }, { id: 'failed', complete: false, paused: true, error: 'Not enough storage' },
  ];
  assert.equal(savesNeedingAttention(records, [{ id: 'running' }, { id: 'fresh' }]), 4);
  assert.equal(savesNeedingAttention([{ id: 'done', complete: true }], []), 0);
});
