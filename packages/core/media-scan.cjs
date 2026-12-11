const path = require('node:path');
const { createHash } = require('node:crypto');

const VIDEO = new Set('mkv mp4 m4v avi mov webm flv wmv mpg mpeg ts mts m2ts vob ogv 3gp'.split(' '));
const idFor = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const numberedSeason = folder => folder.match(/^(?:s|season[ ._-]*)(\d+)$/i)?.[1];
const seasonNumber = folder => /^specials$/i.test(folder) ? '0' : numberedSeason(folder);
const isContainer = folder => /^(?:media|movies?|shows?|tv|tv[ ._-]*shows?|videos?|library|collection)$/i.test(folder);
const clean = value => value.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
const sortPaths = (a, b) => a.localeCompare(b, undefined, { numeric: true });
// Where a name's title ends and its release tail begins, decided by structure rather than a growing word list:
//  - a year marker "(2019)", ".2019." or a trailing " 2019" ends the title, and everything after it is tail;
//  - otherwise the first resolution, source or codec token (1080p, BluRay, WEB-DL, x265 ...) starts the tail;
//  - a run of loose tag words (4K, UHD, REMUX, HDR, HDTV ...) right before that token goes with it, and with no such token
//    a trailing run of two or more is tail only when it holds a 4K, UHD or REMUX. One such word on its own is a title word.
// Folder names keep that except for the lone-run case, so "Project UHD" and "Show REMUX" stay as they are.
const tokenWords = String.raw`\d{3,4}p|\d{3,4}x\d{3,4}|Blu[ .-]?Ray|WEB[ .-]?(?:DL|Rip)|[xh][ .]?26[45]|HEVC|AV1`;
const releaseTags = new RegExp(String.raw`\b(?:${tokenWords})\b.*$`, 'i');
const tagRun = /(?:[ ._-]+(?:4K|UHD|REMUX|HDR(?:10)?|HDTV|10bit))+[ ._-]*$/i;
const yearMarker = /[ ._]*[(\[]((?:19|20)\d{2})[)\]]|[._]((?:19|20)\d{2})(?=[._\-\[( ]|$)|[ ._]((?:19|20)\d{2})$/g;
// Index where the tail starts, or -1 when the name has none.
function releaseStart(name, { folder = false } = {}) {
  const token = name.search(releaseTags), pre = token < 0 ? name : name.slice(0, token);
  let year = -1;
  for (const found of pre.matchAll(yearMarker)) if (found.index > 0 && Number(found[1] ?? found[2] ?? found[3]) <= new Date().getFullYear() + 1) year = found.index + found[0].length;
  if (year >= 0) return year < name.length ? year : -1;
  const run = pre.match(tagRun);
  if (run) {
    const words = run[0].match(/[A-Za-z0-9]+/g).length, strong = /\b(?:4K|UHD|REMUX)\b/i.test(run[0]);
    if (token >= 0 || (!folder && words >= 2 && strong)) return run.index;
  }
  return token;
}
const stripRelease = (name, options) => { const at = releaseStart(name, options); return (at < 0 ? name : name.slice(0, at)).replace(/[\s._\[(-]+$/, ''); };
const episodeCode = /S(\d{1,2})[ ._-]*E(\d{1,4})(?!\d)|(?<!\d)(\d{1,2})x(\d{2,4})(?!\d)/i;
// A release token ("-1080p", ".x265", " 1920x1080") is not a second episode number.
const episodeTail = new RegExp(String.raw`^(?![ ._-]*(?:${tokenWords}|4K|UHD)\b)(?:[ ._]*E[P]?[ ._]*|[ ._]*-[ ._]*(?:E[P]?[ ._]*)?|[ ._]*x)(\d{1,4})(?!\d)`, 'i');
const extraLabel = '(?:samples?|trailers?|extras?|featurettes?|behind[ ._-]+the[ ._-]+scenes)';
const extraDirectory = new RegExp(`^${extraLabel}$`, 'i');
const extraFile = new RegExp(`(?:^|[ ._\\[(\\-])${extraLabel}[)\\]]?$`, 'i');
const squash = value => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// A show's non-season subfolder ("Director's Cut", "OVA") becomes its own group. Release folders
// ("Show.S01.1080p", "Show Complete") and bare numbers stay in the numbered seasons.
function seasonGroupOf(directory, show) {
  const name = clean(directory);
  if (!name || /^\d+$/.test(name) || releaseTags.test(name) || /\b(?:s\d{1,2}(?:e\d+)?|seasons?|complete)\b/i.test(name)) return null;
  const title = squash(show);
  return title && squash(name).includes(title) ? null : name;
}

function titleOf(name, folder = false) {
  const release = stripRelease(name, { folder });
  const year = release.match(/\s*[[(]((?:19|20)\d{2})[)\]]$/) || release.match(/[ ._]((?:19|20)\d{2})$/);
  if (year && Number(year[1]) <= new Date().getFullYear() + 1) {
    const title = clean(release.slice(0, year.index));
    if (title) return { title, year: Number(year[1]) };
  }
  return { title: clean(release) || clean(name), year: null };
}

function episodeIdentity(name, episode = name.match(episodeCode) || name.match(/(?:^|[ ._-])(?:chapter|episode|ep|e)[ ._-]*(\d+)/i) || name.match(/^(\d+)[ ._-]/)) {
  if (!episode) return null;
  const span = [Number(episode[4] ?? episode[2] ?? episode[1])];
  let rest = name.slice(episode.index + episode[0].length);
  for (let tail; (tail = rest.match(episodeTail)); ) {
    span.push(Number(tail[1]));
    rest = rest.slice(tail[0].length);
  }
  const partPattern = /\b(?:part|pt)[ ._-]*(\d+)\b/gi;
  const parts = [...name.matchAll(partPattern)].map(match => Number(match[1]));
  return { span, parts, name: squash(stripRelease(rest.replace(partPattern, ''))) };
}

function describe(file) {
  const name = path.basename(file, path.extname(file));
  const episode = name.match(episodeCode);
  const title = titleOf(name);
  // A release year or a name that repeats its folder's ("28 Days Later/28.Days.Later.2002") marks a feature, not an episode.
  const parent = squash(titleOf(path.basename(path.dirname(file)), true).title);
  const leading = !(/\D/.test(parent) && squash(title.title).startsWith(parent)) && name.match(/^(?!(?:19|20)\d{2}[ ._-])(\d+)[ ._-]/);
  const numbered = title.year === null && (name.match(/(?:^|[ ._-])(?:chapter|episode|ep)[ ._-]*(\d+)/i) || name.match(/^e(\d+)(?:[ ._-]|$)/i) || leading);
  return {
    ...title, season: episode ? Number(episode[1] ?? episode[3]) : null, episode: episode ? Number(episode[2] ?? episode[4]) : null,
    folderEpisode: numbered ? Number(numbered[1]) : null,
    group: episode ? clean(name.slice(0, episode.index)).replace(/[-\s]+$/, '') || path.basename(path.dirname(file)) : null
  };
}

async function walk(fs, root, extensions, { allowHiddenFiles = false, onDirectoryError, signal } = {}) {
  const files = [];
  async function visit(dir) {
    signal?.throwIfAborted();
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch (error) {
      if (dir === root || !onDirectoryError) throw error;
      onDirectoryError(error, dir);
      return;
    }
    signal?.throwIfAborted();
    for (const entry of entries) {
      if (entry.name.startsWith('.') && (entry.isDirectory() || !allowHiddenFiles)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && !extraDirectory.test(entry.name)) await visit(file);
      else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        const type = ext.slice(1).toLowerCase();
        if (extensions.has(type) && (!VIDEO.has(type) || !extraFile.test(titleOf(path.basename(file, ext)).title))) files.push(file);
      }
    }
  }
  await visit(root);
  return files.sort(sortPaths);
}

function titleFolders(root, files, season, useSeasonRoot = false) {
  const container = isContainer(path.basename(root));
  const seasonRoot = season(path.basename(root)) !== undefined;
  const childSeasons = files.some(file => season(path.relative(root, file).split(path.sep)[0]) !== undefined);
  const rootIsTitle = !container && (childSeasons || files.some(file => path.dirname(file) === root));
  return files.map(file => {
    if (seasonRoot) return path.dirname(root);
    const directories = path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean);
    if (rootIsTitle || useSeasonRoot && childSeasons && (!directories.length || season(directories[0]) !== undefined)) return root;
    let folder = root;
    for (const directory of directories) {
      if (season(directory) !== undefined) break;
      folder = path.join(folder, directory);
      if (!isContainer(directory)) break;
    }
    return folder !== root || !container ? folder : undefined;
  });
}

function locateTitles(root, files, wasShow = () => false) {
  const current = titleFolders(root, files, seasonNumber, true);
  // Existing shows keep their folder ID even when a Specials directory becomes a season.
  const previous = titleFolders(root, files, numberedSeason);
  return files.map((file, i) => ({
    file,
    folder: previous[i] && previous[i] !== current[i] && wasShow(previous[i]) ? previous[i] : current[i]
  }));
}

function groupVideos(entries, wasShow = () => false) {
  const groups = new Map();
  for (const { file, folder, root } of entries) {
    const info = describe(file);
    const key = folder ? `dir:${path.resolve(folder)}` : info.group ? `name:${root || path.dirname(file)}:${info.group.toLowerCase()}` : `file:${file}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ file, info, folder });
  }
  const rows = new Map();
  for (const [key, group] of groups) {
    const folder = group[0].folder;
    const described = group.map(({ file, info }) => {
      const directories = folder ? path.relative(folder, path.dirname(file)).split(path.sep) : [];
      const season = directories.map(seasonNumber).find(value => value !== undefined) ?? seasonNumber(path.basename(folder || ''));
      const seasonGroup = directories[0] && seasonNumber(directories[0]) === undefined
        ? seasonGroupOf(directories[0], titleOf(path.basename(folder), true).title) : null;
      return { file, info, season, seasonGroup };
    });
    const isShow = described.some(({ info, season }) => info.episode !== null || season !== undefined || (folder && info.folderEpisode !== null))
      || Boolean(folder && group.length > 1 && wasShow(folder));
    const first = group[0].info;
    const groupName = folder || first.group ? titleOf(folder ? path.basename(folder) : first.group, !!folder) : first;
    const seasons = new Map();
    for (const { file, info, season, seasonGroup } of described) {
      const separateMovie = !isShow && group.length > 1;
      const row = {
        title: info.title, group: separateMovie ? info.title : groupName.title, year: (separateMovie ? null : groupName.year) ?? info.year,
        groupKey: separateMovie ? `file:${file}` : key, kind: isShow ? 'show' : 'movie', season: null, episode: null, seasonGroup: null
      };
      if (isShow) {
        row.season = info.season ?? Number(season ?? 1);
        row.episode = info.episode ?? info.folderEpisode;
        row.seasonGroup = seasonGroup;
        const bucket = `${seasonGroup ?? ''}:${row.season}`;
        if (!seasons.has(bucket)) seasons.set(bucket, []);
        seasons.get(bucket).push({ file, row });
      }
      rows.set(file, row);
    }
    for (const episodes of seasons.values()) {
      let highest = 0;
      for (const { row } of episodes) highest = Math.max(highest, row.episode ?? 0);
      for (const { row } of episodes.sort((a, b) => sortPaths(a.file, b.file))) if (row.episode === null) row.episode = ++highest;
    }
  }
  return rows;
}

function firstSeasonOf(episodes) {
  const numbered = episodes.filter(i => !i.seasonGroup && !i.season_group);
  return Math.min(...(numbered.length ? numbered : episodes).map(i => i.season ?? 1));
}

// A prelude is any video picked for a show, whatever its name or location: it plays first, as episode 0 of the
// first season. Desktop keys preludes by file path (adding files outside scanned folders); the server keys by item id.
function applyPreludes(items, preludes = {}, { key = 'path', createMissing } = {}) {
  const picked = new Set(Object.values(preludes).filter(value => typeof value === 'string'));
  for (const item of items) if (item.prelude && !picked.has(item[key])) delete item.prelude;
  for (const [groupId, target] of Object.entries(preludes)) {
    if (typeof target !== 'string') continue;
    const show = items.filter(i => i.kind === 'show' && i.groupId === groupId && !picked.has(i[key]));
    if (!show.length) continue;
    let item = items.find(i => i[key] === target);
    if (!item) {
      if (!createMissing) continue;
      item = createMissing(target, show[0]);
      items.push(item);
    }
    Object.assign(item, { groupId, group: show[0].group, kind: 'show', season: Math.min(...show.map(i => i.season)), episode: 0, prelude: true });
  }
  return items;
}

module.exports = { VIDEO, idFor, describe, stripRelease, releaseStart, episodeIdentity, walk, locateTitles, groupVideos, firstSeasonOf, applyPreludes };
