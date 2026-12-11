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

test('4K and UHD are release tags only in tag position, and the scanner and the edition grouping agree', async t => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { describe, stripRelease, episodeIdentity } = require('../packages/core/media-scan.cjs');
  const { movieEditions } = require('../packages/core/server/movie-editions.js');
  const { scan } = require('../packages/core/desktop/media.cjs');
  const parsed = name => { const { title, year } = describe('/media/' + name + '.mkv'); return [title, year]; };
  const titles = [
    ['The 4K Murders (2020)', ['The 4K Murders', 2020]], ['The UHD Files (2020)', ['The UHD Files', 2020]], ['The Files (2020)', ['The Files', 2020]],
    ['4K Detectives (2020)', ['4K Detectives', 2020]], ['4K (2023)', ['4K', 2023]], ['Blade Runner 2049 (2017)', ['Blade Runner 2049', 2017]],
    ['2001 A Space Odyssey (1968)', ['2001 A Space Odyssey', 1968]], ['Movie.2020.UHD.BluRay', ['Movie', 2020]], ['Movie.2020.4K.WEB-DL', ['Movie', 2020]],
    ['Movie (2020) 4K', ['Movie', 2020]], ['Movie.4K.2160p', ['Movie', null]], ['Movie.4K.HDR', ['Movie', null]], ['Movie UHD', ['Movie UHD', null]], ['Movie HDR', ['Movie HDR', null]],
    ['HDR Stories (2019)', ['HDR Stories', 2019]], ['The HDR Stories (2019)', ['The HDR Stories', 2019]], ['The HDTV Files (2020)', ['The HDTV Files', 2020]],
    ['The Extras HDR Stories (2019)', ['The Extras HDR Stories', 2019]], ['Show REMUX', ['Show REMUX', null]], ['Movie.2020.Remastered.1080p', ['Movie', 2020]],
    ['Space Odyssey 2010 The Year We Make Contact', ['Space Odyssey 2010 The Year We Make Contact', null]],
  ];
  for (const [name, expected] of titles) assert.deepEqual(parsed(name), expected, name);
  assert.notDeepEqual(parsed('The Files (2020)'), parsed('The UHD Files (2020)'), 'different movies');
  assert.equal(stripRelease('Show.S01E01-4K.WEB-DL'), 'Show.S01E01');
  const span = name => episodeIdentity(name).span;
  for (const [name, expected] of [['Show S01E01-E02', [1, 2]], ['Show S01E01-02', [1, 2]], ['Show S01E01E02', [1, 2]], ['Show.S01E01-04.4K', [1, 4]], ['Show.S01E01E02-4K', [1, 2]], ['Show.S01E01-4K', [1]], ['Show.S01E01-UHD', [1]]]) assert.deepEqual(span(name), expected, name);
  assert.notEqual(episodeIdentity('Show.S01E01.The 4K Murders').name, episodeIdentity('Show.S01E01.The UHD Files').name);

  // Everything after the episode code is tags: a 4K HDR file and a 1080p file are two editions of one episode, as the grouping sees them.
  const rows = new Map(), entries = [];
  for (const name of ['Show.S01E01.4K.HDR.mkv', 'Show.S01E01.1080p.mkv', 'Show.S01E01.HDR.1080p.mkv', 'Show.S01E01.720p.mkv']) { const file = '/media/Show/' + name; entries.push({ file }); rows.set(file, { kind: 'show', groupKey: 'show', seasonGroup: null, season: 1, episode: 1, title: 'Show', year: null }); }
  const groups = movieEditions(entries, rows);
  assert.equal(groups.size, 4);
  assert.equal(new Set([...groups.values()].map(edition => edition.group)).size, 1, 'one episode, four editions: nothing after the code decides the group');
  // Episode group ids come from the show, season and episode span alone; this one must not change from here on.
  assert.equal([...groups.values()][0].group, require('../packages/core/media-scan.cjs').idFor('editions:["show",null,1,[1],[]]'));
  // Films: a title word is not a quality label, and two differently named films are not one.
  const films = new Map(), filmEntries = [];
  for (const name of ['The Files (2020).mkv', 'The UHD Files (2020).mkv']) { const file = '/media/Films/' + name; filmEntries.push({ file }); films.set(file, { kind: 'movie' }); }
  assert.equal(movieEditions(filmEntries, films).size, 0, 'The Files and The UHD Files are different movies');
  const cuts = new Map(), cutEntries = ['The HDR Stories (2019).mkv', 'The HDR Stories (2019) Extended.mkv', 'HDR Stories (2019).mkv'].map(name => { const file = '/media/Cuts/' + name; cuts.set(file, { kind: 'movie' }); return { file }; });
  const grouped = movieEditions(cutEntries, cuts);
  assert.equal(grouped.size, 2, 'the two The HDR Stories files are editions; HDR Stories is another movie');

  // A show folder keeps its name unless it is clearly a release folder.
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-folder-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const folder of ['Project UHD', 'Release 2160p']) { await fs.mkdir(path.join(root, folder), { recursive: true }); await fs.writeFile(path.join(root, folder, 'S01E01.mkv'), 'x'); }
  const found = await scan(root);
  assert.ok(found.some(item => item.group === 'Project UHD'), 'Project UHD keeps its name: ' + JSON.stringify(found.map(item => item.group)));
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
