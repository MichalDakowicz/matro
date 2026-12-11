const path = require('node:path');
const { describe, episodeIdentity, idFor, releaseStart, stripRelease } = require('../media-scan.cjs');

const CUT = /\b(?:director['’]?s[ ._-]+cut|(?:the[ ._-]+)?(?:final|alternate|special|collector['’]?s)[ ._-]+(?:cut|edition|version)|(?:theatrical|extended)(?:[ ._-]+(?:cut|edition|version))?|unrated|remastered|restored|imax)\b/gi;
// Plex and Jellyfin name an edition in braces: "Film (1999) {edition-Director's Cut}".
const TAG = /\{edition-([^}]+)\}/gi;
const QUALITY = /\b(?:\d{3,4}p|4k|uhd|x26[45]|h[ .]?[ ]?26[45]|hevc|av1)\b/gi;
const separator = /^[ ._[\]()-]+|[ ._[\]()-]+$/g;
const normalized = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pretty = label => label.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/(^|\s)\p{L}/gu, letter => letter.toUpperCase()).replace(/\bImax\b/g, 'IMAX');

// The quality labels come from the release part of the name only, as the scanner reads it; "4K" or "UHD" inside a title stays a title word.
// One file's edition facts: the stem that names the title, and the labels the name carries.
function parseName(file) {
  const filename = path.basename(file, path.extname(file)), tags = [];
  const words = filename.replace(TAG, (_, tag) => { tags.push(tag.trim()); return ' '; }).replace(/[._]/g, ' ');
  const cuts = (words.match(CUT) || []).map(pretty), tail = releaseStart(words) < 0 ? '' : words.slice(releaseStart(words)), qualities = tail.match(QUALITY) || [];
  const stem = stripRelease(words.replace(CUT, '')).replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+/g, ' ').replace(/^[ ._-]+|[ ._-]+$/g, '');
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
      if (!identity || identity.span[0] !== row.episode) continue;
      const key = JSON.stringify([row.groupKey, row.seasonGroup, row.season, identity.span, identity.parts]);
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push({ file, title: row.title, year: row.year, label, labeled, explicit, name: identity.name, season: row.season, episode: true });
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
  for (const [key, members] of candidates) {
    if (!members[0].episode) { addGroup(key, members); continue; }
    const names = new Set(members.map(member => member.name).filter(Boolean));
    // A missing name can match a single named episode with an explicit cut label. Specials and conflicting names stay distinct.
    const named = names.size === 1 && members[0].season !== 0 ? [...names][0] : '';
    const inferName = named && members.some(member => member.explicit) ? named : '';
    for (const name of ['', ...names]) {
      const versions = members.filter(member => (member.name || inferName) === name);
      addGroup(JSON.stringify([key, name]), versions);
    }
  }
  return editions;
}
module.exports = { movieEditions };
