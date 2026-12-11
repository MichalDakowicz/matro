const path = require('node:path');
const { describe, episodeIdentity, idFor, releaseStart } = require('../media-scan.cjs');

const CUT = /\b(?:director['’]?s[ ._-]+cut|(?:the[ ._-]+)?(?:final|alternate|special|collector['’]?s)[ ._-]+(?:cut|edition|version)|(?:theatrical|extended)(?:[ ._-]+(?:cut|edition|version))?|unrated|remastered|restored|imax)\b/gi;
// Plex and Jellyfin name an edition in braces: "Film (1999) {edition-Director's Cut}".
const TAG = /\{edition-([^}]+)\}/gi;
// Quality labels are read from the name's tail only, where the scanner says the release part starts.
const QUALITY = /\b(?:\d{3,4}p|4k|uhd|remux|hdr(?:10)?|hdtv|x26[45]|h[ .]?[ ]?26[45]|hevc|av1)\b/gi;
const separator = /^[ ._[\]()-]+|[ ._[\]()-]+$/g;
const normalized = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pretty = label => label.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/(^|\s)\p{L}/gu, letter => letter.toUpperCase()).replace(/\bImax\b/g, 'IMAX');

// The quality labels come from the release part of the name only, as the scanner reads it; "4K" or "UHD" inside a title stays a title word.
// One file's edition facts: the stem that names the title, and the labels the name carries.
function parseName(file) {
  const filename = path.basename(file, path.extname(file)), tags = [];
  const tagged = filename.replace(TAG, (_, tag) => { tags.push(tag.trim()); return ' '; }), words = tagged.replace(/[._]/g, ' ');
  const cuts = (words.match(CUT) || []).map(pretty), start = releaseStart(tagged), qualities = (start < 0 ? '' : tagged.slice(start)).match(QUALITY) || [];
  // The dots stay in for the tokenizer: ".2019." marks a year, and "The.Files" is a title, not a tail.
  const stem = tagged.replace(CUT, ' ').replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+/g, ' ').replace(/^[ ._-]+|[ ._-]+$/g, '');
  const labels = [...tags, ...cuts, ...qualities.map(q => q.trim())];
  return { raw: words.replace(CUT, ' '), stem, labeled: labels.length > 0, explicit: tags.length + cuts.length > 0, label: labels.length ? [...new Set(labels)].join(' · ') : filename };
}

function movieEditions(entries, rows) {
  const candidates = new Map(), editions = new Map();
  for (const { file } of entries) {
    const row = rows.get(file);
    const folder = path.dirname(file);
    const { raw, stem, label, labeled, explicit } = parseName(file);
    if (row.kind === 'show') {
      // The span and part are read before the release suffix is cut, so "1080p.WEB-DL.Part.2" keeps its part.
      const identity = episodeIdentity(raw);
      // Specials number unrelated extras from 1, so a shared code there is not a shared episode.
      if (!identity || identity.span[0] !== row.episode || row.season === 0) continue;
      // Everything after the episode code is release tail: an episode's editions are told apart by code, span and part alone.
      const key = JSON.stringify([row.groupKey, row.seasonGroup, row.season, identity.span, identity.parts]);
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push({ file, title: row.title, year: row.year, label, labeled, explicit, season: row.season, episode: true });
      continue;
    }
    const parsed = describe(stem + path.extname(file)), directory = describe(folder + '.mkv');
    const title = parsed.title.replace(separator, '').replace(/\s+/g, ' ').trim() || directory.title;
    const year = parsed.year ?? (normalized(title) === normalized(directory.title) ? directory.year : null);
    const key = path.resolve(folder) + ':' + normalized(title) + ':' + (year || '');
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push({ file, title, year, label, labeled });
  }
  function addGroup(key, members) {
    if (members.length < 2 || members[0].episode && !members.some(member => member.labeled)) return;
    const group = idFor('editions:' + key);
    for (const member of members) editions.set(member.file, { ...member, group });
  }
  for (const [key, members] of candidates) addGroup(key, members);
  return editions;
}
module.exports = { movieEditions };
