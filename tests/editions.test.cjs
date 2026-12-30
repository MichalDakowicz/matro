const test = require('node:test'), assert = require('node:assert/strict');

test('editions of one movie form a single title that resumes the edition being watched', async () => {
  const { groupTitles, resumeTarget } = await import('../packages/core/client/watch-progress.js');
  const cut = { id: 'a', title: 'Film cut', kind: 'movie', group: 'Film', editionGroup: 'g' }, theatrical = { id: 'b', title: 'Film', kind: 'movie', group: 'Film', editionGroup: 'g' };
  const other = { id: 'c', title: 'Other', kind: 'movie', group: 'Other' };
  const groups = groupTitles([cut, theatrical, other]);
  assert.deepEqual(groups.map(group => group.map(item => item.id)), [['a', 'b'], ['c']]);
  assert.equal(resumeTarget([cut, theatrical], {}, theatrical).id, 'b');
  assert.equal(resumeTarget([cut, theatrical], { a: { position: 30, updated: 5 } }, theatrical).id, 'a');
});

test('a title with editions plays the remembered one, then the one being watched, and asks only when neither exists', async () => {
  const { chosenEdition, editionNames, editionDetail, editionServer, editionsOf, collapseEpisodes, rememberEdition } = await import('../packages/core/client/editions.js');
  const standard = { id: 'a', kind: 'movie', path: '/m/Film.mkv', editionGroup: 'g', editionLabel: 'Film', duration: 6000, size: 4e9, format: 'MKV' };
  const cut = { id: 'b', kind: 'movie', path: '/m/Film DC.mkv', editionGroup: 'g', editionLabel: "Director's Cut" };
  const editions = editionsOf([cut, standard, { id: 'c', editionGroup: 'other' }], cut);
  assert.deepEqual(editions.map(item => item.id), ['a', 'b'], 'the standard file comes first');
  assert.equal(chosenEdition(editions, {}, {}).ask, true);
  assert.equal(chosenEdition(editions, {}, {}).item.id, 'a');
  assert.deepEqual(chosenEdition(editions, {}, { b: { position: 30, updated: 5 } }), { item: cut, ask: false });
  assert.deepEqual(chosenEdition(editions, { editions: { g: 'a' } }, { b: { position: 30, updated: 5 } }), { item: standard, ask: false });
  assert.equal(chosenEdition(editions, { editions: { g: 'gone' } }, {}).ask, true, 'a remembered file that left the library is forgotten');
  assert.deepEqual([...editionNames(editions)], [['a', 'Standard'], ['b', "Director's Cut"]]);
  assert.equal(editionDetail(standard), '1h 40m · 4.0 GB');
  assert.deepEqual(rememberEdition(cut), { editions: { g: 'b' } });
  assert.equal(editionServer({ api: 3 }), false);
  assert.equal(editionServer({ api: 3, features: ['editionPrefs'] }), true);
  const { episodeEditionServer } = await import('../packages/core/client/editions.js');
  assert.equal(episodeEditionServer({ api: 3, features: ['episodeEditions'] }), false, 'episode editions need per-key preference merging too');
  assert.equal(episodeEditionServer({ features: ['episodeEditions', 'editionPrefs'] }), true);

  const episodes = [{ id: 'e1', kind: 'show', path: '/s/E01.mkv', episodeEditionGroup: 'x', editionLabel: 'E01' }, { id: 'e1x', kind: 'show', path: '/s/E01 Extended.mkv', episodeEditionGroup: 'x', editionLabel: 'Extended' }, { id: 'e2', kind: 'show', path: '/s/E02.mkv' }];
  assert.deepEqual(collapseEpisodes(episodes, {}, {}).map(item => item.id), ['e1', 'e2'], 'an extended episode does not replace the standard one');
  assert.deepEqual(collapseEpisodes(episodes, { editions: { x: 'e1x' } }, {}).map(item => item.id), ['e1x', 'e2']);
  assert.equal(collapseEpisodes([episodes[2]], {}, {})[0], episodes[2]);
});

test('edition choices merge into preferences one title at a time', async () => {
  const { mergePreferences } = await import('../packages/core/client/track-preferences.js');
  const first = mergePreferences({ autoplay: true }, { editions: { g: 'a' } });
  const second = mergePreferences(first, { editions: { h: 'b', bad: 3 } });
  assert.deepEqual(second.editions, { g: 'a', h: 'b' });
  assert.deepEqual(mergePreferences(second, { volume: 1 }).editions, { g: 'a', h: 'b' });
});

test('an episode with editions does not become the fallback of a show that has an unfinished episode', async () => {
  const { resumeTarget } = await import('../packages/core/client/watch-progress.js');
  const one = { id: 'e1', kind: 'show', season: 1, episode: 1, group: 'S', groupId: 's', episodeEditionGroup: 'x' }, two = { id: 'e2', kind: 'show', season: 1, episode: 2, group: 'S', groupId: 's' };
  assert.equal(resumeTarget([one, two], { e1: { position: 5, duration: 10, completed: true, updated: 1, hidden: true } }, one).id, 'e2');
});

const episode = (id, number, extra = {}) => ({ id, title: id, kind: 'show', group: 'S', groupId: 's', season: 1, episode: number, ...extra });

test('finishing one edition of an episode keeps the episode watched and Continue watching on the next one', async () => {
  const { continueWatching, resumeTarget, episodeCompleted, includeEpisodeEditions } = await import('../packages/core/client/watch-progress.js');
  const items = [episode('e1', 1, { episodeEditionGroup: 'x' }), episode('e1x', 1, { episodeEditionGroup: 'x' }), episode('e2', 2)];
  const progress = { e1x: { position: 100, duration: 100, completed: true, updated: 9 } };
  assert.equal(episodeCompleted(items[0], items, progress), true, 'the standard file counts as watched through its extended edition');
  assert.equal(episodeCompleted(items[2], items, progress), false);
  assert.deepEqual(continueWatching([items], progress, {}).map(i => i.id), ['e2']);
  assert.equal(resumeTarget(items, progress, undefined, {}).id, 'e2');
  assert.deepEqual(includeEpisodeEditions([items[0], items[2]], items).map(i => i.id), ['e1', 'e2', 'e1x'], 'the collapsed list regains the hidden editions');
  // Resume offsets belong to the file: the extended cut keeps its own place.
  const partial = { e1: { position: 30, duration: 100, updated: 3 }, e1x: { position: 70, duration: 100, updated: 8 } };
  assert.equal(resumeTarget(items, partial, undefined, {}).id, 'e1x');
  assert.equal(resumeTarget(items, partial, undefined, { editions: { x: 'e1' } }).id, 'e1x', 'the file in progress is the target, whatever edition is remembered');
  assert.deepEqual(continueWatching([items], partial, { editions: { x: 'e1' } }).map(i => i.id), ['e1x']);
  // A fresh episode takes the remembered edition.
  const fresh = [episode('a', 1), episode('b', 2, { episodeEditionGroup: 'y' }), episode('bx', 2, { episodeEditionGroup: 'y' })];
  assert.equal(continueWatching([fresh], { a: { position: 100, duration: 100, completed: true, updated: 4 } }, { editions: { y: 'bx' } })[0].id, 'bx');
});

test('marking an episode unwatched clears every edition of it', async () => {
  const { markedProgress, includeEpisodeEditions } = await import('../packages/core/client/watch-progress.js');
  const items = [episode('e1', 1, { episodeEditionGroup: 'x' }), episode('e1x', 1, { episodeEditionGroup: 'x' })];
  const progress = { e1: { position: 100, duration: 100, completed: true, updated: 1 }, e1x: { position: 100, duration: 100, completed: true, updated: 2 } };
  const patch = markedProgress(includeEpisodeEditions([items[0]], items), progress, false, { now: 10 });
  assert.deepEqual(Object.keys(patch).sort(), ['e1', 'e1x']);
  assert.ok(Object.values(patch).every(entry => entry.completed === false && entry.position === 0));
});

test('a reset is not a choice of edition', async () => {
  const { chosenEdition } = await import('../packages/core/client/editions.js');
  const editions = [{ id: 'a', kind: 'movie', editionGroup: 'g' }, { id: 'b', kind: 'movie', editionGroup: 'g' }];
  const reset = { b: { position: 0, duration: 100, completed: false, manual: true, updated: 99 } };
  assert.deepEqual(chosenEdition(editions, {}, reset), { item: editions[0], ask: true });
  assert.equal(chosenEdition(editions, {}, { ...reset, a: { position: 5, duration: 100, updated: 1 } }).item.id, 'a', 'a position outranks a newer reset');
  assert.equal(chosenEdition(editions, {}, { a: { position: 5, duration: 100, updated: 1 }, b: { position: 9, duration: 100, updated: 2 } }).item.id, 'b', 'the timestamp only ranks real activity');
});

test('removing a show from Continue watching hides every edition that was watched', async () => {
  const { dismissedProgress, includeEpisodeEditions, continueWatching } = await import('../packages/core/client/watch-progress.js');
  const items = [episode('e1', 1, { episodeEditionGroup: 'x' }), episode('e1x', 1, { episodeEditionGroup: 'x' }), episode('e2', 2)];
  const progress = { e1x: { position: 40, duration: 100, updated: 5 } };
  // The list shows the standard file; the dismissal still has to reach the extended one that was started.
  const patch = dismissedProgress(includeEpisodeEditions([items[0], items[2]], items), progress, progress);
  assert.deepEqual(Object.keys(patch), ['e1x']);
  assert.equal(patch.e1x.hidden, true);
  assert.deepEqual(continueWatching([items], { ...progress, ...patch }, {}), []);
});

test('release tokens after an episode number are not a second episode, but real ranges are', () => {
  const { episodeIdentity } = require('../packages/core/media-scan.cjs');
  const span = name => episodeIdentity(name).span;
  assert.deepEqual(span('Show S01E01-1080p WEB-DL'), [1]);
  assert.deepEqual(span('Show S01E01-720p WEB-DL'), [1]);
  assert.deepEqual(span('Show S01E01 x265'), [1]);
});

test('episode editions are told apart by code, span and part alone, whatever tail the name carries', () => {
  const { episodeIdentity, idFor } = require('../packages/core/media-scan.cjs');
  const { movieEditions } = require('../packages/core/server/movie-editions.js');
  const span = name => episodeIdentity(name).span;
  for (const [name, expected] of [['Show S01E01-E02', [1, 2]], ['Show S01E01-02', [1, 2]], ['Show S01E01E02', [1, 2]], ['Show.S01E01-04.4K', [1, 4]], ['Show.S01E01E02-4K', [1, 2]], ['Show.S01E01-4K', [1]], ['Show.S01E01-UHD', [1]]]) assert.deepEqual(span(name), expected, name);
  const rows = new Map(), entries = [];
  for (const name of ['Show.S01E01.4K.HDR.mkv', 'Show.S01E01.1080p.mkv', 'Show.S01E01.HDR.1080p.mkv', 'Show.S01E01.720p.mkv', 'Show.S01E01-4K.mkv']) { const file = '/media/Show/' + name; entries.push({ file }); rows.set(file, { kind: 'show', groupKey: 'show', seasonGroup: null, season: 1, episode: 1, title: 'Show', year: null }); }
  const groups = movieEditions(entries, rows);
  assert.equal(groups.size, 5);
  assert.equal(new Set([...groups.values()].map(edition => edition.group)).size, 1, 'one episode, five editions: nothing after the code decides the group');
  // Episode group ids come from the show, season and episode span alone; this one must not change from here on.
  assert.equal([...groups.values()][0].group, idFor('editions:["show",null,1,[1],[]]'));
});

test('desktop scan lets confirmed movie editions override a remembered show folder', async t => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { scan, idFor } = require('../packages/core/desktop/media.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-desktop-editions-')), folder = path.join(root, 'Film');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(folder);
  for (const name of ['Film (1999).mkv', 'Film (1999) Extended.mkv']) await fs.writeFile(path.join(folder, name), name);
  const items = await scan(root, undefined, new Set([idFor(folder)]));
  assert.ok(items.every(item => item.kind === 'movie' && item.editionGroup), 'both files are editions of one movie');
  assert.equal(new Set(items.map(item => item.editionGroup)).size, 1);
});

test('rows say Watched for an episode finished in another edition, and a batch mark keeps a dismissed show dismissed', async () => {
  const { episodeState } = await import('../packages/core/client/title-text.js');
  const { markedProgress, includeEpisodeEditions } = await import('../packages/core/client/watch-progress.js');
  const fmt = seconds => seconds + 's';
  assert.equal(episodeState(undefined, fmt, true), 'Watched');
  assert.equal(episodeState({ position: 30, duration: 100 }, fmt, false), '30s watched', 'resume offsets stay per file');
  const items = [episode('e1', 1, { episodeEditionGroup: 'x' }), episode('e1x', 1, { episodeEditionGroup: 'x' }), episode('e2', 2)];
  const progress = { e1x: { position: 100, duration: 100, completed: true, hidden: true, updated: 5 } };
  const shown = [items[0], items[2]];
  const marked = (episodesOf) => markedProgress([items[2]], progress, true, { now: 10, episodesOf });
  assert.equal(marked(() => shown).e2.hidden, false, 'the collapsed list cannot see the dismissal');
  assert.equal(marked(() => includeEpisodeEditions(shown, items)).e2.hidden, true);
});

test('a mixed batch keeps each show\'s own dismissal, whichever show comes first and whatever the group field is called', async () => {
  const { markedProgress } = await import('../packages/core/client/watch-progress.js');
  const row = (id, group, episode) => ({ id, kind: 'show', group_id: group, season: 1, episode, title: id });
  const rows = [row('a1', 'A', 1), row('a2', 'A', 2), row('b1', 'B', 1), row('b2', 'B', 2)];
  const progress = { a1: { position: 100, duration: 100, completed: true, hidden: true, updated: 5 } };
  const episodesOf = item => rows.filter(other => other.group_id === item.group_id);
  for (const order of [['a2', 'b2'], ['b2', 'a2']]) {
    const patch = markedProgress(order.map(id => rows.find(item => item.id === id)), progress, true, { now: 10, episodesOf });
    assert.equal(patch.a2.hidden, true, order + ': A stays dismissed');
    assert.equal(patch.b2.hidden, false, order + ': B was never dismissed');
  }
});

test('season-edition helpers suggest targets, build edition filenames, and sort standard encodes before named cuts', async () => {
  const { defaultEditionLabel, sanitizeEditionLabel, suggestSeasonAttachments, editionFilename } = await import('../packages/core/client/season-editions.js');
  const { compareEditions } = await import('../packages/core/client/watch-progress.js');
  const { titleWithoutEdition } = await import('../packages/core/client/editions.js');

  assert.equal(defaultEditionLabel('DC'), "Director's Cut");
  assert.equal(defaultEditionLabel('ext'), 'Extended');
  assert.equal(defaultEditionLabel('Uncut_Cut'), 'Uncut Cut');
  assert.equal(sanitizeEditionLabel("Director's/Cut {bad}"), "Director's Cut bad");

  const standard = [21, 22, 23, 24].map(n => ({
    id: `s1e${n}`, kind: 'show', group: 'Neon Genesis Evangelion', season: 1, episode: n,
    path: `/mnt/media/Shows/Neon Genesis Evangelion/S01/S01E${n} Neon Genesis Evangelion (1995) [720p].mkv`
  }));
  const dc = [21, 22, 23, 24].map((n, i) => ({
    id: `dc${n}`, kind: 'show', group: 'Neon Genesis Evangelion', season: 1, episode: i + 1, seasonGroup: 'DC',
    path: `/mnt/media/Shows/Neon Genesis Evangelion/DC/DC ${n} Neon Genesis Evangelion (1995) [720p].mkv`
  }));
  const matches = suggestSeasonAttachments(dc, standard, 'DC');
  assert.deepEqual([...matches], [['dc21', 's1e21'], ['dc22', 's1e22'], ['dc23', 's1e23'], ['dc24', 's1e24']]);

  // Numbers inside the show title ("24") or release year "(2001)" are not mistaken for episode numbers.
  const show24 = [{ id: 't5', kind: 'show', group: '24', season: 1, episode: 5, path: '/shows/24/S01/24.S01E05.mkv' }];
  const cut24 = [{ id: 'c5', kind: 'show', group: '24', season: 1, episode: 1, seasonGroup: 'DC', path: '/shows/24/DC/DC 05 24 (2001) [1080p].mkv' }];
  assert.equal(suggestSeasonAttachments(cut24, show24, 'DC').get('c5'), 't5');

  // Unnumbered bonus files are left skipped by default, and explicit S02E04 picks season 2.
  const multi = [
    { id: 'm1', kind: 'show', group: 'Show', season: 1, episode: 4, path: '/s/S01/Show.S01E04.mkv' },
    { id: 'm2', kind: 'show', group: 'Show', season: 2, episode: 4, path: '/s/S02/Show.S02E04.mkv' },
  ];
  const extras = [
    { id: 'x1', kind: 'show', group: 'Show', season: 1, episode: 1, seasonGroup: 'Cut', path: '/s/Cut/Show.S02E04.Cut.mkv' },
    { id: 'x2', kind: 'show', group: 'Show', season: 1, episode: 2, seasonGroup: 'Cut', path: '/s/Cut/Bonus Interview.mkv' },
  ];
  const multiMatches = suggestSeasonAttachments(extras, multi, 'Cut');
  assert.equal(multiMatches.get('x1'), 'm2');
  assert.equal(multiMatches.get('x2'), null);

  assert.equal(
    editionFilename(standard[0].path, dc[0].path, "Director's Cut"),
    "S01E21 Neon Genesis Evangelion (1995) {edition-Director's Cut} [720p].mkv"
  );
  assert.equal(
    editionFilename('/s/S01/S01E21 Show (1995) [720p].mkv', '/s/DC/DC 21 Show (1995) [1080p].mp4', "Director's Cut"),
    "S01E21 Show (1995) {edition-Director's Cut} [1080p].mp4"
  );
  assert.equal(
    editionFilename('/s/S03/Show.S03E04.1080p.WEB-DL.Part.2.mkv', '/s/DC/DC 4.mkv', 'Extended'),
    'Show.S03E04.1080p.WEB-DL.Part.2 {edition-Extended}.mkv'
  );

  // Quality-only standard encodes sort before cut editions regardless of dot vs bracket naming.
  const dotStd = { id: '1', kind: 'show', path: '/s/Show.S01E21.720p.mkv', editionLabel: '720p' };
  const dotCut = { id: '2', kind: 'show', path: "/s/Show.S01E21.{edition-Director's Cut}.720p.mkv", editionLabel: "Director's Cut · 720p" };
  assert.deepEqual([dotCut, dotStd].sort(compareEditions).map(i => i.id), ['1', '2']);

  assert.equal(
    titleWithoutEdition({ kind: 'show', title: "S01E21 Neon Genesis Evangelion (1995) {edition-Director's Cut}", editionLabel: "Director's Cut · 720p" }),
    'S01E21 Neon Genesis Evangelion (1995)'
  );
});
