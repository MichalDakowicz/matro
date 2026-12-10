const path = require('node:path');
const { describe, idFor } = require('../media-scan.cjs');

const CUT = /\b(?:director['’]?s[ ._-]+cut|(?:the[ ._-]+)?(?:final|alternate|special|collector['’]?s)[ ._-]+(?:cut|edition|version)|(?:theatrical|extended)(?:[ ._-]+(?:cut|edition|version))?|unrated|remastered|restored|imax)\b/gi;
// Plex and Jellyfin name an edition in braces: "Film (1999) {edition-Director's Cut}".
const TAG = /\{edition-([^}]+)\}/gi;
const QUALITY = /\b(?:\d{3,4}p|4k|uhd|x26[45]|h[ .]?[ ]?26[45]|hevc|av1)\b/gi;
const separator = /^[ ._[\]()-]+|[ ._[\]()-]+$/g;
const normalized = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pretty = label => label.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/(^|\s)\p{L}/gu, letter => letter.toUpperCase()).replace(/\bImax\b/g, 'IMAX');

// One file's edition facts: the stem that names the title, and the labels the name carries.
function parseName(file) {
  const filename = path.basename(file, path.extname(file)), tags = [];
  const words = filename.replace(TAG, (_, tag) => { tags.push(tag.trim()); return ' '; }).replace(/[._]/g, ' ');
  const cuts = (words.match(CUT) || []).map(pretty), qualities = words.match(QUALITY) || [];
  const stem = words.replace(CUT, '').replace(QUALITY, '').replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+/g, ' ').replace(/[ ._-]+$/, '').replace(/^[ ._-]+/, '');
  const labels = [...tags, ...cuts, ...qualities.map(q => q.trim())];
  return { filename, stem, labeled: labels.length > 0, label: labels.length ? [...new Set(labels)].join(' · ') : filename };
}

function movieEditions(entries, rows) {
  const candidates = new Map(), editions = new Map();
  for (const { file } of entries) {
    const row = rows.get(file);
    const folder = path.dirname(file);
    const { stem, label, labeled } = parseName(file);
    if (row.kind === 'show') {
      // Two files of one episode ("S01E01" and "S01E01 Extended") are editions; a "Part 1" and "Part 2" carry no label and stay apart.
      const key = `${row.groupKey}:${row.seasonGroup ?? ''}:${row.season}:${row.episode}`;
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push({ file, title: row.title, year: row.year, label, labeled, episode: true });
      continue;
    }
    const parsed = describe(stem + path.extname(file)), directory = describe(folder + '.mkv');
    const title = parsed.title.replace(QUALITY, '').replace(separator, '').replace(/\s+/g, ' ').trim() || directory.title;
    const year = parsed.year ?? (normalized(title) === normalized(directory.title) ? directory.year : null);
    const key = path.resolve(folder) + ':' + normalized(title) + ':' + (year || '');
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push({ file, title, year, label, labeled });
  }
  for (const [key, members] of candidates) {
    if (members.length < 2 || members[0].episode && !members.some(member => member.labeled)) continue;
    const group = idFor('editions:' + key);
    for (const member of members) editions.set(member.file, { ...member, group });
  }
  return editions;
}
module.exports = { movieEditions };
