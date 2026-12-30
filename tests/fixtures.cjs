const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ffmpeg, run } = require('../packages/core/desktop/media.cjs');
const dir = path.resolve(__dirname, '../.test-media');
const inflight = new Map();

async function exists(file) {
  try { return (await fs.stat(file)).size > 0; } catch { return false; }
}

// Generate a shared fixture file once and publish it atomically so parallel workers never see a half-written file.
function ensure(file, produce) {
  if (inflight.has(file)) return inflight.get(file);
  const task = (async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    if (await exists(file)) return file;
    const ext = path.extname(file), stem = file.slice(0, file.length - ext.length);
    const temp = `${stem}.${process.pid}.${randomUUID().slice(0, 8)}${ext}`;
    try {
      await produce(temp);
      try { await fs.rename(temp, file); }
      catch (error) {
        if (!await exists(file)) throw error;
      }
      return file;
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
  })();
  inflight.set(file, task);
  task.finally(() => inflight.delete(file));
  return task;
}

async function fixtures() {
  const sub = path.join(dir, 'dialogue.srt');
  const mkv = path.join(dir, 'Northbound.S01E03.The.Long.Thaw.mkv');
  const audio = path.join(dir, 'Evening.flac');
  await ensure(sub, temp => fs.writeFile(temp, '1\n00:00:00,100 --> 00:00:04,000\nA place for your collection.\n\n2\n00:00:05,000 --> 00:00:11,000\nSubtitles after a seek.\n'));
  await Promise.all([
    ensure(mkv, temp => run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-i', sub, '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:s', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-c:s', 'srt', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:0', 'title=Original mix', '-metadata:s:a:1', 'language=pol', '-metadata:s:a:1', 'title=Dub', '-metadata:s:s:0', 'language=eng', '-t', '12', temp])),
    ensure(audio, temp => run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '4', temp]))
  ]);
  return { dir, mkv, audio, sub };
}
async function bitmapFixture() {
  const sup = path.join(dir, 'rectangle.sup');
  const pgs = path.join(dir, 'bitmap-pgs.mkv');
  const dvd = path.join(dir, 'bitmap-dvd.mkv');
  await ensure(sup, temp => {
    const segments = [];
    function segment(time, type, payload) { const header = Buffer.alloc(13); header.write('PG'); header.writeUInt32BE(time * 90000, 2); header.writeUInt32BE(time * 90000, 6); header[10] = type; header.writeUInt16BE(payload.length, 11); segments.push(header, payload); }
    function composition(time, number, visible) {
      const pcs = Buffer.alloc(visible ? 19 : 11); pcs.writeUInt16BE(640); pcs.writeUInt16BE(360, 2); pcs[4] = 0x10; pcs.writeUInt16BE(number, 5); pcs[7] = 0x80; pcs[10] = visible ? 1 : 0;
      if (visible) { pcs.writeUInt16BE(240, 15); pcs.writeUInt16BE(290, 17); }
      segment(time, 0x16, pcs);
      if (visible) {
        const window = Buffer.alloc(10); window[0] = 1; window.writeUInt16BE(240, 2); window.writeUInt16BE(290, 4); window.writeUInt16BE(160, 6); window.writeUInt16BE(24, 8); segment(time, 0x17, window);
        segment(time, 0x14, Buffer.from([0, 0, 0, 16, 128, 128, 0, 1, 235, 128, 128, 255]));
        const rle = Buffer.from(Array.from({ length: 24 }, () => [0, 0xc0, 160, 1, 0, 0]).flat());
        const object = Buffer.alloc(11); object[3] = 0xc0; object.writeUIntBE(rle.length + 4, 4, 3); object.writeUInt16BE(160, 7); object.writeUInt16BE(24, 9); segment(time, 0x15, Buffer.concat([object, rle]));
      }
      segment(time, 0x80, Buffer.alloc(0));
    }
    composition(1, 0, true); composition(4, 1, false); composition(5, 2, true); composition(8, 3, false);
    return fs.writeFile(temp, Buffer.concat(segments));
  });
  await ensure(pgs, temp => run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=640x360:rate=24', '-itsoffset', '1', '-i', sup, '-map', '0:v', '-map', '1:s', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:s', 'copy', '-metadata:s:s:0', 'language=eng', '-metadata:s:s:0', 'title=Bitmap test', '-t', '12', temp]));
  await ensure(dvd, temp => run(ffmpeg, ['-y', '-v', 'error', '-fix_sub_duration', '-i', pgs, '-map', '0', '-c:v', 'copy', '-c:s', 'dvdsub', temp]));
  return { pgs, dvd };
}
// An MKV like many remuxes: two audio tracks and 24 subtitle tracks, with repeats, forced, SDH and unnamed ones.
const MANY_SUBTITLES = [['eng', 'English', 'default'], ['eng', 'English (SDH)', 'hearing_impaired'], ['eng', 'English Forced', 'forced'], ['eng', 'English'],
  ['pol', 'Polski'], ['pol', 'Polski (wymuszone)', 'forced'], ['ger', 'Deutsch'], ['fre', 'Français'], ['spa', 'Español'], ['ita', ''], ['por', ''], ['rus', ''],
  ['ukr', ''], ['cze', ''], ['hun', ''], ['dut', ''], ['swe', ''], ['fin', ''], ['tur', ''], ['chi', 'Simplified'], ['chi', 'Traditional'], ['kor', ''], ['jpn', ''], ['und', '']];
async function manySubtitles() {
  const { sub } = await fixtures(), file = path.join(dir, 'Babel.Archive.2021.mkv');
  await ensure(file, temp => {
    const inputs = MANY_SUBTITLES.flatMap(() => ['-i', sub]), maps = MANY_SUBTITLES.flatMap((_, i) => ['-map', `${3 + i}:s`]);
    const meta = MANY_SUBTITLES.flatMap(([language, title, disposition], i) => [`-metadata:s:s:${i}`, `language=${language}`, ...(title ? [`-metadata:s:s:${i}`, `title=${title}`] : []), `-disposition:s:${i}`, disposition || '0']);
    return run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000', ...inputs,
      '-map', '0:v', '-map', '1:a', '-map', '2:a', ...maps, '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=pol', '-metadata:s:a:1', 'title=Lektor', ...meta,
      '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-c:s', 'srt', temp]);
  });
  return { file, count: MANY_SUBTITLES.length };
}
async function longMp4(seconds = 1200) {
  const file = path.join(dir, `long-${seconds}s.mp4`);
  await ensure(file, temp => run(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:size=160x90:rate=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-g', '1',
    '-c:a', 'aac', '-b:a', '16k',
    '-movflags', '+faststart',
    '-t', String(seconds),
    temp,
  ]));
  return file;
}
// Player menu rows whose hit and highlight box does not span its list, 6px in from each side; an empty list means all fit.
const narrowRows = page => page.evaluate(() => [...document.querySelectorAll('.tracks-panel .menu-row, #queue .queue-row')].flatMap(row => {
  const list = row.closest('.panel-list, .queue-items') || row.closest('.tracks-panel'), c = list.getBoundingClientRect(), r = row.getBoundingClientRect();
  // A row in a grid (the two-up panel foot) spans its own cell instead.
  const grid = getComputedStyle(row.parentElement).display === 'grid' ? row.parentElement : null;
  const cell = grid ? grid.clientWidth / getComputedStyle(grid).gridTemplateColumns.split(' ').filter(size => parseFloat(size) > 0).length : list.clientWidth;
  const fits = Math.abs(r.width - (cell - 12)) < 1.5 && (grid || Math.abs(r.left - c.left - list.clientLeft - 6) < 1.5);
  return fits || !row.offsetParent ? [] : [`${row.textContent.trim().slice(0, 30)}: ${Math.round(r.width)} of ${list.clientWidth}`];
}));
module.exports = { fixtures, bitmapFixture, manySubtitles, longMp4, narrowRows, dir };
