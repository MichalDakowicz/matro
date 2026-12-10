import test from 'node:test';
import assert from 'node:assert/strict';
import type { Item } from '../../../../packages/core/client/server.ts';
import { languageName } from '../../../../packages/core/client/library.ts';
import { languageLabel } from '../../../../packages/core/client/language-names.js';
import { qualityOptions } from '../../../../packages/core/client/quality.js';
import { initialPicked, referenceId, remapChoice, saveSeasons, seasonState, setPicked, tierLabel } from './save-picker.ts';

const ep = (season: number, episode: number, over: Partial<Item> = {}): Item => ({ id: `s${season}e${episode}`, title: 'x', groupId: 'g', group: 'G', kind: 'show', season, episode, format: 'MKV', size: 4e9, duration: 3000, ...over });
const items = [ep(2, 1), ep(1, 2), ep(1, 1), ep(0, 1)];
const locked = (id: string) => id === 's1e1';

test('episodes group by season in order, locked ones are not free', () => {
  const seasons = saveSeasons(items, locked);
  assert.deepEqual(seasons.map(season => season.label), ['Specials', 'Season 1', 'Season 2']);
  assert.deepEqual(seasons[1].episodes.map(item => item.id), ['s1e1', 's1e2']);
  assert.deepEqual(seasons[1].free.map(item => item.id), ['s1e2']);
});

test('select all and single episodes change a copy of the selection', () => {
  const [, one] = saveSeasons(items, locked), none = new Set<string>();
  const all = setPicked(none, one.free, true);
  assert.deepEqual([...all], ['s1e2']);
  assert.equal(none.size, 0);
  assert.deepEqual(seasonState(one, all), { have: 1, of: 1, mode: 'all' });
  assert.equal(seasonState(one, none).mode, 'none');
  const both = saveSeasons([ep(1, 1), ep(1, 2)], () => false)[0];
  assert.equal(seasonState(both, new Set(['s1e1'])).mode, 'some');
  assert.equal(setPicked(all, one.free, false).size, 0);
});

test('only episodes that can still be saved start ticked', () => {
  assert.deepEqual([...initialPicked(items, locked)].sort(), ['s0e1', 's1e2', 's2e1']);
});

test('a resolution shows the total size of the picked episodes', () => {
  const two = [ep(1, 1), ep(1, 2)];
  assert.equal(tierLabel({ id: 'original', label: 'Original' }, 1080, two, [], 0), 'Original · 1080p · 8.0 GB');
  assert.equal(tierLabel({ id: '720p', label: '720p' }, 1080, two, [], 0), '720p · 3.0 GB'); // 3000 s at 4 Mbit/s, twice
  assert.equal(tierLabel({ id: '720p', label: '720p' }, 1080, [], [], 0), '720p');
  assert.equal(tierLabel({ id: 'original', label: 'Original' }, undefined, [ep(1, 1, { size: undefined })], [], 0), 'Original');
});

test('every language code reads as a name, the code in capitals otherwise', () => {
  for (const [code, name] of [['ar', 'Arabic'], ['da', 'Danish'], ['el', 'Greek'], ['fi', 'Finnish'], ['he', 'Hebrew'], ['hu', 'Hungarian'], ['fre', 'French'], ['ger', 'German'], ['chi', 'Chinese'], ['gre', 'Greek'], ['tha', 'Thai'], ['swe', 'Swedish'], ['ENG', 'English'], ['pt-BR', 'Portuguese']]) assert.equal(languageLabel(code), name);
  assert.equal(languageLabel('qqq'), 'QQQ');
  assert.equal(languageName('und'), 'Unknown language');
  assert.equal(languageName(''), 'Unknown language');
});

const track = (index: number, language: string, over = {}) => ({ index, language, title: '', ...over });

test('the reference is the tallest read file, so one 4K pick keeps 1440p on offer', () => {
  const list = [ep(1, 1), ep(1, 2), ep(1, 3)];
  const infos = new Map([['s1e2', { video: { codec: 'h264', height: 1080, width: 1920 } }], ['s1e3', { video: { codec: 'hevc', height: 2160, width: 3840 } }]]);
  assert.equal(referenceId(list, infos), 's1e3');
  assert.equal(referenceId([list[0]], infos), null); // not read yet, or failed
  assert.equal(referenceId(list.slice(0, 2), infos), 's1e2');
  assert.ok(qualityOptions(infos.get('s1e3')!.video, true).some(tier => tier.id === '1440p'));
  assert.ok(!qualityOptions(infos.get('s1e2')!.video, true).some(tier => tier.id === '1440p'));
  assert.ok(!qualityOptions(infos.get('s1e3')!.video, false).some(tier => tier.id === '1440p')); // api below 3
});

test('audio and burned-subtitle picks follow a new reference by language, and a size it lacks falls back', () => {
  const from = { audio: [track(1, 'eng'), track(2, 'pol')], embedded: [track(5, 'eng', { bitmap: true })] };
  const to = { audio: [track(0, 'pol'), track(3, 'eng')], embedded: [track(7, 'eng', { bitmap: true })] };
  const start = { audio: 0, burn: null };
  assert.deepEqual(remapChoice(from, to, { audio: 2, extraAudio: [1], burn: 5, quality: '1440p' }, start, ['original', '1080p']), { audio: 0, extraAudio: [3], burn: 7, quality: 'original' });
  assert.deepEqual(remapChoice(from, { audio: [track(9, 'fra')], embedded: [] }, { audio: 1, extraAudio: [], burn: 5, quality: '1080p' }, { audio: 9, burn: null }, ['original', '1080p']), { audio: 9, extraAudio: [], burn: null, quality: '1080p' });
});
