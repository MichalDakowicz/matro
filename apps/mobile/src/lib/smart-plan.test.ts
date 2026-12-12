import test from 'node:test';
import assert from 'node:assert/strict';
import { batchesOf, planSmart, NO_SMART, type Held, type SmartSettings } from '../../../../packages/core/client/smart-plan.js';
import type { Item } from '../../../../packages/core/client/server.ts';

const show = (items: Item[]) => ({ show: items.slice().sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0)) });

const GB = 1024 ** 3;
const episode = (number: number, show = 'show'): Item => ({ id: `${show}-${number}`, title: `E${number}`, groupId: show, group: show, kind: 'show', season: 1, episode: number, format: 'MKV' });
const items = [3, 1, 5, 2, 4, 6].map(number => episode(number)), done = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, { position: 1, duration: 1, completed: true, updated: 1 }]));
const keep = (count: number, removeWatched = false, capBytes: number | null = null): SmartSettings => ({ rules: { show: { keep: count, removeWatched } }, capBytes });
const held = (id: string, gb = 1, complete = true, batch = 'smart:show'): Held => ({ id, bytes: gb * GB, complete, batch });
const ids = (list: Item[]) => list.map(item => item.id);
const cut = (number: number): Item => ({ ...episode(number), id: `show-${number}-cut`, episodeEditionGroup: `e${number}`, editionLabel: 'Extended' });
const withCuts = (...numbers: number[]) => items.map(item => numbers.includes(item.episode!) ? { ...item, episodeEditionGroup: `e${item.episode}` } : item).concat(numbers.map(cut));

test('nothing is saved or removed without a rule', () => {
  assert.deepEqual(planSmart({ shows: show(items), progress: done('show-1'), settings: NO_SMART, held: [held('show-1')] }), { save: [], remove: [], capped: 0 });
});
test('keeps the next unwatched episodes in order and skips watched and already saved ones', () => {
  const plan = planSmart({ shows: show(items), progress: done('show-1'), settings: keep(3), held: [held('show-3')] });
  assert.deepEqual(ids(plan.save), ['show-2', 'show-4']);
  assert.deepEqual(plan.remove, []);
});
test('watched episodes go only when the rule says so, and unwatched ones never do', () => {
  const state = { shows: show(items), progress: done('show-1', 'show-2'), held: [held('show-1'), held('show-2'), held('show-5')] };
  assert.deepEqual(planSmart({ ...state, settings: keep(2, false) }).remove, []);
  assert.deepEqual(planSmart({ ...state, settings: keep(2, true) }).remove, ['show-1', 'show-2']);
});
test('watched saves made by hand or by a manual batch are kept', () => {
  const { remove } = planSmart({ shows: show(items), progress: done('show-1', 'show-2'), settings: keep(2, true),
    held: [{ ...held('show-1'), batch: undefined }, held('show-2', 1, true, 'b1')] });
  assert.deepEqual(remove, []);
});
test('watched smart saves that are queued or partially downloaded are kept', () => {
  const { remove } = planSmart({ shows: show(items), progress: done('show-1', 'show-2'), settings: keep(2, true),
    held: [held('show-1', 0, false), held('show-2', 0.5, false)] });
  assert.deepEqual(remove, []);
});
test('a paused or failed record is not saved again', () => {
  assert.deepEqual(planSmart({ shows: show(items), progress: {}, settings: keep(2), held: [held('show-1', 0, false)] }).save.map(item => item.id), ['show-2']);
});
test('the storage cap stops new saves but keeps what is there, counting what watched removals free', () => {
  const state = { shows: show(items), progress: done('show-1'), settings: keep(4, false, 3 * GB), held: [held('show-1'), held('show-2')] };
  const plan = planSmart(state);
  assert.deepEqual([ids(plan.save), plan.capped], [['show-3'], 2]);
  const freed = planSmart({ ...state, settings: keep(4, true, 3 * GB) });
  assert.deepEqual([freed.remove, ids(freed.save), freed.capped], [['show-1'], ['show-3', 'show-4'], 1]);
});
test('only groups of two or more unfinished saves are batches, with paused ones counted apart', () => {
  const record = (title: string, over: object = {}) => ({ title, complete: false, batch: 'b1', batchLabel: 'Show', ...over });
  assert.deepEqual(batchesOf([record('a'), record('b', { paused: true }), record('c', { complete: true }), record('solo', { batch: 'b2' }), { title: 'loose', complete: false }]), [{ id: 'b1', label: 'Show', waiting: 1, paused: 1 }]);
});

test('a single waiting save is a batch when the minimum is one', () => {
  assert.deepEqual(batchesOf([{ title: 'one', complete: false, batch: 'smart:show', batchLabel: 'Show' }], 1), [{ id: 'smart:show', label: 'Show', waiting: 1, paused: 0 }]);
});

test('skipped episodes are not saved at any keep count, nor replaced by later ones', () => {
  const state = { shows: show(items), progress: {}, held: [], skipped: new Set(['show-1']) };
  assert.deepEqual(ids(planSmart({ ...state, settings: keep(2) }).save), ['show-2']);
  assert.deepEqual(ids(planSmart({ ...state, settings: keep(3) }).save), ['show-2', 'show-3']);
});

test('Smart Keep plans one file per episode: the one already kept, else the remembered edition', () => {
  const list = withCuts(1, 2);
  assert.deepEqual(ids(planSmart({ shows: show(list), progress: {}, settings: keep(2), held: [] }).save), ['show-1', 'show-2'], 'standard by default, never both cuts');
  const remembered = planSmart({ shows: show(list), progress: {}, settings: keep(2), held: [], preferences: { editions: { e1: 'show-1-cut' } } as never });
  assert.deepEqual(ids(remembered.save), ['show-1-cut', 'show-2']);
  assert.deepEqual(ids(planSmart({ shows: show(list), progress: {}, settings: keep(2), held: [held('show-1-cut', 1, true, 'x')], preferences: {} }).save), ['show-2'], 'a kept cut is not queued again as the standard file');
});

test('an episode watched in any edition counts as watched for Smart Keep', () => {
  const list = withCuts(1);
  const plan = planSmart({ shows: show(list), progress: done('show-1-cut'), settings: keep(2, true), held: [held('show-1'), held('show-1-cut')] });
  assert.deepEqual(plan.remove.sort(), ['show-1', 'show-1-cut']);
  assert.deepEqual(ids(plan.save), ['show-2', 'show-3'], 'standard E01 is not queued after the extended cut was watched, so the next episodes are');
});

test('Smart Keep never deletes a kept file that has its own unfinished checkpoint', () => {
  const list = withCuts(1);
  const progress = { 'show-1': { position: 1, duration: 1, completed: true, updated: 1 }, 'show-1-cut': { position: 120, duration: 3000, completed: false, updated: 2 } };
  const plan = planSmart({ shows: show(list), progress, settings: keep(2, true), held: [held('show-1'), held('show-1-cut')] });
  assert.deepEqual(plan.remove, ['show-1'], 'the watched standard file goes; the extended cut 120 s in stays');
});
