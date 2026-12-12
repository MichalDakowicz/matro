const path = require('node:path');
const { mediaFS: fs, remote } = require('./ssh-media.cjs');
const { movieEditions } = require('../server/movie-editions');
const { VIDEO, idFor, describe: describeName, walk, locateTitles, groupVideos, applyPreludes: applyShowPreludes } = require('../media-scan.cjs');
const { execFile } = require('node:child_process');
const os = require('node:os');
const ffprobe = require('ffprobe-static').path.replace('app.asar', 'app.asar.unpacked');
const { hdrColor, hdrDirectType } = require('../playback/color.cjs');
const { mediaDuration } = require('../playback/duration.cjs');
const ffmpeg = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

const AUDIO = new Set('mp3 flac wav aac m4a ogg opus wma aiff alac'.split(' '));
const extensions = new Set([...VIDEO, ...AUDIO]);
function describe(file, root = '') {
  const { title, group, season, episode, year } = describeName(file);
  const ext = path.extname(file).slice(1);
  return { id: idFor(file), path: file, root, title, group: group || title, year,
    kind: AUDIO.has(ext.toLowerCase()) ? 'audio' : episode !== null ? 'show' : 'movie',
    season, episode, format: ext.toUpperCase(), added: Date.now() };
}
async function scan(root, exclude, knownShows, onDirectoryError = () => {}) {
  root = path.resolve(root);
  const walked = await walk(fs, root, extensions, { allowHiddenFiles: true, onDirectoryError });
  const excluded = await exclude?.();
  const items = walked.filter(file => !excluded?.has(file)).map(file => describe(file, root));
  const videos = items.filter(item => item.kind !== 'audio');
  const wasShow = folder => knownShows?.has(idFor(folder));
  for (const [index, { folder }] of locateTitles(root, videos.map(item => item.path), wasShow).entries()) {
    if (folder) videos[index].titlePath = folder;
  }
  return groupFolders(items, knownShows);
}
const existingShowGroups = items => new Set(items.filter(item => item.kind === 'show' && item.titlePath && !item.prelude).map(item => item.groupId));
function groupFolders(items, knownShows = existingShowGroups(items)) {
  const entries = items.filter(item => item.kind !== 'audio' && (item.titlePath || (item.root && !item.prelude && describeName(item.path).episode !== null)))
    .map(item => ({ file: item.path, folder: item.titlePath, root: item.root }));
  // Same order as the server scan: files that identify a movie with editions clear the folder's old show classification.
  const current = groupVideos(entries);
  const editions = movieEditions(entries, current);
  const editionFolders = new Set(entries.filter(({ file }) => editions.has(file) && !editions.get(file).episode).map(({ folder }) => folder).filter(Boolean));
  const rows = knownShows.size ? groupVideos(entries, folder => !editionFolders.has(folder) && knownShows.has(idFor(folder))) : current;
  for (const item of items) {
    if (!rows.has(item.path)) continue;
    const { groupKey, ...row } = rows.get(item.path);
    // Desktop's existing directory IDs also key saved prelude choices and track preferences.
    const groupId = idFor(groupKey.startsWith('dir:') ? groupKey.slice(4) : groupKey);
    Object.assign(item, row, { groupId });
    const edition = editions.get(item.path);
    delete item.editionGroup;
    delete item.episodeEditionGroup;
    delete item.editionLabel;
    if (edition) Object.assign(item, { editionLabel: edition.label }, edition.episode
      ? { episodeEditionGroup: edition.group }
      : { editionGroup: edition.group, group: edition.title, year: edition.year ?? item.year });
  }
  return items;
}
async function run(binary, args, options = {}) {
  args = await remote.args(args);
  const { priority, ...executionOptions } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, { windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024, ...executionOptions }, (error, stdout, stderr) => error ? reject(error.name === 'AbortError' ? error : new Error(stderr?.slice(-1000) || error.message)) : resolve(stdout));
    if (priority !== undefined && child.pid) { try { os.setPriority(child.pid, priority); } catch { /* Thread and read-rate limits still apply if OS priority cannot be set. */ } }
  });
}
async function fileDurationKey(file) {
  const { size, mtimeMs } = await fs.stat(file);
  return `${size}:${mtimeMs}`;
}

// A probe may finish after a replacement or a write. Only cache it if the file stayed the same.
async function probeWithDurationKey(file, probeFile = probe, key) {
  const before = key ?? await fileDurationKey(file).catch(() => null);
  const info = await probeFile(file);
  const after = before && await fileDurationKey(file).catch(() => null);
  return { info, durationKey: before === after ? after : null };
}

// Each item's probed length, tied to the file it was read from. True when any item changed.
async function probeDurations(items, probeFile = probe) {
  let changed = false;
  for (const item of items) {
    try {
      const key = await fileDurationKey(item.path);
      if (item.durationKey === key) continue;
      const { info, durationKey } = await probeWithDurationKey(item.path, probeFile, key);
      if (!durationKey) continue;
      Object.assign(item, { duration: info.duration || null, durationKey });
      changed = true;
    } catch { /* Offline or unreadable: tried again on the next load. */ }
  }
  return changed;
}
// A prelude is any file the user picked for a show, whatever its name or location: it plays first, as episode 0 of the
// first season. Files outside the show's folders are added to the show. `preludes` maps a show's groupId to a file path.
const applyPreludes = (items, preludes = {}) => applyShowPreludes(items, preludes, {
  key: 'path',
  createMissing: (file, first) => describe(file, first.root)
});
// Subtitle files next to a video that share its name (Show.S01E01.srt, Show.S01E01.en.srt, Show.S01E01.pl.forced.ass)
// are offered as tracks. Their indexes start at SIDECAR so they can never collide with stream indexes.
const SIDECAR = 10000, subtitleExtensions = new Set(['srt', 'vtt', 'ass', 'ssa']);
async function sidecars(file) {
  const dir = path.dirname(file), stem = path.basename(file, path.extname(file)).toLowerCase();
  let names; try { names = await fs.readdir(dir); } catch { return []; }
  names = names.filter(name => subtitleExtensions.has(path.extname(name).slice(1).toLowerCase()) && (name.toLowerCase().startsWith(`${stem}.`)));
  // Symlinks, folders and devices are skipped so a link can never make a subtitle read leave the library.
  const regular = await Promise.all(names.map(name => fs.lstat(path.join(dir, name)).then(stat => stat.isFile(), () => false)));
  return names.filter((_, i) => regular[i])
    .sort((a, b) => a.length - b.length || a.localeCompare(b, undefined, { numeric: true }))
    .map((name, n) => {
      const tags = path.basename(name, path.extname(name)).slice(stem.length).split('.').filter(Boolean);
      // "hi" is Hindi, but Film.en.hi.srt marks hearing impaired: it is a flag only when another language tag is present.
      const isLanguage = tag => /^[a-z]{2,3}$/i.test(tag) && !/^(forced|sdh|cc)$/i.test(tag);
      const hearing = tag => /^(sdh|cc)$/i.test(tag) || (/^hi$/i.test(tag) && tags.some(other => !/^hi$/i.test(other) && isLanguage(other)));
      const language = tags.find(tag => isLanguage(tag) && !hearing(tag))?.toLowerCase() || 'und';
      return { index: SIDECAR + n, path: path.join(dir, name), language, title: tags.filter(tag => tag.toLowerCase() !== language).join(' ') || 'Subtitle file', codec: path.extname(name).slice(1).toLowerCase(), text: true, bitmap: false, sidecar: true,
        forced: tags.some(tag => /^forced$/i.test(tag)), sdh: tags.some(hearing) };
    });
}
// Keep a loaded subtitle file with the video so it is offered next time. Existing files are never overwritten.
async function keepSidecar(video, subtitle, language = '') {
  const dir = path.dirname(video), stem = path.basename(video, path.extname(video)), ext = path.extname(subtitle).toLowerCase();
  if (path.resolve(path.dirname(subtitle)) === path.resolve(dir) && path.basename(subtitle).toLowerCase().startsWith(`${stem.toLowerCase()}.`)) return subtitle;
  const tag = /^[a-z]{2,3}$/i.test(language) ? `.${language.toLowerCase()}` : '';
  for (let n = 1; n < 100; n++) {
    const target = path.join(dir, `${stem}${tag}${n > 1 ? `.${n}` : ''}${ext}`);
    try { await fs.copyFile(subtitle, target, fs.constants.COPYFILE_EXCL); return target; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new Error('Too many subtitle files next to this video.');
}
async function probe(file) {
  const data = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', file]));
  const videos = data.streams.filter(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const video = videos[0];
  const hdr = video && hdrColor(video);
  const dovi = !!video?.side_data_list?.some(d => d.side_data_type === 'DOVI configuration record');
  const picture = video ? { codec: video.codec_name, width: video.width, height: video.height, pixelFormat: video.pix_fmt, ...(hdr ? { hdr } : {}), ...(dovi ? { dovi: true } : {}) } : null;
  return { colorVersion: 2, duration: mediaDuration(data), videoStreams: videos.length, video: picture, hdrDirectMime: hdrDirectType(file, { video: picture }),
    audio: data.streams.filter(s => s.codec_type === 'audio').map(s => ({ index: s.index, language: s.tags?.language || 'und', title: s.tags?.title || '', codec: s.codec_name, channels: s.channels, default: !!s.disposition?.default })),
    subtitles: data.streams.filter(s => s.codec_type === 'subtitle').map(s => ({ index: s.index, language: s.tags?.language || 'und', title: s.tags?.title || '', codec: s.codec_name, forced: !!s.disposition?.forced, default: !!s.disposition?.default, sdh: !!s.disposition?.hearing_impaired,
      text: ['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text'].includes(s.codec_name), bitmap: ['hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub'].includes(s.codec_name) })),
    chapters: (data.chapters || []).map(c => ({ start: Number(c.start_time), title: c.tags?.title || 'Chapter' })) };
}
module.exports = { extensions, describe, scan, groupFolders, existingShowGroups, applyPreludes, sidecars, keepSidecar, SIDECAR, probe, probeDurations, probeWithDurationKey, run, ffmpeg, idFor };
