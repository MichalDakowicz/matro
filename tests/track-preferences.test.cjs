const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../packages/core/client/track-preferences.js');
const audio = [{ index: 1, language: 'eng', title: '', default: true }, { index: 2, language: 'pol', title: 'Lektor' }, { index: 3, language: 'pl', title: 'Dubbing', default: true }];
const subs = [
  { index: 4, language: 'pol', title: '', text: true, forced: true },
  { index: 5, language: 'eng', title: 'SDH', text: true },
  { index: 6, language: 'eng', title: '', text: true },
  { index: 7, language: 'eng', title: 'Signs', text: true, forced: true },
  { index: 8, language: 'jpn', title: '', bitmap: true },
  { index: 9, language: 'eng', title: 'junk' }
];
const prefs = trackDefaults => ({ trackDefaults });

test('no defaults keeps the default audio track and no subtitles', async () => {
  const { initialTracks } = await load();
  assert.deepEqual(initialTracks({ audio, subtitles: subs }, undefined, {}), { audio: 1, subtitle: null });
});

test('preferred audio language matches 3-letter and 2-letter codes, preferring the default track', async () => {
  const { initialTracks } = await load();
  assert.equal(initialTracks({ audio, subtitles: [] }, undefined, prefs({ audio: 'pl' })).audio, 3);
  assert.equal(initialTracks({ audio, subtitles: [] }, undefined, prefs({ audio: 'de' })).audio, 1);
});

test('subtitle modes', async () => {
  const { initialTracks } = await load();
  const pick = (trackDefaults, tracks = audio) => initialTracks({ audio: tracks, subtitles: subs }, undefined, prefs(trackDefaults)).subtitle;
  assert.equal(pick({ audio: 'pl', subtitles: 'off', subtitleLanguage: 'en' }), null);
  assert.equal(pick({ audio: 'pl', subtitles: 'forced' }), 4);
  assert.equal(pick({ audio: 'en', subtitles: 'forced' }), 7);
  assert.equal(pick({ audio: 'ja', subtitles: 'forced' }, [{ index: 1, language: 'jpn' }]), null);
  assert.equal(pick({ subtitles: 'always', subtitleLanguage: 'en' }), 6);
  assert.equal(pick({ subtitles: 'always', subtitleLanguage: 'ja' }), 8);
  assert.equal(pick({ subtitles: 'always', subtitleLanguage: 'de' }), null);
  assert.equal(pick({ subtitles: 'always' }), null);
});

test('an explicit choice for the title always wins over the defaults', async () => {
  const { initialTracks } = await load();
  const choice = { audio: { language: 'eng', title: '' }, subtitle: null, off: true };
  assert.deepEqual(initialTracks({ audio, subtitles: subs }, choice, prefs({ audio: 'pl', subtitles: 'always', subtitleLanguage: 'en' })), { audio: 1, subtitle: null });
  const picked = { audio: { language: 'pol', title: 'Lektor' }, subtitle: { language: 'eng', title: 'SDH' } };
  assert.deepEqual(initialTracks({ audio, subtitles: subs }, picked, prefs({ audio: 'en', subtitles: 'off' })), { audio: 2, subtitle: 5 });
});

test('partial remembered choices keep the defaults for untouched tracks', async () => {
  const { initialTracks } = await load();
  const details = { audio, subtitles: subs };
  const preferences = prefs({ audio: 'pl', subtitles: 'always', subtitleLanguage: 'en' });
  assert.deepEqual(initialTracks(details, { delay: 2 }, preferences), { audio: 3, subtitle: 6 });
  assert.deepEqual(initialTracks(details, { audio: { language: 'eng', title: '' } }, preferences), { audio: 1, subtitle: 6 });
  assert.deepEqual(initialTracks(details, { subtitle: null, off: true }, preferences), { audio: 3, subtitle: null });
});

test('a saved copy with several audio tracks serves any of them only where the player can switch', async () => {
  const { savedServes } = await load();
  const full = { audio, subtitles: subs }, saved = { audio: [audio[0], audio[2]], subtitles: [subs[2]] };
  assert.equal(savedServes(saved, full, undefined, prefs({ audio: 'pl' })), true);
  assert.equal(savedServes(saved, full, undefined, prefs({ audio: 'pl' }), false), false, 'the first saved track is the only one that plays');
  assert.equal(savedServes(saved, full, undefined, {}, false), true);
  assert.equal(savedServes({ ...saved, audio: [audio[0], audio[1]] }, full, undefined, prefs({ audio: 'pl' })), false, 'a track left out of the copy needs the stream');
});

test('a save keeps every chosen audio track, in order, and asks the server for them as one list', async () => {
  const { keptAudio, offlineParams } = await import('../packages/core/client/offline-rules.js');
  assert.deepEqual(keptAudio(audio, { audio: 3, extraAudio: [1] }).map(track => track.index), [3, 1]);
  assert.deepEqual(keptAudio(audio, { audio: 2 }).map(track => track.index), [2]);
  assert.deepEqual(keptAudio(audio, { audio: 9, extraAudio: [1] }).map(track => track.index), [1], 'an unknown first choice falls back to the first track');
  assert.deepEqual(keptAudio(audio, { audio: 1, extraAudio: [9] }).map(track => track.index), [1]);
  assert.equal(offlineParams({ audio: 3, extraAudio: [1, 2] }).get('audio'), '3,1,2');
  assert.equal(offlineParams({ audio: 3 }).get('audio'), '3');
  assert.equal(offlineParams({ audio: null }).has('audio'), false);
});

test('only a server that advertises api 3 is sent several audio tracks', async () => {
  const { multiAudioServer } = await import('../packages/core/client/offline-rules.js');
  assert.equal(multiAudioServer({}), false, '0.7.12 and older send no level');
  assert.equal(multiAudioServer({ api: 2 }), false, '0.9.4 takes one audio track');
  assert.equal(multiAudioServer({ api: 3 }), true);
  assert.equal(multiAudioServer(null), false);
});

test('bad stored defaults fall back to off', async () => {
  const { trackDefaults } = await load();
  assert.deepEqual(trackDefaults({ trackDefaults: { audio: 5, subtitles: 'x', subtitleLanguage: '!!' } }), { audio: '', subtitles: 'off', subtitleLanguage: '' });
});

test('one rule decides whether a saved copy has the tracks a title opens with', async () => {
  const { savedServes } = await load();
  const full = { audio, subtitles: subs }, saved = { audio: [audio[0]], subtitles: [subs[2]] };
  assert.equal(savedServes(saved, full, undefined, {}), true);
  assert.equal(savedServes(saved, full, undefined, prefs({ subtitles: 'always', subtitleLanguage: 'en' })), true);
  assert.equal(savedServes(saved, full, undefined, prefs({ audio: 'pl' })), false);
  assert.equal(savedServes(saved, full, { subtitle: { language: 'jpn', title: '' } }, {}), false);
  assert.equal(savedServes(saved, full, { audioDelay: .3 }, {}), false);
  assert.equal(savedServes(saved, full, { audioDelay: 0 }, {}), true);
});

test('embedded, sidecar and uploaded subtitle indexes never collide across full id ranges', async () => {
  const {
    SIDECAR_SUBTITLE_OFFSET, UPLOAD_SUBTITLE_OFFSET,
    sidecarSubtitleIndex, uploadSubtitleIndex, subtitleRouteKey,
  } = await import('../packages/core/client/subtitle-index.js');

  const maxEmbedded = 10_000;
  const maxSidecarId = 2 ** 24;
  const maxUploadId = 2 ** 31;

  assert.ok(maxEmbedded < sidecarSubtitleIndex(0));
  assert.ok(sidecarSubtitleIndex(maxSidecarId) < uploadSubtitleIndex(1));
  assert.equal(SIDECAR_SUBTITLE_OFFSET, 20_000);
  assert.ok(Number.isSafeInteger(uploadSubtitleIndex(maxUploadId)));

  const embeddedIds = [0, 1, 99, 9_999, maxEmbedded];
  const sidecarIds = [0, 1, 42, 9_999, 10_000, 10_042, 0xfffffe, 0xffffff, maxSidecarId];
  const uploadIds = [1, 5, 9_999, 10_000, 10_042, 20_000, 0xffffff, 2 ** 24, 100_000_000, maxUploadId - 1, maxUploadId];

  const all = [
    ...embeddedIds.map(id => [id, `e${id}`]),
    ...sidecarIds.map(id => [sidecarSubtitleIndex(id), `f${id}`]),
    ...uploadIds.map(id => [uploadSubtitleIndex(id), `u${id}`]),
  ];
  assert.equal(new Set(all.map(([index]) => index)).size, all.length);
  for (const [index, route] of all) assert.equal(subtitleRouteKey(index), route);
});

test('remembered subtitle choices and older web saved copies map legacy upload indexes without switching tracks', async () => {
  const { initialTracks, savedServes } = await load();
  const {
    normalizeSavedWebSubtitles, sidecarSubtitleIndex, subtitleRouteKey, uploadSubtitleIndex,
  } = await import('../packages/core/client/subtitle-index.js');

  const uploadedHigh = { index: uploadSubtitleIndex(10_042), language: 'pl', title: 'Polish upload', codec: 'vtt', text: true, uploaded: true, uploadId: 10_042 };
  const sidecarSameLow = { index: sidecarSubtitleIndex(42), language: 'en', title: 'Subtitle file', codec: 'srt', text: true, sidecar: true };
  const embeddedPl = { index: 2, language: 'pl', title: 'Embedded', codec: 'subrip', text: true };
  const fullHigh = { audio: [audio[0]], subtitles: [embeddedPl, uploadedHigh, sidecarSameLow] };

  // Remembered choice for an upload whose old 10000+id would have landed on sidecar 20042.
  const picked = initialTracks(fullHigh, { subtitle: { language: 'pl', title: 'Polish upload', codec: 'vtt' } }, {});
  assert.equal(picked.subtitle, uploadSubtitleIndex(10_042));
  assert.equal(subtitleRouteKey(picked.subtitle), 'u10042');
  assert.equal(subtitleRouteKey(sidecarSameLow.index), 'f42');

  // An older saved web copy stored upload id 5 at legacy index 10005.
  const legacySaved = {
    info: {
      audio: [audio[0]],
      subtitles: [
        { index: 1, language: 'en', title: 'Embedded', codec: 'subrip', text: true },
        { index: 10005, language: 'pl', title: 'Polish', codec: 'vtt', text: true, sidecar: true, uploaded: true, uploadId: 5 },
        { index: 20042, language: 'en', title: 'Subtitle file', codec: 'srt', text: true, sidecar: true },
      ],
    },
    subtitles: { 1: 'WEBVTT embedded', 10005: 'WEBVTT old upload', 20042: 'WEBVTT sidecar' },
  };
  const currentFull = {
    audio: [audio[0]],
    subtitles: [
      { index: 1, language: 'en', title: 'Embedded', codec: 'subrip', text: true },
      { index: uploadSubtitleIndex(5), language: 'pl', title: 'Polish', codec: 'vtt', text: true, sidecar: true, uploaded: true, uploadId: 5 },
      { index: uploadSubtitleIndex(9), language: 'fr', title: 'New upload', codec: 'vtt', text: true, sidecar: true, uploaded: true, uploadId: 9 },
      { index: sidecarSubtitleIndex(42), language: 'en', title: 'Subtitle file', codec: 'srt', text: true, sidecar: true },
    ],
  };
  const choice = { subtitle: { language: 'pl', title: 'Polish', codec: 'vtt' } };
  assert.equal(savedServes(legacySaved.info, currentFull, choice, {}), true);
  assert.equal(savedServes(legacySaved.info, currentFull, { subtitle: { language: 'fr', title: 'New upload', codec: 'vtt' } }, {}), false);

  const normalized = normalizeSavedWebSubtitles(legacySaved);
  assert.deepEqual(normalized.info.subtitles.map(t => t.index), [1, uploadSubtitleIndex(5), sidecarSubtitleIndex(42)]);
  assert.equal(normalized.subtitles[uploadSubtitleIndex(5)], 'WEBVTT old upload');
  assert.equal(normalized.subtitles[sidecarSubtitleIndex(42)], 'WEBVTT sidecar');
  assert.equal(normalized.subtitles[1], 'WEBVTT embedded');

  // If an old broken record had an upload colliding on the exact same index as a sidecar, do not copy the sidecar's text onto the upload.
  const collided = normalizeSavedWebSubtitles({
    info: {
      subtitles: [
        { index: 20042, language: 'pl', title: 'Collided upload', codec: 'vtt', text: true, uploaded: true, uploadId: 10_042 },
        { index: 20042, language: 'en', title: 'Sidecar', codec: 'srt', text: true, sidecar: true },
      ],
    },
    subtitles: { 20042: 'WEBVTT sidecar' },
  });
  assert.equal(collided.subtitles[uploadSubtitleIndex(10_042)], undefined);
  assert.equal(collided.subtitles[20042], 'WEBVTT sidecar');
});
