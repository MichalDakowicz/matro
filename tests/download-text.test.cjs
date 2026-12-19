const test = require('node:test');
const assert = require('node:assert/strict');
const { episodeLabel, releaseName, transferLabel, transferRate } = require('../packages/core/client/download-text.js');
const { transferCard } = require('../packages/browser-ui/downloads-view.js');

test('site prefix, year and codec noise are stripped', () => {
  assert.deepEqual(releaseName('www.UIndex.org    -    Ghost in the Shell 1995 BluRay 1080p DDP 5 1 x264-hallowed'), { title: 'Ghost in the Shell (1995)', detail: '1080p · BluRay' });
});
test('dotted scene names read as words', () => {
  assert.deepEqual(releaseName('Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.H.265-GRP'), { title: 'Dune Part Two (2024)', detail: '2160p · WEB-DL' });
});
test('episodes keep their title', () => {
  assert.equal(releaseName('[SubsPlease] Frieren - 12 (1080p) [ABCD1234].mkv').title, 'Frieren - 12');
  assert.equal(releaseName('Severance S02E03 720p WEB').title, 'Severance');
});
test('a name with no markers is returned as is', () => {
  assert.deepEqual(releaseName('Holiday Video'), { title: 'Holiday Video', detail: '' });
  assert.equal(releaseName('2012').title, '2012');
});
test('qBittorrent states read as plain words', () => {
  assert.equal(transferLabel('stalledDL'), 'Waiting for sources');
  assert.equal(transferLabel('stalledUP'), 'Seeding');
  assert.equal(transferLabel('uploading', 1), 'Seeding');
  assert.equal(transferLabel('missingFiles'), 'Needs attention');
  assert.equal(transferLabel('pausedDL'), 'Paused');
  assert.equal(transferLabel('queuedUP'), 'Queued');
  assert.equal(transferLabel('checkingResumeData'), 'Checking files');
  assert.equal(transferLabel('customState'), 'customState');
});

test('finished transfers that stop seeding are complete', () => {
  for (const state of ['pausedUP', 'stoppedUP']) {
    assert.equal(transferLabel(state, 1), 'Complete');
    assert.equal(transferLabel(state, 0.9), 'Paused');
  }
  assert.equal(transferLabel('pausedDL', 1), 'Paused');
});

test('transfer rates use binary units on both sides of one MiB per second', () => {
  assert.equal(transferRate(512 * 1024), '512 KiB/s');
  assert.equal(transferRate(1024 ** 2), '1.0 MiB/s');
  assert.equal(transferRate(1.5 * 1024 ** 2), '1.5 MiB/s');
});

test('zero or invalid transfer rates have no label', () => {
  for (const rate of [0, -1, NaN, Infinity, undefined]) assert.equal(transferRate(rate), '');
});

test('episode labels keep the catalog numbering and distinguish unnumbered releases', () => {
  assert.equal(episodeLabel({ season: 1, episode: 3 }), 'S01E03');
  assert.equal(episodeLabel({ season: 0, episode: 2 }, { seriesIndex: true }), 'S00E02');
  assert.equal(episodeLabel({ season: 2, episode: null }, { seriesIndex: true }), 'S02 · season pack / unnumbered');
  assert.equal(episodeLabel({ season: null }, { seriesIndex: true }), 'Episode unnumbered');
  assert.equal(episodeLabel({ season: 1, pack: true }), 'S01 batch');
  assert.equal(episodeLabel({ season: 2 }), 'S02 · unnumbered episode');
  assert.equal(episodeLabel({ absoluteEpisode: 14 }), 'Episode 14 (absolute)');
  assert.equal(episodeLabel({ episode: 12 }), 'Episode 12');
  assert.equal(episodeLabel({ downloadKind: 'show' }), 'Episode unnumbered');
  assert.equal(episodeLabel({ downloadKind: 'movie' }), '');
});

test('download cards use the shared title, state and rate', () => {
  const card = transferCard({ name: 'Dune.Part.Two.2024.2160p.WEB-DL', state: 'stalledDL', speed: 512 * 1024, progress: 0.5 }, null);
  assert.match(card, /class="card-name">Dune Part Two \(2024\)</);
  assert.match(card, />Waiting for sources · 2160p · WEB-DL</);
  assert.match(card, />512 KiB\/s · 50%</);
  assert.match(transferCard({ name: 'Dune', state: 'stoppedUP', progress: 1 }, null), />Complete</);
});
