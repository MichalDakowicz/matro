const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../packages/core/client/track-groups.js');

const subs = [
  { index: 2, language: 'eng', title: 'English', codec: 'subrip', text: true, default: true },
  { index: 3, language: 'eng', title: 'English (SDH)', codec: 'subrip', text: true },
  { index: 4, language: 'eng', title: 'English', codec: 'hdmv_pgs_subtitle', bitmap: true },
  { index: 5, language: 'ger', title: 'Forced', codec: 'subrip', text: true, forced: true },
  { index: 6, language: 'pol', title: '', codec: 'subrip', text: true },
  { index: 7, language: 'und', title: '', codec: 'subrip', text: true },
  { index: 8, language: 'eng', title: 'Director commentary', codec: 'subrip', text: true },
  { index: 9, language: 'fre', title: '', codec: 'eia_608', text: false, bitmap: false },
];

test('tracks group by language with the account languages first and unknown last', async () => {
  const { groupTracks } = await load();
  const groups = groupTracks(subs, { preferences: { trackDefaults: { subtitleLanguage: 'pl', audio: 'en' } } });
  assert.deepEqual(groups.map(g => g.name), ['Polish', 'English', 'French', 'German', 'Unknown language']);
  assert.deepEqual(groups.filter(g => g.preferred).map(g => g.language), ['pl', 'en']);
  // Without preferences the audio's language leads.
  assert.equal(groupTracks(subs, { audioLanguage: 'ger' })[0].name, 'German');
});

test('flags come from dispositions and titles, titles drop what the language and flags already say', async () => {
  const { groupTracks, trackTitle, trackFlags, flagLabels, channelLabel } = await load();
  const english = groupTracks(subs).find(g => g.language === 'en');
  assert.deepEqual(english.tracks.map(e => [e.track.index, e.title, e.labels]), [[2, '', ['Default']], [3, '', ['SDH']], [8, 'Director', ['Commentary']]]);
  // The bitmap copy of the plain English track folds away; it is still reachable from the group.
  assert.deepEqual(english.folded.map(e => e.track.index), [4]);
  assert.equal(trackTitle({ language: 'jpn', title: 'Japanese [Signs & Songs]' }), 'Signs & Songs');
  assert.deepEqual(flagLabels(trackFlags({ title: 'CC', forced: true })), ['Forced', 'SDH']);
  assert.deepEqual([1, 2, 6, 8, 3].map(channelLabel), ['Mono', 'Stereo', '5.1', '7.1', '3 channels']);
});

test('unplayable tracks fold, the selected track never folds, and the filter matches names and flags', async () => {
  const { groupTracks, matchesTrack } = await load();
  const french = groupTracks(subs).find(g => g.language === 'fr');
  assert.equal(french.tracks.length, 0); assert.equal(french.folded.length, 1);
  const english = groupTracks(subs, { selected: 4 }).find(g => g.language === 'en');
  assert.ok(english.tracks.some(e => e.track.index === 4));
  const group = groupTracks(subs).find(g => g.language === 'en');
  assert.equal(matchesTrack(group, group.tracks[1], 'eng sdh'), true);
  assert.equal(matchesTrack(group, group.tracks[1], 'english forced'), false);
});

test('the player names the picture size by its 16:9 height', async () => {
  const { resolutionLabel } = await import('../packages/core/client/quality.js');
  assert.deepEqual([[1920, 800], [1920, 1080], [3840, 1600], [1280, 720], [640, 360], [0, 0]].map(([w, h]) => resolutionLabel(w, h)), ['1080p', '1080p', '4K', '720p', 'SD', '']);
});

test('titles keep their own punctuation', async () => {
  const { trackTitle } = await load();
  assert.equal(trackTitle({ language: 'pl', title: 'Northbound.2020.WEB' }), 'Northbound.2020.WEB');
  assert.equal(trackTitle({ language: 'spa', title: 'Español (España)' }), 'Español (España)');
  assert.equal(trackTitle({ language: 'eng', title: 'English (SDH)' }), '');
});

test('tracks that would read the same get their format, or their number when the format repeats too', async () => {
  const { groupTracks } = await load();
  const spanish = groupTracks([
    { index: 2, language: 'spa', title: '', codec: 'subrip', text: true },
    { index: 3, language: 'spa', title: '', codec: 'hdmv_pgs_subtitle', bitmap: true },
    { index: 4, language: 'spa', title: '', codec: 'subrip', text: true },
    { index: 5, language: 'spa', title: 'Latino', codec: 'subrip', text: true },
  ]).find(g => g.language === 'es');
  const detail = Object.fromEntries([...spanish.tracks, ...spanish.folded].map(e => [e.track.index, e.detail]));
  assert.deepEqual(detail, { 2: 'Track 1', 3: 'PGS', 4: 'Track 3', 5: undefined });
});

test('a found subtitle keeps its whole release name, and a language code in it is not a kind', async () => {
  const { trackTitle, trackFlags } = await import('../packages/core/client/track-groups.js');
  const found = { found: true, language: 'pl', title: 'Northbound.2020.PL.HI.1080p' };
  assert.equal(trackTitle(found), found.title);
  assert.equal(trackFlags(found).sdh, false);
});

test('a title opens with the subtitle added to it, among equal names, until it is replaced or deleted', async () => {
  const { addedPatch, choiceFor, initialTracks, mergePreferences, pickedPatch } = await import('../packages/core/client/track-preferences.js');
  const { groupTracks } = await load();
  const found = (id, more) => ({ index: 100000000 + id, uploadId: id, uploaded: true, found: true, sidecar: true, text: true, language: 'en', title: 'Same.Release', codec: 'vtt', ...more });
  const subtitles = [found(1, { sdh: true }), found(2), found(3)], details = { audio: [], subtitles };
  let preferences = mergePreferences({}, { tracks: { show: { off: true } } });
  const patch = change => { preferences = mergePreferences(preferences, { tracks: { show: change } }); };
  const opens = item => initialTracks(details, choiceFor(preferences, 'show', item), preferences).subtitle;
  patch(addedPatch('e1', subtitles[2]));
  patch(addedPatch('e2', subtitles[0]));
  assert.deepEqual([opens('e1'), opens('e2'), opens('e3')], [subtitles[2].index, subtitles[0].index, null], 'each episode its own, and the show stays off elsewhere');
  patch({ off: true, ...pickedPatch('e1') });
  assert.deepEqual([opens('e1'), opens('e2')], [null, subtitles[0].index]);
  assert.equal(initialTracks({ audio: [], subtitles: subtitles.slice(1) }, choiceFor(preferences, 'show', 'e2'), preferences).subtitle, null, 'deleted: the show choice again');
  // All three are listed: none is folded away as a repeat.
  assert.equal(groupTracks(subtitles.map(t => ({ ...t, sdh: false })))[0].tracks.length, 3);
});

test('a file next to the video is remembered by what it is, not by its place in the folder', async () => {
  const { addedPatch, choiceFor, initialTracks } = await import('../packages/core/client/track-preferences.js');
  const file = (index, title) => ({ index, title, language: 'en', codec: 'vtt', sidecar: true, text: true });
  const preferences = { tracks: { film: addedPatch('a', file(10001, '2')) } };
  assert.equal(initialTracks({ audio: [], subtitles: [file(10000, 'Subtitle file'), file(10001, '1'), file(10002, '2')] }, choiceFor(preferences, 'film', 'a'), preferences).subtitle, 10002);
});
