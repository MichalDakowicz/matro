const path = require('node:path');
const { describe, episodeIdentity, idFor } = require('../media-scan.cjs');

const CUT = /\b(?:director['’]?s[ ._-]+cut|(?:the[ ._-]+)?(?:final|alternate|special|collector['’]?s)[ ._-]+(?:cut|edition|version)|(?:theatrical|extended)(?:[ ._-]+(?:cut|edition|version))?|unrated|remastered|restored|imax)\b/gi;
const QUALITY = /\b(?:\d{3,4}p|4k|uhd|x26[45]|h[ .]?[ ]?26[45]|hevc|av1)\b/gi;
// Plex and Jellyfin name an edition in braces: "Film (1999) {edition-Director's Cut}".
const TAG = /\{edition-([^}]+)\}/gi;
const separator = /^[ ._[\]()-]+|[ ._[\]()-]+$/g;
const normalized = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const pretty = label => label.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/(^|\s)\p{L}/gu, letter => letter.toUpperCase()).replace(/\bImax\b/g, 'IMAX');

function movieEditions(entries, rows) {
  const candidates = new Map(), editions = new Map();
  for (const { file } of entries) {
    const row = rows.get(file);
    const folder = path.dirname(file), filename = path.basename(file, path.extname(file)), tags = [];
    const tagged = filename.replace(TAG, (_, tag) => { tags.push(tag.trim()); return ' '; });
    if (row.kind === 'show') {
      const words = tagged.replace(/[._]/g, ' '), raw = words.replace(CUT, ' ');
      // The span and part are read before the release suffix is cut, so "1080p.WEB-DL.Part.2" keeps its part.
      const identity = episodeIdentity(raw);
      // Specials number unrelated extras from 1, so a shared code there is not a shared episode.
      if (!identity || identity.span[0] !== row.episode || row.season === 0) continue;
      // Everything after the episode code is release tail: an episode's editions are told apart by code, span and part alone.
      const key = JSON.stringify([row.groupKey, row.seasonGroup, row.season, identity.span, identity.parts]);
      const labels = [...tags, ...(words.match(CUT) || []).map(pretty), ...(raw.match(QUALITY) || [])];
      if (!candidates.has(key)) candidates.set(key, []);
      candidates.get(key).push({ file, title: row.title, year: row.year, label: labels.length ? [...new Set(labels)].join(' · ') : filename, labeled: labels.length > 0, season: row.season, episode: true });
      continue;
    }
    if (row.kind !== 'movie') continue;
    // Movies are read exactly as 0.9.4 read them, so existing group ids, matches and metadata keep their keys.
    const words = tagged.replace(/[._]/g, ' '), cuts = words.match(CUT) || [], qualities = words.match(QUALITY) || [];
    const stem = words.replace(CUT, '').replace(/\(\s*\)|\[\s*\]/g, '').replace(/^[ ._-]+|[ ._-]+$/g, '');
    const parsed = describe(stem + path.extname(file)), directory = describe(folder + '.mkv');
    const title = parsed.title.replace(QUALITY, '').replace(separator, '').replace(/\s+/g, ' ').trim() || directory.title;
    const year = parsed.year ?? (normalized(title) === normalized(directory.title) ? directory.year : null);
    const key = path.resolve(folder) + ':' + normalized(title) + ':' + (year || '');
    const qualifiers = [...tags, ...cuts, ...qualities].map(label => label.trim());
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push({ file, title, year, label: qualifiers.length ? qualifiers.join(' · ') : filename });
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
