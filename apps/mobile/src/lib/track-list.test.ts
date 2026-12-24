import test from 'node:test';
import assert from 'node:assert/strict';
import { audioMeta, audioRows, filterPlaceholder, shownQuality, subtitleFilterShown, subtitleItems, timingMeta } from '../player/trackList.ts';
import { boostBadge, volumePresets } from '../player/volume.ts';
import { subtitleTracks } from '../../../../packages/core/client/library.ts';

const sub = (index: number, language: string, title = '', extra = {}) => ({ index, language, title, codec: 'subrip', text: true, ...extra });
// An MKV with many subtitles: English three times (one a repeat), Polish, and 30 other languages.
const others = ['fr', 'de', 'es', 'it', 'pt', 'nl', 'sv', 'da', 'fi', 'no', 'cs', 'hu', 'ro', 'el', 'tr', 'ru', 'uk', 'ja', 'ko', 'zh', 'ar', 'he', 'hi', 'th', 'vi', 'id', 'ms', 'bg', 'hr', 'sk'];
const many = [sub(1, 'en'), sub(2, 'en', 'SDH'), sub(3, 'en'), sub(4, 'pl'), ...others.map((language, i) => sub(10 + i, language))];
const prefs = { trackDefaults: { subtitleLanguage: 'pl', audio: 'en' } };

test('a long subtitle list gets a filter, your languages first and repeats folded', () => {
  assert.equal(subtitleFilterShown(many), true);
  assert.equal(filterPlaceholder(many), 'Filter 34 subtitles');
  const items = subtitleItems(many, { preferences: prefs, audioLanguage: 'en', selected: null });
  const sections = items.filter(item => item.kind === 'section').map(item => item.kind === 'section' && item.label);
  assert.deepEqual(sections, ['Your languages', 'Other languages']);
  const tracks = items.filter(item => item.kind === 'track');
  assert.equal(tracks[0].kind === 'track' && tracks[0].name, 'Polish');
  const more = items.find(item => item.kind === 'more');
  assert.ok(more && more.kind === 'more' && more.label === '1 more English track');
  assert.ok(!tracks.some(item => item.kind === 'track' && item.index === 3), 'the repeat folds away');
  const sdh = tracks.find(item => item.kind === 'track' && item.index === 2);
  assert.ok(sdh && sdh.kind === 'track' && sdh.meta.includes('SDH'));
});

test('unfolding, the selected track and the filter', () => {
  const open = subtitleItems(many, { preferences: prefs, audioLanguage: 'en', selected: null, unfolded: new Set(['en']) });
  assert.ok(open.some(item => item.kind === 'track' && item.index === 3));
  assert.ok(open.some(item => item.kind === 'more' && item.label === 'Fewer English tracks'));
  const picked = subtitleItems(many, { preferences: prefs, selected: 3 });
  assert.ok(picked.some(item => item.kind === 'track' && item.index === 3), 'the current track never folds');
  const filtered = subtitleItems(many, { preferences: prefs, selected: null, query: 'japan' });
  assert.deepEqual(filtered.map(item => item.kind), ['track']);
  assert.equal(filtered[0].kind === 'track' && filtered[0].index, 10 + others.indexOf('ja'), 'the row keeps its stream index');
  assert.deepEqual(subtitleItems(many, { selected: null, query: 'klingon' }).map(item => item.kind === 'empty' && item.text), ['No subtitles match “klingon”.']);
});

test('short lists stay flat', () => {
  const few = [sub(1, 'en'), sub(2, 'pl')];
  assert.equal(subtitleFilterShown(few), false);
  assert.ok(!subtitleItems(few, { preferences: prefs, selected: null }).some(item => item.kind === 'section'));
});

test('track, timing and quality labels', () => {
  assert.equal(audioMeta({ index: 1, language: 'en', title: 'Director commentary', channels: 6 }), '5.1 · Commentary');
  assert.equal(audioMeta({ index: 2, language: 'en', title: '', channels: 2, codec: 'aac' }), 'Stereo · AAC');
  assert.equal(audioMeta({ index: 3, language: 'en', title: '', channels: 2, codec: 'ac3' }), 'Stereo · AC-3');
  assert.equal(timingMeta(0, 0), '');
  assert.equal(timingMeta(.4, -.2), 'Subtitles +0.4 s · Audio -0.2 s');
  const menu = [{ id: 'original' }, { id: '720p' }, { id: 'auto' }];
  assert.equal(shownQuality(menu, '1080p'), 'original');
  assert.equal(shownQuality(menu, '720p'), '720p');
});

test('identical audio tracks are told apart by track number', () => {
  const name = (language: string) => ({ en: 'English', pl: 'Polish' })[language] || language;
  const rows = audioRows([{ index: 1, language: 'en', title: '', channels: 2, codec: 'aac' }, { index: 2, language: 'en', title: '', channels: 2, codec: 'aac' }, { index: 3, language: 'pl', title: '', channels: 6, codec: 'ac3' }], name);
  assert.deepEqual(rows.map(row => `${row.name} | ${row.meta}`), ['English | Track 1 · Stereo · AAC', 'English | Track 2 · Stereo · AAC', 'Polish | 5.1 · AC-3']);
});

test('volume presets only where boost works, and the boost badge', () => {
  assert.deepEqual(volumePresets(1.5), [1, 1.25, 1.5]);
  assert.deepEqual(volumePresets(1), []);
  assert.equal(boostBadge(1.3, false), '130%');
  assert.equal(boostBadge(1, false), '');
  assert.equal(boostBadge(1.3, true), '');
});
test('a found subtitle keeps its whole release name and says where it came from, an upload says it is one', () => {
  const info = { duration: 1, directPlay: true, audio: [], embedded: [], uploaded: [
    { id: 1766500000001, language: 'pl', name: 'Northbound.2020.PL.1080p', found: true }, { id: 2, language: 'en', name: 'Mine' }] };
  const rows = subtitleItems(subtitleTracks(info), { selected: null }).filter(row => row.kind === 'track');
  assert.deepEqual(rows.map(row => [row.title, row.meta]).sort(), [['Mine', 'Uploaded'], ['Northbound.2020.PL.1080p', 'Found on OpenSubtitles']]);
});
