const test = require('node:test');
const assert = require('node:assert/strict');
const { nextEpisode, previousEpisode, showRun, upNext } = require('../packages/core/client/up-next.js');
const { episodeState, itemKicker, markSeasonLabel, markShowLabel, resumeLabel, saveFromLabel, saveLabel, savePace, saveSeasonLabel, seasonChip, stoppedAt } = require('../packages/core/client/title-text.js');
const { productionFacts, starring } = require('../packages/core/client/title-facts.js');

const ep = (id, show, n, season = 1, extra = {}) => ({ id, title: id, kind: 'show', groupId: show, group: show, season, episode: n, ...extra });
const movie = id => ({ id, title: id, kind: 'movie', group: id });
const ids = list => list.map(i => i?.id);

test('upNext returns remaining original episodes after currentId in play order', () => {
  const s1e1 = ep('s1e1', 'show', 1, 1);
  const s1e2 = ep('s1e2', 'show', 2, 1);
  const s2e1 = ep('s2e1', 'show', 1, 2);
  const s2e2 = ep('s2e2', 'show', 2, 2);
  const other = ep('other1', 'other', 1, 1);
  const film = movie('film');
  const episodes = [s2e2, film, other, s1e2, s2e1, s1e1];

  const remaining = upNext(episodes, s1e1.id);
  assert.deepEqual(ids(remaining), ['s1e2', 's2e1', 's2e2']);
  assert.equal(remaining[0], s1e2);
  assert.equal(remaining[1], s2e1);
  assert.equal(remaining[2], s2e2);
  assert.deepEqual(ids(upNext(episodes, s2e2.id)), []);
  assert.deepEqual(ids(upNext(episodes, film.id)), []);
  assert.deepEqual(ids(upNext(episodes, 'missing')), []);
  assert.deepEqual(ids(upNext(episodes, null)), []);

  // Episodes without a season number are returned untouched (seasonKey resolves them when rendered).
  const u1 = ep('u1', 'unnumbered', 1, null), u2 = ep('u2', 'unnumbered', 2, null);
  const unnumberedNext = upNext([u2, u1], u1.id);
  assert.deepEqual(ids(unnumberedNext), ['u2']);
  assert.equal(unnumberedNext[0], u2);
  assert.equal(unnumberedNext[0].season, null);
});

test('upNext respects preludes, Specials (season 0), and keeps folder seasonGroups in their own run', () => {
  const prelude = ep('pre', 'show', 0, 1, { prelude: true });
  const special = ep('sp1', 'show', 1, 0);
  const e1 = ep('s1e1', 'show', 1, 1);
  const e2 = ep('s1e2', 'show', 2, 1);
  const cut1 = ep('cut1', 'show', 1, 1, { seasonGroup: "Director's Cut" });
  const cut2 = ep('cut2', 'show', 2, 1, { seasonGroup: "Director's Cut" });
  const ova = ep('ova1', 'show', 1, 1, { seasonGroup: 'OVA' });
  const all = [ova, cut2, e2, special, prelude, cut1, e1];

  assert.deepEqual(ids(showRun(all, prelude.id)), ['pre', 'sp1', 's1e1', 's1e2']);
  const fromPrelude = upNext(all, prelude.id);
  assert.deepEqual(ids(fromPrelude), ['sp1', 's1e1', 's1e2']);
  assert.deepEqual(fromPrelude.map(item => item.season), [0, 1, 1]);

  assert.deepEqual(ids(upNext(all, e2.id)), []);
  assert.deepEqual(ids(upNext(all, cut1.id)), ['cut2']);
  assert.deepEqual(ids(upNext(all, cut2.id)), []);
  assert.deepEqual(ids(upNext(all, ova.id)), []);
});

test('nextEpisode and previousEpisode step through the show run and ignore non-shows', () => {
  const e1 = ep('e1', 'show', 1, 1), e2 = ep('e2', 'show', 2, 1), e3 = ep('e3', 'show', 1, 2);
  const film = movie('film');
  const items = [e3, film, e1, e2];

  assert.equal(previousEpisode(items, e1.id), undefined);
  assert.equal(nextEpisode(items, e1.id)?.id, 'e2');
  assert.equal(previousEpisode(items, e2.id)?.id, 'e1');
  assert.equal(nextEpisode(items, e2.id)?.id, 'e3');
  assert.equal(previousEpisode(items, e3.id)?.id, 'e2');
  assert.equal(nextEpisode(items, e3.id), undefined);
  assert.equal(nextEpisode(items, film.id), undefined);
  assert.equal(previousEpisode(items, film.id), undefined);
});

test('item kicker copy', () => {
  assert.equal(itemKicker(ep('a', 'a', 1), { name: 'Show', code: 'S1 E2' }), 'Show · S1 E2');
  assert.equal(itemKicker(ep('a', 'a', 1), { code: 'S1 E2' }), 'S1 E2');
  assert.equal(itemKicker(ep('a', 'a', 1), { code: 'S1 E2', watched: true }), 'Watched · S1 E2');
  assert.equal(itemKicker(movie('m'), { year: 2024 }), 'Movie · 2024');
  assert.equal(itemKicker({ kind: 'audio' }, { year: 2024 }), 'Audio');
  assert.equal(itemKicker(movie('m'), { watched: true }), 'Watched · Movie');
});

test('episode state, resume and history labels', () => {
  const fmt = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  assert.equal(episodeState({ completed: true, position: 5 }, fmt), 'Watched');
  assert.equal(episodeState({ completed: false, position: 125 }, fmt), '2:05 watched');
  assert.equal(episodeState({ completed: false, position: 0 }, fmt), '');
  assert.equal(episodeState(undefined, fmt), '');
  assert.equal(resumeLabel('', '12:34'), 'Resume 12:34');
  assert.equal(resumeLabel('S1 E2', '12:34'), 'Resume S1 E2 · 12:34');
  assert.equal(resumeLabel('Prelude', '1:00'), 'Resume Prelude · 1:00');
  assert.equal(stoppedAt({ position: 60, duration: 600 }, fmt), 'Stopped at 1:00 of 10:00');
  assert.equal(stoppedAt({ position: 60 }, fmt), 'Stopped at 1:00');
});

test('mark and save labels', () => {
  assert.equal(markSeasonLabel(false), 'Mark season watched'); assert.equal(markSeasonLabel(true), 'Mark season unwatched');
  assert.equal(markShowLabel(false), 'Mark show watched'); assert.equal(markShowLabel(true), 'Mark show unwatched');
  assert.equal(seasonChip('Season 1', 3, 8), 'Season 1 3/8');
  assert.equal(saveLabel('idle', false), 'Save offline'); assert.equal(saveLabel('idle', true), 'Save episode offline'); assert.equal(saveLabel('saved', true), 'Saved offline');
  assert.equal(saveSeasonLabel(1), 'Save season 1 offline'); assert.equal(saveSeasonLabel(0), 'Save specials offline'); assert.equal(saveSeasonLabel('Extras'), 'Save Extras offline');
  assert.equal(saveFromLabel('S1 E2'), 'Save from S1 E2 to season end'); assert.equal(saveFromLabel('S1 E2', 'Extras'), 'Save from S1 E2 to the end of Extras');
  assert.equal(savePace(8), '8 episodes · saved two at a time'); assert.equal(savePace(1), '1 episode · saved two at a time');
});

test('production facts and starring', () => {
  assert.deepEqual(productionFacts(undefined), []); assert.deepEqual(productionFacts({}), []);
  assert.deepEqual(productionFacts({ type: 'movie', companies: ['A', 'B', 'C'], directors: ['D'], budget: 12e6, revenue: 4e7, countries: ['PL'] }),
    [['Production companies', 'A, B', '1 more'], ['Directors', 'D', ''], ['Budget', '$12M', '$40M box office'], ['Made in', 'PL', '']]);
  assert.equal(productionFacts({ type: 'tv', directors: ['D'] }).length, 0);
  assert.deepEqual(starring({ cast: ['a', 'b', 'c', 'd'].map(name => ({ name })) }), { value: 'a, b', sub: 'c, d' });
  assert.equal(starring({}), null);
});

test('up next, next and previous walk one entry per episode and never land on another edition of it', async () => {
  const { showRun, upNext, nextEpisode, previousEpisode } = await import('../packages/core/client/up-next.js');
  const ep = (id, episode, extra = {}) => ({ id, title: id, kind: 'show', group: 'S', groupId: 's', season: 1, episode, ...extra });
  const items = [ep('e1', 1, { episodeEditionGroup: 'x' }), ep('e1x', 1, { episodeEditionGroup: 'x' }), ep('e2', 2), ep('e3', 3)];
  assert.deepEqual(showRun(items, 'e1').map(i => i.id), ['e1', 'e2', 'e3']);
  assert.equal(nextEpisode(items, 'e1').id, 'e2');
  assert.equal(nextEpisode(items, 'e1x').id, 'e2', 'the current file may be any edition');
  assert.deepEqual(upNext(items, 'e1x').map(i => i.id), ['e2', 'e3']);
  assert.equal(previousEpisode(items, 'e2').id, 'e1');
  const prefer = { preferences: { editions: { x: 'e1x' } } };
  assert.equal(previousEpisode(items, 'e2', prefer).id, 'e1x', 'the remembered edition stands in for its episode');
  assert.equal(nextEpisode(items, 'e1', prefer).id, 'e2');
  assert.equal(nextEpisode(items, 'e3'), undefined);
});
