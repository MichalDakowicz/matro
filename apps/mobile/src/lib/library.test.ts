import test from 'node:test';
import assert from 'node:assert/strict';
import { compareEpisodes, dayLabel, episodeCompleted, episodeWatcher, includeEpisodeEditions, markedProgress, sameRun, seasonKey, seasonKeys, seasonLabel, watchHistory } from '../../../../packages/core/client/watch-progress.js';
import { continueItems, episodeWatched, episodeCode, episodeHeading, episodeMeta, groupLibrary, initialTracks, isPrelude, matchTrack, metadataFor, offlineStart, offlineTrackPatch, resumeItem, savedServes, statusOf, subtitleTracks, trackKey } from '../../../../packages/core/client/library.ts';
import { isTextCaption } from '../../../../packages/core/client/offline-rules.js';
import { sidecarSubtitleIndex, subtitleRouteKey, uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';
import { parseVtt } from '../../../../packages/core/client/subtitles.ts';
import { randomReelStart } from '../../../../packages/core/client/reel-start.js';
import type { Item, Library } from '../../../../packages/core/client/server.ts';
import { dismissalScope, offlineView, showEpisodes, showIndex } from './offline-view.ts';
import { applyDismissals } from '../../../../packages/core/client/recovery.ts';
const episode = (id: string, number: number): Item => ({ id, title: id, groupId: 'show', group: 'Show', kind: 'show', season: 1, episode: number, format: 'MKV' });
const blank = (items: Item[]): Library => ({ user: { id: 1, username: 'viewer', role: 'viewer' }, items, progress: {}, preferences: {}, metadata: {} });

test('featured reel picks from every title except its previous start', () => {
  const titles = ['one', 'two', 'three'];
  assert.equal(randomReelStart([], null), 0);
  assert.equal(randomReelStart(['one'], 'one'), 0);
  assert.equal(randomReelStart(titles, 'removed', () => .99), 2);
  assert.equal(randomReelStart(titles, 'two', () => 0), 0);
  assert.equal(randomReelStart(titles, 'two', () => .99), 2);
  assert.equal(randomReelStart(['one', 'two'], 'one'), 1);
  assert.equal(randomReelStart(['two', 'one'], 'one'), 0);
});

test('a show lists one file per episode on a server that reports editions, and keeps every file on an older one', () => {
  const one = episode('one', 1), extended = { ...episode('one-x', 1), episodeEditionGroup: 'e1', editionLabel: 'Extended' }, standard = { ...one, episodeEditionGroup: 'e1', editionLabel: 'one' }, two = episode('two', 2);
  const data = blank([extended, two, standard]);
  assert.deepEqual(groupLibrary(data.items)[0].map(i => i.id), ['one', 'one-x', 'two'], 'older server: nothing changes');
  assert.deepEqual(groupLibrary(data.items, data)[0].map(i => i.id), ['one', 'two'], 'the standard episode stays; the extended one is an edition of it');
  data.preferences = { editions: { e1: 'one-x' } };
  assert.deepEqual(groupLibrary(data.items, data)[0].map(i => i.id), ['one-x', 'two'], 'the remembered edition stands in for its episode');
  assert.equal(statusOf(data, groupLibrary(data.items, data)[0]), 'new');
});

test('native shelves use the same show grouping, movie editions and metadata keys as the web', () => {
  const first = episode('one', 1), second = episode('two', 2), movie = { ...first, id: 'movie-a', kind: 'movie', groupId: 'film' }, edition = { ...movie, id: 'movie-b' };
  const data = blank([second, first, movie, edition]); data.metadata.show = { title: 'The show' };
  const groups = groupLibrary(data.items);
  assert.equal(groups.length, 3); assert.deepEqual(groups[0].map(i => i.id), ['one', 'two']);
  assert.equal(metadataFor(data, second).title, 'The show'); assert.equal(trackKey(movie), trackKey(edition));

  const theatrical = { ...movie, path: 'Z Film.mkv', added: 3, editionGroup: 'cuts', editionLabel: 'Z Film' };
  const cut = { ...edition, groupId: 'encode', path: 'A Film Extended.mkv', added: 2, editionGroup: 'cuts', editionLabel: 'Extended' };
  const encode = { ...cut, id: 'movie-0', path: 'B Film 4K.mkv', added: 1, editionLabel: '4K' };
  const catalog = blank([encode, cut, theatrical]);
  const [group] = groupLibrary(catalog.items);
  assert.deepEqual(group.map(item => item.id), ['movie-a', 'movie-b', 'movie-0']);
  assert.equal(resumeItem(catalog, group), theatrical);

  catalog.metadata[cut.id] = { title: 'Old file match' };
  assert.equal(metadataFor(catalog, cut).title, undefined);
  catalog.metadata.cuts = { title: 'Shared match', poster: 'artwork/shared.jpg' };
  for (const item of group) assert.equal(metadataFor(catalog, item), catalog.metadata.cuts);
  catalog.progress['movie-b'] = { position: 30, duration: 90, updated: 1 };
  assert.equal(resumeItem(catalog, group).id, 'movie-b');
  assert.equal(statusOf(catalog, group), 'progress');
  catalog.progress['movie-b'].completed = true;
  assert.equal(statusOf(catalog, group), 'done');
  assert.equal(catalog.progress['movie-a'], undefined);
});
test('continue watching advances a completed episode and preserves a dismissed show', () => {
  const one = episode('one', 1), two = episode('two', 2), data = blank([one, two]);
  data.progress.one = { position: 99, duration: 100, completed: true, updated: 1 };
  assert.equal(continueItems(data, groupLibrary(data.items))[0].id, 'two');
  assert.equal(resumeItem(data, data.items).id, 'two');
  data.progress.one.hidden = true; assert.equal(continueItems(data, groupLibrary(data.items)).length, 0);
});
test('continue watching and title playback cross seasons and return to a skipped episode', () => {
  const skipped = episode('skipped', 1), last = episode('last', 2), next = { ...episode('next', 1), season: 2 };
  const data = blank([next, last, skipped]), groups = groupLibrary(data.items);
  const assertTarget = (target: Item) => {
    assert.deepEqual(continueItems(data, groups), [target]);
    assert.equal(resumeItem(data, groups[0]), target);
  };

  data.progress.last = { position: 98, duration: 100, updated: 1 };
  data.progress.skipped = { position: 0, duration: 0, completed: false, updated: 2 };
  assertTarget(next);

  data.progress.next = { position: 0, duration: 0, completed: true, updated: 3 };
  assertTarget(skipped);

  data.progress.last = { position: 98, duration: 100, completed: false, updated: 4 };
  assertTarget(last);

  data.progress.last.completed = true;
  data.progress.skipped.completed = true;
  assert.deepEqual(continueItems(data, groups), []);
});
test('undated completions advance from the furthest episode and dismissed titles resume the latest partial', () => {
  const items = [episode('one', 1), episode('two', 2), episode('three', 3), episode('four', 4)];
  const data = blank(items), groups = groupLibrary(items);
  data.progress.one = { position: 100, duration: 100, completed: true, updated: 0 };
  data.progress.three = { position: 100, duration: 100, completed: true, updated: 0 };
  assert.equal(continueItems(data, groups)[0].id, 'four');

  data.progress.one.hidden = true;
  data.progress.three.hidden = true;
  data.progress.two = { position: 25, duration: 100, hidden: true, updated: 10 };
  data.progress.four = { position: 50, duration: 100, hidden: true, updated: 20 };
  assert.deepEqual(continueItems(data, groups), []);
  assert.equal(resumeItem(data, items).id, 'four');
});
test('track preferences follow language/title across episode stream-index changes', () => {
  const tracks = [{ index: 2, title: 'Original mix', language: 'en', codec: 'aac', channels: 2 }, { index: 5, title: 'Dub', language: 'pl', codec: 'aac', channels: 2 }];
  assert.equal(matchTrack(tracks, { language: 'pl', title: 'Dub', codec: 'aac', channels: 2 })?.index, 5);
});
test('native subtitle parsing retains timing and line breaks without rendering HTML', () => {
  const cues = parseVtt('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\n<i>Hello</i>\nworld\n\n00:03.000 --> 00:04.000\nNext');
  assert.deepEqual(cues, [{ start: 1, end: 2.5, text: 'Hello\nworld' }, { start: 3, end: 4, text: 'Next' }]);
});

test('a saved copy serves online playback only when its single audio track and text subtitles cover the choice', () => {
  const track = (index: number, language: string, extra = {}) => ({ index, language, title: '', ...extra });
  const full = { duration: 5, directPlay: true, audio: [track(1, 'jpn'), track(2, 'eng')], embedded: [track(3, 'eng', { text: true }), track(4, 'eng', { bitmap: true })], uploaded: [] };
  const saved = { ...full, audio: [full.audio[0]], embedded: [full.embedded[0]] };
  assert.equal(savedServes(saved, full), true);
  assert.equal(savedServes(saved, full, { audio: { language: 'jpn', title: '' }, subtitle: { language: 'eng', title: '' } }), true);
  assert.equal(savedServes(saved, full, { audio: { language: 'eng', title: '' } }), false);
  assert.equal(savedServes(saved, full, { audioDelay: -.5 }), false);
  assert.equal(savedServes(saved, { ...full, embedded: [full.embedded[1]] }, { subtitle: { language: 'eng', title: '' } }), false);
});

test('a save starts with the tracks playback would open and remembers only tracks the viewer changed', () => {
  const track = (index: number, language: string, extra = {}) => ({ index, language, title: '', ...extra });
  const info = { duration: 5, directPlay: true, audio: [track(1, 'eng'), track(2, 'jpn', { default: true })], embedded: [track(3, 'eng', { text: true }), track(4, 'pol', { bitmap: true })], uploaded: [] };
  assert.deepEqual(offlineStart(info), { audio: 2, burn: null });
  assert.deepEqual(offlineStart(info, undefined, { trackDefaults: { audio: 'en', subtitles: 'always', subtitleLanguage: 'en' } }), { audio: 1, burn: null });
  assert.deepEqual(offlineStart(info, undefined, { trackDefaults: { subtitles: 'always', subtitleLanguage: 'pl' } }), { audio: 2, burn: 4 });
  assert.deepEqual(offlineStart(info, { audio: { language: 'eng', title: '' }, off: true }, { trackDefaults: { subtitles: 'always', subtitleLanguage: 'pl' } }), { audio: 1, burn: null });
  const start = { audio: 2, burn: null };
  assert.equal(offlineTrackPatch(info, start, { audio: 2, burn: null }), null);
  assert.deepEqual(offlineTrackPatch(info, start, { audio: 1, burn: 4 }), { audio: { language: 'eng', title: '', codec: undefined, channels: undefined }, subtitle: { language: 'pol', title: '', codec: undefined, channels: undefined }, off: false });
  assert.deepEqual(offlineTrackPatch(info, { audio: 2, burn: 4 }, { audio: 2, burn: null }), { off: true });
});

test('sidecar subtitle files appear in offline text choices, playback track lists and saved-copy matching', () => {
  const track = (index: number, language: string, extra = {}) => ({ index, language, title: '', ...extra });
  const sidecar = { id: 42, language: 'en', title: 'Subtitle file', codec: 'srt', forced: false, sdh: false };
  const full = {
    duration: 5, directPlay: true, audio: [track(1, 'jpn')],
    embedded: [track(3, 'de', { text: true, title: 'German' }), track(4, 'pl', { bitmap: true })],
    uploaded: [{ id: 7, language: 'fr', name: 'French' }],
    files: [sidecar],
  };
  assert.deepEqual(subtitleTracks(full).filter(isTextCaption).map(t => [t.index, t.language, t.title]), [
    [3, 'de', 'German'],
    [uploadSubtitleIndex(7), 'fr', 'French'],
    [sidecarSubtitleIndex(42), 'en', 'Subtitle file'],
  ]);
  assert.deepEqual(offlineStart(full, undefined, { trackDefaults: { subtitles: 'always', subtitleLanguage: 'en' } }), { audio: 1, burn: null });
  const choice = { subtitle: { language: 'en', title: 'Subtitle file', codec: 'srt' } };
  assert.equal(savedServes({ ...full, embedded: [full.embedded[0]], files: [sidecar] }, full, choice), true);
  assert.equal(savedServes({ ...full, embedded: [full.embedded[0]], files: [] }, full, choice), false);
  assert.deepEqual(subtitleTracks({ duration: 5, directPlay: true, audio: [], embedded: [], uploaded: [] }), []);
});

test('subtitleTracks separates high upload ids from 24-bit sidecar ids for routing and remembered choices', () => {
  const track = (index: number, language: string, extra = {}) => ({ index, language, title: '', ...extra });
  const info = {
    duration: 5, directPlay: true, audio: [track(1, 'jpn')],
    embedded: [track(0, 'en', { text: true, title: 'Embedded 0' }), track(10_000, 'en', { text: true, title: 'Embedded max' })],
    uploaded: [
      { id: 1, language: 'pl', name: 'Upload 1' },
      { id: 10_000, language: 'pl', name: 'Upload 10000' },
      { id: 10_042, language: 'pl', name: 'Upload 10042' },
      { id: 2 ** 31, language: 'pl', name: 'Upload max' },
    ],
    files: [
      { id: 0, language: 'en', title: 'Sidecar 0', codec: 'srt', forced: false, sdh: false },
      { id: 42, language: 'en', title: 'Sidecar 42', codec: 'srt', forced: false, sdh: false },
      { id: 0xffffff, language: 'en', title: 'Sidecar 24bit', codec: 'srt', forced: false, sdh: false },
      { id: 2 ** 24, language: 'en', title: 'Sidecar max', codec: 'srt', forced: false, sdh: false },
    ],
  };
  const tracks = subtitleTracks(info);
  assert.equal(new Set(tracks.map(t => t.index)).size, tracks.length);
  assert.deepEqual(tracks.map(t => subtitleRouteKey(t.index)), [
    'e0', 'e10000',
    'u1', 'u10000', 'u10042', `u${2 ** 31}`,
    'f0', 'f42', `f${0xffffff}`, `f${2 ** 24}`,
  ]);
  const picked = initialTracks({ audio: info.audio, subtitles: tracks }, { subtitle: { language: 'pl', title: 'Upload 10042', codec: 'vtt' } }, {});
  assert.equal(picked.subtitle, uploadSubtitleIndex(10_042));
  assert.equal(savedServes({ ...info, files: [] }, info, { subtitle: { language: 'pl', title: 'Upload 10042', codec: 'vtt' } }), true);
});

test('Season 0 stays its own season called Specials, and a missing season counts as season 1', () => {
  const special = { ...episode('special', 1), season: 0 }, unnumbered = { ...episode('plain', 1), season: undefined as unknown as number };
  assert.deepEqual(seasonKeys([episode('two', 2), unnumbered, special]), [0, 1]);
  assert.equal(seasonLabel(0), 'Specials');
  assert.equal(seasonLabel(2), 'Season 2');
});

test("a show's folder groups follow its numbered seasons, and next episode stays inside one group", () => {
  const cut = { ...episode('cut', 1), seasonGroup: "Director's Cut" }, ova = { ...episode('ova', 1), seasonGroup: 'OVA' };
  const second = { ...episode('second', 1), season: 2 }, first = episode('first', 1);
  const items = [ova, cut, second, first];
  assert.deepEqual(seasonKeys(items), [1, 2, "Director's Cut", 'OVA']);
  assert.deepEqual([...items].sort(compareEpisodes).map(i => i.id), ['first', 'second', 'cut', 'ova']);
  assert.equal(seasonLabel(seasonKey(cut)), "Director's Cut");
  assert.deepEqual([sameRun(first, second), sameRun(second, cut), sameRun(cut, ova)], [true, false, false]);
  // Finishing the last numbered episode does not continue into a folder group.
  const data = blank(items);
  data.progress = { first: { position: 99, duration: 100, completed: true, updated: 1 }, second: { position: 99, duration: 100, completed: true, updated: 2 } };
  assert.deepEqual(continueItems(data, groupLibrary(data.items)), []);
  data.progress.cut = { position: 10, duration: 100, updated: 3 };
  assert.equal(continueItems(data, groupLibrary(data.items))[0].id, 'cut');
});

test('marking a season watched skips finished episodes, rewinds on unwatch and keeps a dismissed show hidden', () => {
  const list = [episode('one', 1), episode('two', 2), episode('three', 3)];
  const progress = { one: { position: 99, duration: 100, completed: true, updated: 5 }, two: { position: 10, duration: 100, updated: 6, hidden: true } };
  const watched = markedProgress(list, progress, true, { now: 50 });
  assert.deepEqual(Object.keys(watched), ['two', 'three']);
  assert.equal(watched.two.completed, true); assert.equal(watched.two.hidden, true); assert.equal(watched.three.updated, 50);
  const unwatched = markedProgress(list, { ...progress, ...watched }, false, { now: 40 });
  assert.deepEqual(Object.keys(unwatched), ['one', 'two', 'three']);
  assert.equal(unwatched.one.position, 0); assert.equal(unwatched.three.updated, 51);
  assert.deepEqual(markedProgress(list, {}, false), {});
});

test('watch history lists played titles newest first, skips marked-only ones and honours the period', () => {
  const list = [episode('one', 1), episode('two', 2), episode('three', 3), episode('four', 4)], day = 864e5, now = new Date(2026, 10, 25, 12).getTime();
  const progress = {
    one: { position: 30, duration: 100, updated: now - 8 * day }, two: { position: 99, duration: 100, completed: true, updated: now - day },
    three: { position: 0, duration: 100, completed: true, updated: now }, four: { position: 5, duration: 100, updated: 0 }, gone: { position: 9, duration: 10, updated: now },
  };
  assert.deepEqual(watchHistory(list, progress).map(row => row.item.id), ['two', 'one']);
  assert.deepEqual(watchHistory(list, progress, { since: now - 7 * day }).map(row => row.item.id), ['two']);
  assert.deepEqual(watchHistory(list, progress, { limit: 1 }).map(row => row.item.id), ['two']);
  assert.equal(dayLabel(now - 3600e3, now), 'Today'); assert.equal(dayLabel(now - day, now), 'Yesterday');
});

test('show preludes label as Prelude, skip TMDB episode metadata, sort first and advance to episode 1', () => {
  const pre: Item = { ...episode('pre', 0), title: 'Tome of the Unknown', prelude: true };
  const ep0: Item = { ...episode('ep0', 0), title: 'Zero' };
  const one = episode('one', 1), two = episode('two', 2);
  const data = blank([two, one, pre]);
  data.metadata.show = { title: 'Over the Garden Wall', episodes: { '1': { '0': { name: 'Pilot Zero' }, '1': { name: 'The Old Grist Mill' } } } };

  assert.equal(isPrelude(pre), true);
  assert.equal(isPrelude(ep0), false);
  assert.equal(isPrelude(one), false);
  assert.equal(episodeCode(pre), 'Prelude');
  assert.equal(episodeCode(ep0), 'S1 E0');
  assert.equal(episodeCode(one), 'S1 E1');
  assert.equal(episodeHeading(pre, 'Tome of the Unknown'), 'Tome of the Unknown');
  assert.equal(episodeHeading(ep0, 'Zero'), '0. Zero');
  assert.equal(episodeHeading(one, 'The Old Grist Mill'), '1. The Old Grist Mill');
  assert.equal(episodeMeta(data, pre), undefined);
  assert.equal(episodeMeta(data, ep0)?.name, 'Pilot Zero');
  assert.equal(episodeMeta(data, one)?.name, 'The Old Grist Mill');

  // A prelude that used to be a movie must not inherit its old movie metadata when the show is unmatched.
  const unmatched = blank([one, pre]);
  unmatched.metadata[pre.id] = { title: 'Old Movie Match', poster: 'artwork/movie.jpg' };
  assert.deepEqual(metadataFor(unmatched, pre), {});

  const [group] = groupLibrary(data.items);
  assert.deepEqual(group.map(i => i.id), ['pre', 'one', 'two']);
  assert.equal(resumeItem(data, group).id, 'pre');

  data.progress.pre = { position: 99, duration: 100, completed: true, updated: 10 };
  assert.equal(continueItems(data, [group])[0].id, 'one');
  assert.equal(resumeItem(data, group).id, 'one');
});

test('the saved view collapses and resumes among saved files only', () => {
  const standard = { ...episode('one', 1), episodeEditionGroup: 'e1', editionLabel: 'one' }, extended = { ...episode('one-x', 1), episodeEditionGroup: 'e1', editionLabel: 'Extended' };
  const data = { ...blank([standard, extended, episode('two', 2)]), features: ['episodeEditions', 'editionPrefs'], preferences: { editions: { e1: 'one-x' } } };
  const saved = { ...data, items: data.items.filter(item => item.id !== 'one-x') };
  assert.deepEqual(groupLibrary(saved.items, saved)[0].map(i => i.id), ['one', 'two'], 'the saved standard file stays listed though Extended is remembered');
  assert.equal(resumeItem(saved, groupLibrary(saved.items, saved)[0]).id, 'one');
});

test('watched labels follow the episode, whichever edition finished', () => {
  const standard = { ...episode('one', 1), episodeEditionGroup: 'e1' }, extended = { ...episode('one-x', 1), episodeEditionGroup: 'e1' };
  const data = { ...blank([standard, extended, episode('two', 2)]), progress: { 'one-x': { position: 100, duration: 100, completed: true, updated: 3 } } };
  assert.equal(episodeWatched(data, standard), true);
  assert.equal(episodeWatched(data, data.items[2]), false);
  assert.equal(data.progress.one, undefined, 'the standard file keeps its own, empty resume state');
});

test('removing a saved title reaches every saved edition, and the dismissal covers every watched one', () => {
  const standard = { ...episode('one', 1), episodeEditionGroup: 'e1' }, extended = { ...episode('one-x', 1), episodeEditionGroup: 'e1' };
  const data = { ...blank([standard, extended, episode('two', 2)]), features: ['episodeEditions', 'editionPrefs'], preferences: { editions: { e1: 'one-x' } } };
  const shown = groupLibrary(data.items, data)[0];
  assert.deepEqual(shown.map(i => i.id), ['one-x', 'two']);
  assert.deepEqual(includeEpisodeEditions(shown, data.items).map(i => i.id).sort(), ['one', 'one-x', 'two'], 'remove and dismiss start from every file of the title');
});

test('marking offline keeps a show dismissed when the dismissal sits on a file that is not saved', () => {
  const base = { kind: 'show', groupId: 'show', group: 'Show', season: 1, episodeEditionGroup: 'g' };
  const file = (id: string, episode: number, extra = {}) => ({ ...base, id, title: id, episode, episodeEditionGroup: 'e' + episode, ...extra }) as never as Item;
  // E01 was streamed and dismissed but never saved; E02 and E03 are saved.
  const server = { items: [file('e1', 1), file('e2', 2), file('e3', 3)], progress: {} } as never as Library;
  const progress = { e1: { position: 5, duration: 10, completed: false, hidden: true, updated: 10 } };
  const view = offlineView(server, new Set(['e2', 'e3']), progress);
  assert.deepEqual(view.items.map(item => item.id), ['e2', 'e3']);
  const episodesOf = (item: Item) => includeEpisodeEditions(showEpisodes(view, item), view.catalog);
  const marked = markedProgress([view.items[0]], view.progress, true, { now: 50, episodesOf });
  assert.equal(marked.e2.hidden, true, 'E01 is hidden, so the mark must not bring the show back');
  const saved = markedProgress([view.items[0]], view.progress, true, { now: 50, episodesOf: item => view.items.filter(other => other.groupId === item.groupId) });
  assert.equal(saved.e2.hidden, false, 'what the old saved-only catalogue did');
});

test('dismissing a show offline and then marking another saved episode keeps it dismissed within one session', () => {
  const file = (id: string, episode: number) => ({ id, title: id, groupId: 'show', group: 'Show', kind: 'show', season: 1, episode, format: 'MKV' }) as Item;
  const server = { items: [file('e1', 1), file('e2', 2), file('e3', 3)], progress: {} } as never as Library;
  // E01 streamed earlier and is visible in Continue watching; only E02 and E03 are saved.
  const view = offlineView(server, new Set(['e2', 'e3']), { e1: { position: 5, duration: 10, completed: false, updated: 10 } });
  // The dismissal covers every file of the show, saved or not, so the progress it writes reaches E01 too.
  const scope = dismissalScope(view, view.items[0], view.items);
  const dismissed = applyDismissals(scope, view.progress, { e2: { id: 'e2', at: 20 } });
  assert.equal(dismissed.e1.hidden, true, 'the unsaved file is dismissed in memory as well');
  const episodesOf = showIndex(view);
  const marked = markedProgress([view.items[0]], dismissed, true, { now: 50, episodesOf });
  assert.equal(marked.e2.hidden, true, 'marking E02 does not write hidden:false');
  const before = applyDismissals(view.items, view.progress, { e2: { id: 'e2', at: 20 } });
  assert.equal(markedProgress([view.items[0]], before, true, { now: 50, episodesOf }).e2.hidden, false, 'what dismissing only the saved files did');
});

test('the show index collects each show once for a whole marking batch', () => {
  const file = (id: string, group: string) => ({ id, title: id, groupId: group, group, kind: 'show', season: 1, episode: 1, format: 'MKV' }) as Item;
  const episodesOf = showIndex({ items: [file('a1', 'a'), file('a2', 'a'), file('b1', 'b')] } as never as Library);
  assert.equal(episodesOf(file('a1', 'a')), episodesOf(file('a2', 'a')), 'the same list, built once');
  assert.deepEqual(episodesOf(file('a1', 'a')).map(item => item.id), ['a1', 'a2']);
});

test('a bulk mark reads the catalogue and each show once, however many episodes it marks', () => {
  const file = (id: string, episode: number, extra = {}) => ({ id, title: id, groupId: 'show', group: 'Show', kind: 'show', season: 1, episode, format: 'MKV', episodeEditionGroup: 'e' + episode, ...extra }) as Item;
  const items = [...Array.from({ length: 60 }, (_, index) => file('f' + index, index + 1)), file('f0-cut', 1)];
  const progress = { 'f0-cut': { position: 1, duration: 1, completed: true, updated: 1 } };
  const watched = episodeWatcher(items, progress);
  for (const item of items) assert.equal(watched(item), episodeCompleted(item, items, progress), item.id);
  let looked = 0;
  const marked = markedProgress(items.slice(1, 61), progress, true, { now: 5, episodesOf: () => { looked++; return items; } });
  assert.equal(Object.keys(marked).length, 59);
  assert.equal(looked, 1, 'the show is checked once for the whole batch');
});
