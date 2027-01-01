const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const { PassThrough } = require('node:stream');
const { createPlaybackCache } = require('../packages/core/playback/cache.cjs');
const { copiesVideo, describePlayback } = require('../packages/core/client/playback-info.js');
const { estimateSaveBytes, playbackQualities, qualityOptions, qualityPreference, streamQuality, titleQualities } = require('../packages/core/client/quality.js');
const { argumentsFor, QUALITIES: ENCODER_TIERS, SOFTWARE } = require('../packages/core/playback/encoding.cjs');
const { fixtures } = require('./fixtures.cjs');
const { ffmpeg, probe, run } = require('../packages/core/desktop/media.cjs');
const ffprobe = require('ffprobe-static').path;
async function until(fn) { for (let i = 0; i < 500; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw Error('Timed out waiting for preparation'); }

test('automatic stream quality uses bitrate and a bounded network budget', () => {
  const heavy = { video: {}, bitrate: 40_000_000 }, host = 'matro.example';
  assert.equal(qualityPreference(null), 'auto');
  assert.equal(qualityPreference('original'), 'original');
  assert.equal(playbackQualities(heavy.video)[0].id, 'auto');
  assert.equal(qualityOptions(heavy.video)[0].id, 'original');
  assert.equal(streamQuality('auto', heavy, host), '1080p');
  assert.equal(streamQuality('auto', heavy, host, 6), '720p');
  assert.equal(streamQuality('auto', heavy, host, 3), '480p');
  assert.equal(streamQuality('auto', { ...heavy, bitrate: 3_000_000 }, host, 6), 'original');
  assert.equal(streamQuality('auto', { video: {} }, host), 'original');
  assert.equal(streamQuality('auto', { video: null, bitrate: 40_000_000 }, host), 'original');
  assert.equal(streamQuality('auto', heavy, '127.0.0.1', 3), 'original');
  assert.equal(streamQuality('original', heavy, host, 3), 'original');
  assert.equal(streamQuality('480p', heavy, 'localhost'), '480p');
});

test('a save offers Original and only the tiers below the picture, with a size for each', () => {
  const ids = height => qualityOptions({ height }).map(q => q.id);
  assert.deepEqual(ids(1080), ['original', '720p', '480p']);
  assert.deepEqual(ids(720), ['original', '480p']);
  assert.deepEqual(ids(480), ['original']);
  assert.deepEqual(ids(360), ['original']);
  assert.deepEqual(ids(undefined), ['original', '1440p', '1080p', '720p', '480p'], 'an unknown height keeps every tier');
  // 1440p needs a source taller than 1440 and a server at api 3; an older one gets 1080p and below.
  assert.deepEqual(ids(2160), ['original', '1440p', '1080p', '720p', '480p']);
  assert.deepEqual(ids(1440), ['original', '1080p', '720p', '480p']);
  assert.deepEqual(qualityOptions({ height: 2160 }, false).map(q => q.id), ['original', '1080p', '720p', '480p']);
  // A scope film fits the 1080p box already, so 1080p is not offered twice.
  assert.deepEqual(qualityOptions({ width: 1920, height: 800 }).map(q => q.id), ['original', '720p', '480p']);
  assert.deepEqual(qualityOptions({ width: 1280, height: 534 }).map(q => q.id), ['original', '480p']);
  // The player's menu names Original by its size, lists it once and first, leaves out the tier at the picture's own size
  // (no "Original · 1080p" + "1080p" pair) and keeps Auto last.
  const menu = titleQualities({ width: 1920, height: 1080 });
  assert.deepEqual(menu.map(q => q.id), ['original', '720p', '480p', 'auto']);
  assert.equal(menu.filter(q => q.id === 'original').length, 1);
  assert.deepEqual(titleQualities({ width: 1280, height: 720 }).map(q => q.id), ['original', '480p', 'auto']);
  assert.deepEqual(titleQualities({ width: 1920, height: 800 }).map(q => q.id), ['original', '720p', '480p', 'auto']);
  // Unless that tier is the current choice: then it is listed, with its cap note, so the menu matches what plays.
  const capped = titleQualities({ width: 1280, height: 720 }, '720p');
  assert.deepEqual(capped.map(q => q.id), ['original', '720p', '480p', 'auto']);
  assert.equal(capped[1].detail, 'Up to 4 Mbit/s');
  assert.deepEqual(titleQualities({ width: 1920, height: 800 }, '1080p').map(q => q.id), ['original', '1080p', '720p', '480p', 'auto']);
  // A chosen tier above the picture (a 1080p setting on a 720p title) is listed too, as it streams capped at that tier.
  const above = titleQualities({ width: 1280, height: 720 }, '1080p');
  assert.deepEqual(above.map(q => q.id), ['original', '1080p', '480p', 'auto']);
  assert.equal(above[1].detail, 'Up to 8 Mbit/s');
  assert.equal(streamQuality('1080p', { video: { width: 1280, height: 720 } }, 'matro.example'), '1080p');
  // A picture exactly the encoder's frame for a tier (854×480 for 480p) gets no second row of that size.
  for (const [id, { width, height }] of Object.entries(ENCODER_TIERS)) {
    assert.ok(!titleQualities({ width, height }).some(q => q.id === id), `${width}×${height} lists ${id} beside Original`);
    assert.ok(!qualityOptions({ width, height }).some(q => q.id === id), `${width}×${height} offers a ${id} save`);
  }
  assert.deepEqual(titleQualities({ width: 854, height: 480 }).map(q => q.id), ['original', 'auto']);
  assert.equal(menu[0].label, 'Original · 1080p');
  assert.equal(titleQualities({ width: 3840, height: 2160 })[0].label, 'Original · 4K');
  assert.deepEqual(titleQualities({ width: 3840, height: 2160 }).map(q => q.id), ['original', '1080p', '720p', '480p', 'auto']);
  // A chosen tier at the picture's own size still streams as that tier, so a 12 Mbit/s 720p file chosen at 720p gets the 4 Mbit/s cap.
  assert.equal(streamQuality('720p', { video: { width: 1280, height: 720 }, bitrate: 12e6 }, 'matro.example'), '720p');
  assert.equal(streamQuality('1080p', { video: { width: 1920, height: 1080 } }, 'matro.example'), '1080p');
  assert.equal(streamQuality('720p', { video: { width: 1920, height: 1080 } }, 'matro.example'), '720p');
  assert.ok(!playbackQualities(true).some(q => q.id === '1440p') && !playbackQualities(false).some(q => q.id === '1440p'), 'playback never lists the save-only tier');
  // A 2-hour 4K file of 38 GB: 1440p sits between Original and 1080p.
  const uhd = { size: 38e9, duration: 7200 };
  const tall = ['original', '1440p', '1080p'].map(id => estimateSaveBytes(uhd, id));
  assert.ok(tall[0] > tall[1] && tall[1] > tall[2], tall.join());
  assert.equal(tall[1], 7200 * 12 * 125000);
  // A 45-minute 1080p file of 3.2 GB (about 9.5 Mbit/s): Original is the file, each tier below it is smaller than the one above.
  const film = { size: 3.2e9, duration: 45 * 60 };
  const sizes = ids(1080).map(id => estimateSaveBytes(film, id));
  assert.equal(sizes[0], 3.2e9);
  assert.ok(sizes[1] < sizes[0] && sizes[2] < sizes[1], sizes.join());
  assert.equal(sizes[1], 2700 * 4 * 125000);
  assert.equal(sizes[2], 2700 * 1.5 * 125000);
});

test('compatible H.264 is remuxed; precise seeks and bitmap subtitles require encoding with bounded CPU threads', () => {
  const options = { input: 'movie.mkv', info: { video: { codec: 'h264', pixelFormat: 'yuv420p' } } };
  assert.ok(argumentsFor(options).includes('copy'));
  const tall = argumentsFor({ ...options, info: { video: { ...options.info.video, width: 3840, height: 2160 } }, quality: '1440p' });
  assert.ok(tall.some(arg => String(arg).includes('min(iw,2560)')) && tall.includes('12000k'), tall.join(' '));
  const offline = argumentsFor({ ...options, audio: 2, copyAudio: true });
  assert.equal(offline[offline.indexOf('-c:v') + 1], 'copy');
  assert.equal(offline[offline.indexOf('-c:a') + 1], 'copy');
  assert.ok(offline.includes('0:2'));
  const several = argumentsFor({ ...options, info: { ...options.info, audio: [{ index: 1, title: '' }, { index: 2, title: 'Director commentary' }, { index: 5, title: '' }] }, audio: 1, more: [2, 5], copyAudio: true });
  assert.deepEqual(several.filter((arg, at) => several[at - 1] === '-map').slice(-3), ['0:1', '0:2', '0:5']);
  assert.deepEqual([several[several.indexOf('-disposition:a:0') + 1], several[several.indexOf('-disposition:a:1') + 1]], ['default', '0']);
  assert.equal(several[several.indexOf('-metadata:s:a:1') + 1], 'handler_name=Director commentary');
  assert.equal(several.includes('-metadata:s:a:0') || several.includes('-metadata:s:a:2'), false);
  assert.ok(argumentsFor({ ...options, offset: 20 }).includes('libx264'));
  assert.ok(argumentsFor({ ...options, burn: 2 }).includes('-filter_complex'));
  assert.equal(argumentsFor({ ...options, offset: 20 }).filter(x => x === '-threads').length, 2);
  const accelerated = argumentsFor({ ...options, offset: 20 }, ['-c:v', 'h264_nvenc']);
  assert.ok(accelerated.indexOf('-hwaccel') < accelerated.indexOf('-i'));
  assert.equal(accelerated[accelerated.indexOf('-hwaccel') + 1], 'auto');
  assert.equal(argumentsFor({ ...options, burn: 2 }, ['-c:v', 'h264_nvenc']).includes('-hwaccel'), false);
});

test('diagnostics and the encoder agree on a quality tier at offset zero', () => {
  const info = { video: { codec: 'h264', pixelFormat: 'yuv420p' }, audio: [{ index: 1, channels: 6 }] };
  assert.equal(copiesVideo(info), true);
  assert.equal(copiesVideo(info, null, 0, '720p'), false);
  assert.equal(argumentsFor({ input: 'movie.mkv', info, quality: '720p' }).includes('copy'), false);
  const tier = describePlayback(info, { quality: '720p', offset: 0, channels: 6, audioDelay: -0.4 });
  assert.equal(tier.mode, 'Transcode');
  assert.match(tier.reason, /720p quality tier/);
  assert.match(tier.reason, /5\.1 AAC/);
  assert.match(tier.reason, /0\.4 s earlier/);
  const hdr = { ...info, video: { ...info.video, hdr: { transfer: 'smpte2084' } } };
  assert.equal(copiesVideo(hdr), false);
  assert.match(describePlayback(hdr, { direct: true }).reason, /plays in HDR.*5\.1 audio/);
  assert.match(describePlayback(hdr).reason, /tone-mapped to SDR.*downmixed to stereo AAC/);
  assert.match(describePlayback(hdr, { toneMap: false }).reason, /tone-mapping is unavailable/);
});

test('audio delay becomes an audio filter and does not touch the subtitle delay or direct copy', () => {
  const options = { input: 'movie.mkv', info: { video: { codec: 'h264', pixelFormat: 'yuv420p' } } };
  assert.equal(argumentsFor(options).includes('-af'), false);
  const later = argumentsFor({ ...options, audioDelay: .35 }), earlier = argumentsFor({ ...options, audioDelay: -1.5 });
  assert.equal(later[later.indexOf('-af') + 1], 'adelay=350:all=1');
  assert.equal(earlier[earlier.indexOf('-af') + 1], 'atrim=start=1.5,asetpts=PTS-STARTPTS');
  assert.ok(later.includes('copy'), 'video is still copied');
  assert.ok(later.indexOf('-af') > later.indexOf('-map'));
});

test('audio delay moves the sound against the picture and is part of the cache key', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-adelay-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'late-tone.mkv');
  // Silence for the first second, then a tone.
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-af', "volume=0:enable='lt(t,1)'", '-c:v', 'libx264', '-c:a', 'pcm_s16le', '-t', '3', input]);
  const info = await probe(input);
  const loud = async (file, from) => {
    const text = await new Promise(resolve => execFile(ffmpeg, ['-v', 'info', '-ss', String(from), '-t', '0.3', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], (_error, _out, stderr) => resolve(stderr)));
    return Number(/max_volume: (-?[\d.]+|-inf) dB/.exec(text)?.[1] ?? -91) > -40;
  };
  const cache = createPlaybackCache({ ffmpeg, dir: path.join(dir, 'cache') });
  t.after(() => cache.close());
  const render = async audioDelay => {
    const entry = await cache.get({ file: input, input, info, offset: 0, audio: null, burn: null, delay: 0, audioDelay });
    await until(() => entry.done || entry.error); assert.ifError(entry.error); return entry;
  };
  const [plain, later, earlier] = [await render(0), await render(.5), await render(-.5)];
  assert.notEqual(plain.file, later.file); assert.notEqual(later.file, earlier.file);
  assert.equal(await loud(plain.file, 1.1), true, 'unshifted tone is audible from 1.1 s');
  assert.equal(await loud(later.file, 1.1), false, 'a later sound is still silent at 1.1 s');
  assert.equal(await loud(later.file, 1.6), true);
  assert.equal(await loud(earlier.file, .6), true, 'an earlier sound is audible at 0.6 s');
  assert.equal(await loud(plain.file, .6), false);
});

test('fragmented playback preserves continuous AAC timestamps and the video timeline with B-frames', async t => {
  const encoder = process.env.MATRO_VIDEO_ENCODER;
  process.env.MATRO_VIDEO_ENCODER = 'software';
  t.after(() => { if (encoder === undefined) delete process.env.MATRO_VIDEO_ENCODER; else process.env.MATRO_VIDEO_ENCODER = encoder; });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-sync-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'reordered.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-c:v', 'libx264', '-preset', 'medium', '-bf', '3', '-c:a', 'pcm_s16le', '-t', '5', input]);
  const info = await probe(input);
  // Offset zero exercises stream copy; resuming exercises the software encoder.
  for (const offset of [0, 1.5]) {
    const cache = createPlaybackCache({ ffmpeg, dir: path.join(dir, String(offset)) });
    t.after(() => cache.close());
    const entry = await cache.get({ file: input, input, info, offset, audio: null, burn: null, delay: 0 });
    await until(() => entry.done || entry.error); assert.ifError(entry.error);
    const output = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_packets', '-show_streams', '-of', 'json', entry.file]));
    const audio = output.streams.find(s => s.codec_type === 'audio'), video = output.streams.find(s => s.codec_type === 'video');
    const packets = output.packets.filter(p => p.stream_index === audio.index);
    assert.ok(packets.length > 100);
    const step = 1024 / Number(audio.sample_rate);
    for (let i = 1; i < packets.length; i++) {
      const gap = Number(packets[i].pts_time) - Number(packets[i - 1].pts_time);
      assert.ok(Math.abs(gap - step) < .002, `offset ${offset}: audio gap ${gap} at packet ${i} instead of ${step}`);
    }
    const start = Number(output.packets.find(p => p.stream_index === video.index).pts_time);
    assert.ok(Math.abs(start) < 1 / 24, `offset ${offset}: video starts ${start}s away from its requested timeline`);
  }
});

test('preparation completes without a viewer, is shared, survives restart and serves valid byte ranges', async t => {
  const f = await fixtures(), info = await probe(f.mkv);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-cache-test-'));
  let cache = createPlaybackCache({ ffmpeg, dir });
  let server;
  t.after(async () => { cache.close(); if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); } await fs.rm(dir, { recursive: true, force: true }); });
  const options = { file: f.mkv, input: f.mkv, info, offset: 0, audio: null, burn: null, delay: 0 };
  const [a, b] = await Promise.all([cache.get(options), cache.get(options)]);
  assert.equal(a, b);
  await until(() => a.done || a.error); assert.ifError(a.error);
  const output = await probe(a.file); assert.equal(output.video.codec, 'h264'); assert.ok(output.duration > 9);
  cache.close(); cache = createPlaybackCache({ ffmpeg: 'must-not-launch', dir });
  const kept = await cache.get(options); assert.equal(kept.done, true); assert.equal(kept.size, a.size);
  server = http.createServer((req, res) => void cache.serve(req, res, options));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(url, { headers: { range: 'bytes=0-31' } });
  assert.equal(res.status, 206); assert.equal((await res.arrayBuffer()).byteLength, 32);
  assert.equal(res.headers.get('content-range'), `bytes 0-31/${kept.size}`);
  const bad = await fetch(url, { headers: { range: 'bytes=999999999-' } }); assert.equal(bad.status, 416);
});

test('hung encoders are killed and capacity errors are retryable instead of unbounded processes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-cache-hang-'));
  let killed = 0;
  const cache = createPlaybackCache({ ffmpeg: 'fake', dir, maxJobs: 1, stallMs: 10, stat: async () => ({ size: 100, mtimeMs: 1 }), spawnProcess: () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { killed++; child.stdout.end(); child.emit('close', 1); }; return child;
  } });
  t.after(async () => { cache.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const options = { file: 'test', input: 'test', info: { video: { codec: 'h264' } }, offset: 0, burn: null };
  const entry = await cache.get(options);
  await assert.rejects(cache.get({ ...options, file: 'other' }), error => error.status === 503);
  await until(() => entry.error); assert.match(entry.error.message, /stopped responding/); assert.ok(killed);
});

test('a growing preparation holds its response until eight seconds are ready, then streams before completion', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-cache-buffer-'));
  let child;
  const cache = createPlaybackCache({ ffmpeg: 'fake', dir, stat: async () => ({ size: 100, mtimeMs: 1 }), spawnProcess: () => {
    child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.stdout.end(); child.emit('close', 1); }; return child;
  } });
  const options = { file: 'buffer', input: 'buffer', info: { video: null }, offset: 0, burn: null };
  const server = http.createServer((req, res) => void cache.serve(req, res, options, {}, 'player'));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); cache.close(); await new Promise(r => setTimeout(r, 50)); await fs.rm(dir, { recursive: true, force: true }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  let received = false;
  const response = fetch(`http://127.0.0.1:${server.address().port}`).then(res => { received = true; return res; });
  await until(() => child);
  child.stdout.write(Buffer.from('first fragment'));
  child.stderr.write('out_time_us=1000000\n');
  await new Promise(r => setTimeout(r, 250));
  assert.equal(received, false, 'the first fragment must not drain immediately');
  child.stderr.write('out_time_us=800'); child.stderr.write('0000\n');
  const res = await response;
  assert.equal(res.status, 200);
  assert.equal((await cache.get(options)).done, false, 'startup does not wait for the whole movie');
  cache.release('player');
  child.stdout.end(Buffer.from('last fragment')); child.emit('close', 0);
  assert.equal(await res.text(), 'first fragmentlast fragment');
});

test('pruning honors offline pins and keeps recently accessed preparations ahead of cold files', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-cache-prune-'));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const cache = createPlaybackCache({
    ffmpeg: 'fake', dir, maxBytes: 12, stat: async () => ({ size: 100, mtimeMs: 1 }),
    spawnProcess: () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => {};
      setImmediate(() => { child.stdout.end(Buffer.from('data')); child.emit('close', 0); });
      return child;
    }
  });
  t.after(async () => { cache.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const options = file => ({ file, input: file, info: { video: null }, offset: 0 });
  const prepare = async (file, pinMs) => {
    const entry = await cache.get(options(file), null, { pinMs });
    await entry.finished;
    assert.equal(entry.done, true);
    now += 180000;
    return entry;
  };
  const offline = await prepare('offline', 600000);
  const used = await prepare('used');
  const cold = await prepare('cold');
  assert.equal(await cache.get(options('used')), used);
  await prepare('new');
  await fs.access(offline.file);
  await fs.access(used.file);
  await assert.rejects(fs.access(cold.file), { code: 'ENOENT' });
  await prepare('after expiry');
  await assert.rejects(fs.access(offline.file), { code: 'ENOENT' });
});

test('seeking replaces the same viewer’s preparation without exhausting capacity or killing another viewer’s shared job', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-cache-seek-'));
  let killed = 0;
  const cache = createPlaybackCache({ ffmpeg: 'fake', dir, maxJobs: 1, stat: async () => ({ size: 100, mtimeMs: 1 }), spawnProcess: () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { killed++; child.stdout.end(); child.emit('close', 1); }; return child;
  } });
  t.after(async () => { cache.close(); await new Promise(r => setTimeout(r, 50)); await fs.rm(dir, { recursive: true, force: true }); });
  const options = { file: 'test', input: 'test', info: { video: null }, offset: 0, burn: null };
  const first = await cache.get(options, 'viewer-1');
  await until(() => first.child);
  assert.equal(await cache.get(options, 'viewer-2'), first);
  await assert.rejects(cache.get({ ...options, offset: 10 }, 'viewer-1'), error => error.status === 503);
  assert.equal(killed, 0, 'the second viewer still owns the shared preparation');
  cache.promote('viewer-2', 'viewer-1');
  assert.equal(killed, 0, 'promoting a preloaded stream keeps its encoder running');
  assert.equal(await cache.get(options, 'viewer-1'), first);
  cache.promote('viewer-1', 'viewer-2');
  const next = await cache.get({ ...options, offset: 20 }, 'viewer-2');
  assert.notEqual(first, next); assert.ok(first.error); assert.equal(killed, 1);
  for (let offset = 30; offset < 60; offset += 10) {
    const entry = await cache.get({ ...options, offset }, 'viewer-2');
    await until(() => entry.child);
    assert.equal(entry.error, null);
  }
});

// The server notices a closed connection a moment after the next request is in. That answered 503, and a paused player then waited forever.
test('a seek waits for the connection it left behind instead of being refused', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-cache-leave-'));
  const children = [];
  const cache = createPlaybackCache({ ffmpeg: 'fake', dir, maxJobs: 1, stat: async () => ({ size: 100, mtimeMs: 1 }), spawnProcess: () => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.stdout.end(); child.emit('close', 1); }; children.push(child); return child;
  } });
  const server = http.createServer((req, res) => void cache.serve(req, res, { file: 'test', input: 'test', info: { video: null }, offset: Number(req.url.slice(1)), burn: null }, {}, 'player'));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); cache.close(); await new Promise(r => setTimeout(r, 50)); await fs.rm(dir, { recursive: true, force: true }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, left = new AbortController();
  const first = fetch(base + '/0', { signal: left.signal }).catch(() => {});
  await until(() => children.length === 1);
  const next = fetch(base + '/10');
  setTimeout(() => left.abort(), 150);
  await first;
  await until(() => children.length === 2);
  children[1].stderr.write('out_time_us=9000000\n'); children[1].stdout.end('the new position'); children[1].emit('close', 0);
  const response = await next;
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'the new position');
});

test('a quality tier scales the picture down, caps the bitrate and is part of the cache key', async t => {
  const options = { input: 'movie.mkv', info: { video: { codec: 'h264', pixelFormat: 'yuv420p' } } };
  assert.ok(argumentsFor(options).includes('copy'));
  const tier = argumentsFor({ ...options, quality: '480p' });
  assert.equal(tier.includes('copy'), false);
  assert.equal(tier[tier.indexOf('-vf') + 1], "scale=w='min(iw,854)':h='min(ih,480)':force_original_aspect_ratio=decrease:force_divisible_by=2");
  assert.equal(tier[tier.indexOf('-maxrate') + 1], '1500k');
  for (const name of ['h264_nvenc', 'h264_qsv', 'h264_vaapi']) {
    const hw = argumentsFor({ ...options, quality: '480p' }, ['-c:v', name, '-global_quality', '21']);
    assert.equal(hw[hw.indexOf('-c:v') + 1], name);
    assert.equal(hw.includes('-global_quality'), false);
    assert.equal(hw[hw.indexOf('-b:v') + 1], '1125k');
    assert.equal(hw[hw.indexOf('-maxrate') + 1], '1500k');
    assert.equal(hw[hw.indexOf('-bufsize') + 1], '3000k');
  }
  assert.equal(argumentsFor({ ...options, quality: 'bogus' }).includes('copy'), true);
  const bitmap = argumentsFor({ ...options, quality: '720p', burn: 3 });
  assert.match(bitmap[bitmap.indexOf('-filter_complex') + 1], /scale=w='min\(iw,1280\)':h='min\(ih,720\)':force_original_aspect_ratio=decrease:force_divisible_by=2\[video\]$/);

  const encoder = process.env.MATRO_VIDEO_ENCODER; process.env.MATRO_VIDEO_ENCODER = 'software';
  t.after(() => { if (encoder === undefined) delete process.env.MATRO_VIDEO_ENCODER; else process.env.MATRO_VIDEO_ENCODER = encoder; });
  const f = await fixtures(), info = await probe(f.mkv), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-quality-'));
  const cache = createPlaybackCache({ ffmpeg, dir });
  t.after(async () => { cache.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const base = { file: f.mkv, input: f.mkv, info, offset: 0, audio: null, burn: null, delay: 0 };
  const [original, small] = [await cache.get(base), await cache.get({ ...base, quality: '480p' })];
  assert.notEqual(original, small);
  assert.equal(await cache.get({ ...base, quality: 'original' }), original);
  await until(() => small.done || small.error); assert.ifError(small.error);
  await until(() => original.done || original.error); assert.ifError(original.error);
  assert.equal((await probe(small.file)).video.height, Math.min(info.video.height, 480));
  assert.equal((await probe(original.file)).video.height, info.video.height);
});

const { canDirectPlay, canDirectPlayMkv } = require('../packages/core/playback/direct.cjs');
const { parseProbe } = require('../packages/core/server/media.js');
const { outputChannels, supportsToneMap } = require('../packages/core/playback/encoding.cjs');
const { hdrColor } = require('../packages/core/playback/color.cjs');

test('HDR files direct play only for a client that shows HDR, and only in a container browsers read', () => {
  const hdr = { transfer: 'smpte2084', primaries: 'bt2020', matrix: 'bt2020nc', codecTag: 'hvc1', level: 153 };
  const info = { video: { codec: 'hevc', width: 3840, height: 2160, pixelFormat: 'yuv420p10le', hdr }, audio: [{ index: 1, codec: 'aac', channels: 6 }] };
  assert.equal(canDirectPlay('film.mp4', info), false);
  assert.equal(canDirectPlay('film.mp4', info, { hdr: true }), true);
  assert.equal(canDirectPlay('film.mkv', info, { hdr: true }), false);
  assert.equal(canDirectPlay('film.mp4', { ...info, video: { ...info.video, hdr: { ...hdr, codecTag: 'hev1' } } }, { hdr: true }), false);
  assert.equal(canDirectPlay('film.mp4', { ...info, audio: [{ index: 1, codec: 'eac3', channels: 6 }] }, { hdr: true }), false);
  assert.equal(hdrColor({ color_transfer: 'bt709' }), null);
  assert.equal(hdrColor({ color_transfer: 'arib-std-b67', color_primaries: 'bt2020' }).transfer, 'arib-std-b67');
});

test('5.1 is kept only when the source has it and the client asked for it; HDR is tone-mapped to SDR', () => {
  const source = { video: { codec: 'hevc', pixelFormat: 'yuv420p10le', hdr: { transfer: 'smpte2084', primaries: 'bt2020', matrix: 'bt2020nc' } }, audio: [{ index: 1, channels: 6 }, { index: 2, channels: 2 }] };
  const flag = (args, name) => args[args.indexOf(name) + 1];
  assert.equal(outputChannels(source, null, 6), 6);
  assert.equal(outputChannels(source, null, 2), 2);
  assert.equal(outputChannels(source, 2, 6), 2);
  assert.equal(outputChannels({ audio: [{ index: 1, channels: 2 }] }, null, 6), 2);
  const surround = argumentsFor({ input: 'a.mkv', info: source, channels: 6 }), stereo = argumentsFor({ input: 'a.mkv', info: source });
  assert.equal(flag(surround, '-ac'), '6'); assert.equal(flag(surround, '-b:a'), '384k');
  assert.equal(flag(stereo, '-ac'), '2'); assert.equal(flag(stereo, '-b:a'), '192k');
  assert.match(flag(surround, '-vf'), /tonemap=tonemap=hable.*format=yuv420p/);
  assert.equal(flag(surround, '-filter_threads'), '4');
  assert.equal(flag(argumentsFor({ input: 'a.mkv', info: source, burn: 3 }), '-filter_complex_threads'), '4');
  assert.equal(flag(surround, '-colorspace'), 'bt709');
  assert.equal(surround.includes('copy'), false);
  assert.match(flag(surround, '-vf'), /^scale=.*min\(iw,1920\).*min\(ih,1080\).*zscale=t=linear/);
  const hardware = argumentsFor({ input: 'a.mkv', info: source, channels: 6, quality: '720p' }, ['-c:v', 'h264_nvenc']);
  assert.equal(flag(hardware, '-c:v'), 'h264_nvenc');
  assert.equal(flag(hardware, '-b:a'), '320k');
  assert.match(flag(hardware, '-vf'), /^scale=.*min\(iw,1280\).*min\(ih,720\).*tonemap=.*?,scale=.*min\(iw,1280\)/);
  const fallback = argumentsFor({ input: 'a.mkv', info: source, toneMap: false });
  assert.equal(fallback.includes('-colorspace'), false);
  assert.equal(flag(fallback, '-filter_threads'), '1');
  assert.doesNotMatch(flag(fallback, '-vf'), /zscale|tonemap/);
  assert.equal(argumentsFor({ input: 'a.mkv', info: source, burn: 3 }, ['-c:v', 'h264_nvenc']).includes('-hwaccel'), false);
  assert.match(flag(argumentsFor({ input: 'a.mkv', info: source, burn: 3 }), '-filter_complex'), /\[0:v:0\]scale=.*zscale.*\[sdr\];\[sub\]\[sdr\]scale2ref=.*\[picture\]\[scaledSub\]overlay/);
});

test('an HDR 5.1 file plays as tone-mapped SDR with 5.1 AAC for a surround client and stereo for the rest', async t => {
  if (!await supportsToneMap(ffmpeg)) return t.skip('FFmpeg has no zscale or tonemap filter');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-hdr-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'hdr.mkv');
  await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-af', 'pan=5.1|FL=c0|FR=c0|FC=c0|LFE=c0|BL=c0|BR=c0',
    '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-c:a', 'ac3', input]);
  const info = await probe(input);
  assert.equal(info.video.hdr.transfer, 'smpte2084'); assert.equal(info.audio[0].channels, 6);
  for (const [channels, expected] of [[6, 6], [2, 2]]) {
    const cache = createPlaybackCache({ ffmpeg, dir: path.join(dir, `c${channels}`) });
    t.after(() => cache.close());
    const entry = await cache.get({ file: input, input, info, offset: 0, audio: null, burn: null, delay: 0, channels });
    await until(() => entry.done || entry.error); assert.ifError(entry.error);
    const streams = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', entry.file])).streams;
    const video = streams.find(s => s.codec_type === 'video'), audio = streams.find(s => s.codec_type === 'audio');
    assert.equal(video.codec_name, 'h264'); assert.equal(video.pix_fmt, 'yuv420p'); assert.equal(video.color_transfer, 'bt709');
    assert.equal(audio.channels, expected);
  }
});

test('an MKV is direct-playable for Android only when its video and first audio track are ones the phone decodes', async t => {
  const f = await fixtures();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'matro-mkv-direct-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const make = async (name, video, audio) => {
    const file = path.join(dir, name);
    await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1', '-map', '0:v', '-map', '1:a', ...video, ...audio, file]);
    return { file, info: await probe(file) };
  };
  const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'], aac = ['-c:a', 'aac'];
  const reads = await probe(f.mkv);
  assert.deepEqual(reads.audio.map(a => a.codec), ['aac', 'aac']);
  assert.equal(canDirectPlayMkv(f.mkv, reads), true, 'h264 + two aac tracks');
  const cases = [
    ['hevc-10bit.mkv', ['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le'], aac, true],
    ['vp9-opus.mkv', ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-pix_fmt', 'yuv420p'], ['-c:a', 'libopus'], true],
    ['h264-flac.mkv', h264, ['-c:a', 'flac'], true],
    ['h264-10bit.mkv', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le'], aac, false],
    ['h264-ac3.mkv', h264, ['-c:a', 'ac3'], false],
    ['h264-eac3.mkv', h264, ['-c:a', 'eac3'], false]
  ];
  for (const [name, video, audio, expected] of cases) {
    const { file, info } = await make(name, video, audio);
    assert.equal(canDirectPlayMkv(file, info), expected, name);
    assert.equal(canDirectPlay(file, info), false, name + ' is never browser direct play');
  }
  const { info } = await make('mixed.mkv', h264, aac);
  const secondaryAc3 = { ...info, audio: [...info.audio, { index: 2, codec: 'ac3', channels: 6 }] };
  assert.equal(canDirectPlayMkv('mixed.mkv', secondaryAc3), true, 'secondary AC-3 track is fine when first track is AAC');
  assert.equal(canDirectPlayMkv('mixed.mkv', { ...info, audio: [{ index: 1, codec: 'ac3', channels: 6 }, ...info.audio] }), false, 'AC-3 first is not direct');
  assert.equal(canDirectPlayMkv('mixed.mkv', { ...info, audio: [] }), true, 'video only');
  assert.equal(canDirectPlayMkv('mixed.mkv', { ...info, audio: [{ index: 1, codec: 'truehd', channels: 8 }] }), false);
  assert.equal(canDirectPlayMkv('mixed.mkv', { ...info, video: { ...info.video, codec: 'av1' } }), false, 'AV1 is left to the transcode');
  const hdr = { transfer: 'smpte2084', primaries: 'bt2020', matrix: 'bt2020nc', codecTag: 'hvc1', level: 153 };
  assert.equal(canDirectPlayMkv('mixed.mkv', { ...info, video: { ...info.video, codec: 'hevc', pixelFormat: 'yuv420p10le', hdr } }), false, 'HDR is tone-mapped by the transcode');
  assert.equal(canDirectPlayMkv('mixed.mp4', info), false, 'only Matroska containers');
  assert.equal(canDirectPlayMkv('mixed.mkv', { ...info, video: null }), false);

  // Resolution caps: 8-bit up to 2160p, 10-bit HEVC up to 1080p.
  assert.equal(canDirectPlayMkv('4k-8bit.mkv', { ...info, video: { codec: 'hevc', width: 3840, height: 2160, pixelFormat: 'yuv420p' } }), true);
  assert.equal(canDirectPlayMkv('8k-8bit.mkv', { ...info, video: { codec: 'hevc', width: 7680, height: 4320, pixelFormat: 'yuv420p' } }), false);
  assert.equal(canDirectPlayMkv('1080p-10bit.mkv', { ...info, video: { codec: 'hevc', width: 1920, height: 1080, pixelFormat: 'yuv420p10le' } }), true);
  assert.equal(canDirectPlayMkv('4k-10bit.mkv', { ...info, video: { codec: 'hevc', width: 3840, height: 2160, pixelFormat: 'yuv420p10le' } }), false, '10-bit 4K is not direct');

  // Missing pixel format and stale probes must never pass.
  assert.equal(canDirectPlayMkv('no-pixfmt.mkv', { ...info, video: { codec: 'h264', width: 1920, height: 1080 } }), false, 'missing pixel format is not direct');
  assert.equal(canDirectPlayMkv('stale.mkv', { ...info, colorVersion: 1 }), false, 'stale colorVersion 1 is not direct');
  assert.equal(canDirectPlayMkv('unversioned.mkv', { ...info, colorVersion: undefined }), false, 'unversioned probe is not direct');

  // Dolby Vision profile 5 (unspecified colour transfer + DOVI side data) and multiple video streams via parseProbe.
  const baseVideo = { codec_type: 'video', codec_name: 'hevc', width: 1920, height: 1080, pix_fmt: 'yuv420p10le', color_transfer: 'unspecified' };
  const baseAudio = { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'eng' } };
  const dv5 = parseProbe({ format: { duration: '120' }, streams: [{ ...baseVideo, side_data_list: [{ side_data_type: 'DOVI configuration record', dv_profile: 5 }] }, baseAudio] });
  assert.equal(dv5.colorVersion, 2);
  assert.equal(dv5.video.dovi, true);
  assert.equal(dv5.video.hdr, undefined);
  assert.equal(canDirectPlayMkv('dv5.mkv', dv5), false, 'Dolby Vision profile 5 is not direct');
  const plainHevc = parseProbe({ format: { duration: '120' }, streams: [baseVideo, baseAudio] });
  assert.equal(canDirectPlayMkv('plain.mkv', plainHevc), true);

  const twoVideos = parseProbe({ format: { duration: '120' }, streams: [baseVideo, { ...baseVideo, index: 2 }, baseAudio] });
  assert.equal(twoVideos.videoStreams, 2);
  assert.equal(canDirectPlayMkv('two-video.mkv', twoVideos), false, 'two video streams are not direct');

  const withCoverArt = parseProbe({ format: { duration: '120' }, streams: [baseVideo, { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } }, baseAudio] });
  assert.equal(withCoverArt.videoStreams, 1);
  assert.equal(canDirectPlayMkv('cover.mkv', withCoverArt), true, 'attached cover art does not count as a second video stream');
});

test('duration correction compares track ends on the container timeline', () => {
  const picture = { codec_type: 'video', start_time: '105', duration: '700' };
  const audio = { codec_type: 'audio', start_time: '150', duration: '680' };
  const subtitles = { codec_type: 'subtitle', start_time: '600', duration: '500' };
  const length = (format, streams) => parseProbe({ format, streams }).duration;
  const format = { format_name: 'mov,mp4', start_time: '100', duration: '1000' };
  assert.equal(length(format, [picture, audio, subtitles]), 730);
  assert.equal(length(format, [{ ...picture, duration: '940' }, audio, subtitles]), 1000);
  assert.equal(length({ ...format, start_time: '0' }, [{ ...picture, start_time: '0', duration: '1010' }, { ...subtitles, start_time: '0', duration: '1100' }]), 1000);
  const matroska = { format_name: 'matroska,webm', duration: '1000' };
  const pg = { codec_type: 'subtitle', start_time: '400', duration: '1000', tags: { DURATION: '00:10:00.000' } };
  assert.equal(length(matroska, [picture, audio, pg]), 830);
  // FFmpeg writes end timestamps as tags. Adding audiovisual delay again makes a different file length.
  assert.equal(length({ ...matroska, tags: { ENCODER: 'Lavf60.16.100' } }, [
    { ...picture, duration: undefined, tags: { DURATION: '00:13:00.000' } }, { ...pg, tags: { DURATION: '00:16:40.000' } },
  ]), 780);
});

test('a stray subtitle cue past the film does not lengthen it, and time left uses the probed length over a stale saved one', async () => {
  // Shaped like ffprobe's report of a real file: Matroska subtitles carry the container length in `duration`.
  const film = { codec_type: 'video', codec_name: 'hevc', tags: { 'DURATION-eng': '02:12:13.759000000' } };
  const audio = { codec_type: 'audio', codec_name: 'ac3', tags: { 'DURATION-eng': '02:12:05.760000000' } };
  const subtitle = (tag, duration = '11508.693000') => ({ codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', duration, tags: tag ? { 'DURATION-eng': tag } : {} });
  const stray = subtitle('03:11:02.199000000'), matroska = { format_name: 'matroska,webm', duration: '11508.693000' };
  const length = (streams, format = matroska) => parseProbe({ format, streams }).duration;
  assert.equal(length([film, audio, subtitle('02:14:27.642000000'), stray]), 7933.759);
  // Not enough evidence keeps the container length.
  assert.equal(length([film, audio]), 11508.693, 'no subtitle track');
  assert.equal(length([film, audio, subtitle('02:12:00.000000000')]), 11508.693, 'the subtitles end with the picture');
  assert.equal(length([film, audio, subtitle()]), 11508.693, 'a copied container length says nothing about the track');
  assert.equal(length([{ codec_type: 'video' }, audio, stray]), 11508.693, 'no picture length');
  assert.equal(length([film, { codec_type: 'audio' }, stray]), 11508.693, 'one sound track has no length');
  assert.equal(length([film, audio, { codec_type: 'video', duration: '11500' }, stray]), 11508.693, 'a later video track runs on');
  // Outside Matroska the stream field is the track's own.
  const mp4 = { format_name: 'mov,mp4', duration: '9000' }, picture = { codec_type: 'video', duration: '7000' };
  assert.equal(length([picture, subtitle(null, '9000')], mp4), 7000);
  assert.equal(length([picture, subtitle(null, '7000')], mp4), 9000);
  // Invalid values: the tag stands in for a bad stream field, and an unknown container length stays unknown.
  for (const duration of ['N/A', '-5', 'inf', 'Infinity']) assert.equal(length([{ ...film, duration }, audio, stray]), 7933.759, duration);
  for (const duration of [undefined, 'N/A', 'inf', 'Infinity', '-1']) assert.equal(length([film, audio, stray], { ...matroska, duration }), 0, String(duration));
  const { playedLength } = await import('../packages/core/client/watch-progress.js');
  assert.equal(playedLength({ duration: 7933.759 }, { position: 39, duration: 11508.693 }), 7933.759);
  assert.equal(playedLength({ duration: null }, { position: 39, duration: 6000 }), 6000);
  assert.equal(playedLength({ duration: 7933.759 }, { position: 0, duration: 0 }), 0);
  assert.equal(playedLength({ duration: 7933.759 }, { position: 39, duration: 0 }), 7933.759);
  assert.equal(playedLength({ duration: Infinity }, { position: 39, duration: NaN }), 0);
  assert.equal(playedLength({ duration: 7933.759 }, undefined), 0);
  const { markedProgress, reconcileProgress, resumeTarget } = await import('../packages/core/client/watch-progress.js');
  const item = { id: 'film', kind: 'movie', title: 'Film', duration: 7934 };
  const judge = (entry, of = item) => reconcileProgress({ film: entry }, [of]).film.completed;
  const stale = { position: 7930, duration: 11508.693, completed: false, manual: false, updated: 1 };
  assert.equal(judge(stale), true);
  const { manual, ...legacy } = stale;
  assert.equal(judge(legacy), true, 'legacy checkpoint at the corrected end');
  assert.equal(judge({ ...legacy, position: 7924 }), true, 'the completion threshold includes its lower bound');
  assert.equal(judge({ ...legacy, position: 7923 }), false, 'legacy checkpoint outside the completion threshold');
  assert.equal(judge({ ...stale, manual: true }), false, 'an explicit mark survives reprobe');
  assert.equal(judge({ ...stale, position: 39 }), false);
  assert.equal(judge({ ...stale, position: 9000 }), false, 'past the end of this file');
  assert.equal(judge({ ...stale, duration: 7934 }), false, 'saved with the right length, so "not finished" stands');
  assert.equal(judge({ ...stale, manual: true, completed: true, position: 39 }), true, 'a watched mark stays');
  assert.equal(judge(stale, { ...item, duration: null }), false);
  assert.equal(resumeTarget([item], reconcileProgress({ film: stale }, [item])).id, 'film');
  // A bulk unmark resets the position, so it is not judged again.
  const watched = markedProgress([item], { film: stale }, true).film;
  assert.equal(watched.completed, true);
  const unwatched = markedProgress([item], { film: watched }, false).film;
  assert.equal(judge(unwatched), false);
});

test('a same-size source replacement cannot supply the duration of a saved copy', async () => {
  const { savedDuration } = await import('../packages/core/client/watch-progress.js');
  const item = { duration: 7934, size: 15_000_000_000, sourceRevision: 'original' };
  const info = { duration: 11508.693, bitrate: Math.round(item.size * 8 / 11508.693) };
  const copy = { info, sourceRevision: 'original' };
  assert.equal(savedDuration(item, copy, 7000), 7934);
  assert.equal(savedDuration({ ...item, sourceRevision: 'replacement' }, copy, 7000), 7000);
  assert.equal(savedDuration(item, { info }, 7000), 7000);
  assert.equal(savedDuration(item, { info }, Infinity), info.duration, 'use the saved length while the decoder loads');
});

test('near-end watched normalizes preferences and caps the window at 25% of duration', async () => {
  const { DEFAULT_NEAR_END_MINUTES, NEAR_END_CHOICES, nearEndMinutes, nearEndSeconds, reachedCompletion, reachedNearEnd } = await import('../packages/core/client/watch-progress.js');
  const { mergePreferences } = await import('../packages/core/client/track-preferences.js');
  assert.deepEqual(NEAR_END_CHOICES, [0, 2, 5, 10]);
  assert.equal(DEFAULT_NEAR_END_MINUTES, 5);
  assert.equal(nearEndMinutes(undefined), 5);
  assert.equal(nearEndMinutes({}), 5);
  assert.equal(nearEndMinutes({ nearEndMinutes: 0 }), 0);
  assert.equal(nearEndMinutes({ nearEndMinutes: 2 }), 2);
  assert.equal(nearEndMinutes({ nearEndMinutes: 10 }), 10);
  assert.equal(nearEndMinutes({ nearEndMinutes: 7 }), 5);
  assert.equal(nearEndMinutes({ nearEndMinutes: '5' }), 5);
  assert.equal(nearEndSeconds({ nearEndMinutes: 0 }), 0);
  assert.equal(nearEndSeconds({ nearEndMinutes: 5 }), 300);

  // mergePreferences only accepts values in NEAR_END_CHOICES.
  assert.equal(mergePreferences({}, { nearEndMinutes: 10 }).nearEndMinutes, 10);
  assert.equal(mergePreferences({ nearEndMinutes: 10 }, { nearEndMinutes: 0 }).nearEndMinutes, 0);
  assert.equal(mergePreferences({ nearEndMinutes: 2 }, { nearEndMinutes: 99 }).nearEndMinutes, 2);
  assert.equal(mergePreferences({}, { nearEndMinutes: '5' }).nearEndMinutes, undefined);

  // Off (0) never completes early.
  assert.equal(reachedNearEnd(1020, 1200, 0), false);
  assert.equal(reachedCompletion(1020, 1200, [], 0), false);
  // 22-min episode (1320 s) at N=10 min (600 s): capped at 25% (330 s), so counts from 990 s (16.5 min), not 720 s (12 min).
  assert.equal(reachedNearEnd(720, 1320, 600), false);
  assert.equal(reachedNearEnd(989.9, 1320, 600), false);
  assert.equal(reachedNearEnd(990, 1320, 600), true);
  // 20-min movie (1200 s) stopped at duration - 3 min (1020 s) completes with 5 min, not with 2 min.
  assert.equal(reachedCompletion(1020, 1200, [], 300), true);
  assert.equal(reachedCompletion(1020, 1200, [], 120), false);
  // Short clip (12 s) at N=5 min (300 s): capped at 25% (3 s), so 8.9 s is not complete and 9 s is.
  assert.equal(reachedNearEnd(8.9, 12, 300), false);
  assert.equal(reachedNearEnd(9, 12, 300), true);
  // Invalid inputs never complete.
  for (const bad of [0, -1, NaN, Infinity, -Infinity]) {
    assert.equal(reachedNearEnd(1020, bad, 300), false);
    assert.equal(reachedNearEnd(bad, 1200, 300), false);
    assert.equal(reachedNearEnd(1020, 1200, bad), false);
  }
});

test('browser code avoids APIs missing on plain-http servers', async () => {
  // Self-hosted servers are often reached over http, where crypto.randomUUID is undefined.
  for (const dir of ['packages/browser-ui', 'apps/web/web', 'packages/core/client']) {
    for (const name of await fs.readdir(path.join(__dirname, '..', dir))) {
      if (!name.endsWith('.js')) continue;
      const source = await fs.readFile(path.join(__dirname, '..', dir, name), 'utf8');
      assert.doesNotMatch(source, /crypto\.randomUUID/, `${dir}/${name}`);
    }
  }
});

test('the size estimate follows the tier cap and the audio tracks left out', () => {
  const hour = { size: 4e9, duration: 3600 };
  assert.equal(estimateSaveBytes(hour, '720p'), 3600 * 4 * 125000); // capped by the 4 Mbit/s tier, 1.8 GB
  assert.equal(estimateSaveBytes(hour, '480p'), 3600 * 1.5 * 125000);
  assert.equal(estimateSaveBytes({ size: 1e8, duration: 3600 }, '480p'), 1e8); // never above the file
  assert.equal(estimateSaveBytes(hour, '720p', [], 2), 3600 * (4 * 125000 + 2 * 24000)); // each extra audio track adds 192 kbit/s
  assert.equal(estimateSaveBytes(hour, 'original'), 4e9);
  assert.equal(estimateSaveBytes(hour, 'original', [{ channels: 6 }, { channels: 2 }]), 4e9 - 8 * 8000 * 3600);
  assert.equal(estimateSaveBytes({ size: 100, duration: 3600 }, 'original', [{ channels: 6 }]), 50); // never below half
  assert.equal(estimateSaveBytes(undefined, '720p'), 0);
});
