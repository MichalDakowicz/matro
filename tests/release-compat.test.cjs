const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The parser that shipped movie editions (0.8.2-0.9.4), kept as it was, against the one in this tree.
const old = { scan: require('./fixtures/v0.9.4/media-scan.cjs'), editions: require('./fixtures/v0.9.4/server/movie-editions.js') };
const now = { scan: require('../packages/core/media-scan.cjs'), editions: require('../packages/core/server/movie-editions.js') };

// Every media file name the tests and fixtures mention, plus the names this branch had to get right.
const mentioned = new Set();
for (const folder of ['tests', 'apps/server/test', 'apps/mobile/src/lib', 'packages/core/server']) {
  const dir = path.resolve(__dirname, '..', folder);
  for (const file of fs.readdirSync(dir)) {
    if (!/\.(?:cjs|js|ts)$/.test(file) || file === 'release-compat.test.cjs') continue;
    for (const [, name] of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/['"`]([^'"`\n\\/$]{3,90}\.(?:mkv|mp4|m4v|avi|mov|webm|ts))['"`]/g)) mentioned.add(name);
  }
}
const added = [
  'HDR Stories (2019).mkv', 'Show REMUX.mkv', 'The HDR Stories (2019).mkv', 'The HDTV Files (2020).mkv', 'The Extras HDR Stories (2019).mkv',
  'The 4K Murders (2020).mkv', 'The UHD Files (2020).mkv', 'The Files (2020).mkv', '4K Detectives (2020).mkv', '4K (2023).mkv', 'Blade Runner 2049 (2017).mkv',
  '2001 A Space Odyssey (1968).mkv', 'Movie.2020.UHD.BluRay.mkv', 'Movie (2020) 4K.mkv', 'Movie.4K.HDR.mkv', 'Movie UHD.mkv', 'Movie.4K.2160p.mkv', 'Project UHD.mkv',
  'Space Odyssey 2010 The Year We Make Contact.mkv', 'Film.1999.1080p.WEBRip.x264-GRP.mkv', 'Film (1999) Extended.mkv', 'Film (1999) {edition-Director\'s Cut}.mkv',
  'Show.S01E01.4K.HDR.mkv', 'Show.S01E01.1080p.mkv', 'Show.S01E01.HDR.1080p.mkv', 'Show.S01E01.720p.mkv', 'Show.S01E01-4K.WEB-DL.mkv', 'Show.S01E01-04.4K.mkv',
];
const corpus = [...new Set([...mentioned, ...added])].sort();

const kind = name => { const d = now.scan.describe('/media/' + name); return d.episode != null ? 'show' : 'movie'; };
const facts = (scan, name) => { const d = scan.describe('/media/Films/' + name); return JSON.stringify({ title: d.title, year: d.year, season: d.season, episode: d.episode, group: d.group }); };
// Edition grouping is per folder, so each name goes into its own folder with a twin that differs only by an edition word.
const grouped = ({ editions }, name) => {
  const twin = name.replace(/(\.[a-z0-9]+)$/i, ' Extended$1'), folder = '/media/' + name.replace(/[^\w]/g, '_');
  const entries = [name, twin].map(file => ({ file: folder + '/' + file })), rows = new Map(entries.map(({ file }) => [file, { kind: 'movie' }]));
  const found = editions.movieEditions(entries, rows);
  return found.get(entries[0].file)?.group ?? null;
};

// A name that parses differently now, and why. Anything not listed must parse exactly as 0.9.4 did.
const intended = {
  "1080p-10bit.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "4k-10bit.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "4k-8bit.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "h264-10bit.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "h264-ac3.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "h264-eac3.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "h264-flac.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "hevc-10bit.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "uhd.mkv": "Bare codec-sample name: its leading quality word was dropped from the grouping title in 0.9.4 and is a title word now; only its edition group id differs.",
  "4K (2023).mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "4K Detectives (2020).mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "B Film 4K.mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "Movie UHD.mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "Project UHD.mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "The 4K Murders (2020).mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "The UHD Files (2020).mkv": "A 4K/UHD word inside a title was dropped from the grouping title in 0.9.4; it is a title word now (The Files and The UHD Files are different movies).",
  "Film (1999) - Extended 1080p.mkv": "Everything after the year is tail: the title and year are now read before it (0.9.4 kept \"(1999) Extended\" in the title).",
  "The HDR Stories (2019) Extended.mkv": "Everything after the year is tail: the title and year are now read before it (0.9.4 kept the edition word in the title).",
  "Film (1999) Extended.mkv": "Everything after the year is tail: the title and year are now read before it (0.9.4 kept \"(1999) Extended\" in the title).",
  "Film (1999) {edition-Director's Cut}.mkv": "Everything after the year is tail: the title and year are now read before it (0.9.4 kept \"(1999) Extended\" in the title).",
  "Film.1999.IMAX.mkv": "Everything after the year is tail: the title and year are now read before it (0.9.4 kept \"(1999) Extended\" in the title).",
  "Movie (2020) 4K.mkv": "A trailing run with a 4K/UHD/HDR word next to the resolution or source tag, or after the year, is release tail and no longer part of the title.",
  "Movie.2020.UHD.BluRay.mkv": "A trailing run with a 4K/UHD/HDR word next to the resolution or source tag, or after the year, is release tail and no longer part of the title.",
  "Movie.4K.2160p.mkv": "A trailing run with a 4K/UHD/HDR word next to the resolution or source tag, or after the year, is release tail and no longer part of the title.",
  "Movie.4K.HDR.mkv": "A trailing run with a 4K/UHD/HDR word next to the resolution or source tag, or after the year, is release tail and no longer part of the title.",
  "Show.S01E01-4K.WEB-DL.mkv": "Episode file: the release tail after the episode code (\"-\", \"4K HDR\", \"HDR\") no longer stays in the display title.",
  "Show.S01E01.4K.HDR.mkv": "Episode file: the release tail after the episode code (\"-\", \"4K HDR\", \"HDR\") no longer stays in the display title.",
  "Show.S01E01.HDR.1080p.mkv": "Episode file: the release tail after the episode code (\"-\", \"4K HDR\", \"HDR\") no longer stays in the display title.",
  "Show.S03E05-1080p.WEB-DL.mkv": "Episode file: the release tail after the episode code (\"-\", \"4K HDR\", \"HDR\") no longer stays in the display title.",
  "Show.S03E05-720p.WEB-DL.mkv": "Episode file: the release tail after the episode code (\"-\", \"4K HDR\", \"HDR\") no longer stays in the display title."
};

test('names parse as they did in 0.9.4, titles, years and movie edition group ids, except the listed changes', () => {
  const differs = [];
  for (const name of corpus) {
    const same = facts(old.scan, name) === facts(now.scan, name) && (kind(name) === 'show' || grouped(old, name) === grouped(now, name));
    if (!same) differs.push(name);
  }
  if (process.env.SHOW_COMPAT) for (const name of differs) console.log(name, '\n   ', facts(old.scan, name), kind(name) === 'show' ? '' : String(!!grouped(old, name)), '\n   ', facts(now.scan, name), kind(name) === 'show' ? '' : String(!!grouped(now, name)));
  assert.deepEqual(differs, Object.keys(intended).sort(), 'every difference from 0.9.4 is listed, and every listed one still differs');
  assert.ok(corpus.length > 100, 'the corpus holds every name the tests use: ' + corpus.length);
});
