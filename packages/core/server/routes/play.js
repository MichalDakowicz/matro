const { HttpError, readJson, readBody, sendFile, sendOpenFile, sendBytes, MIME } = require('../http');
const { canDirectPlay, canDirectPlayMkv } = require('../media');
const { hdrDirectType } = require('../../playback/color.cjs');
const { normalize } = require('../lang');
const { toVtt, createEmbedded, MAX_UPLOAD } = require('../subtitles');
const { createFrames } = require('../previews');
const { createStreams } = require('../stream');
const { fingerprintOf, sourceStat } = require('../library');
const { sidecars } = require('../../desktop/media.cjs');
const { QUALITIES } = require('../../playback/encoding.cjs');
const { createAssetCache } = require('../asset-cache');
const { playbackSession, createPlaybackActivity } = require('../playback-session');
const { describePlayback } = require('../../client/playback-info.js');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');

const KINDS = ['full', 'forced', 'sdh'];
const MAX_SUBS_PER_ITEM = 60;
// Rows of found_subtitles have ids above this; everything else came in as a file someone shared.
const FOUND_IDS = 1_000_000_000;
// Subtitle files next to the video (including ones a download left there), converted once per file version. Their ids come from a
// hash of the file name, so a link survives files being added or removed (24 bits; on a collision the later file is left out).
const fileCache = new Map();
async function sidecarFiles(item) {
  const seen = new Set();
  return (await sidecars(item.path)).map(file => ({ ...file, id: parseInt(createHash('sha1').update(path.basename(file.path).toLowerCase()).digest('hex').slice(0, 6), 16) }))
    .filter(file => !seen.has(file.id) && seen.add(file.id)).slice(0, MAX_SUBS_PER_ITEM);
}
async function sidecarVtt(file, language) {
  const stat = await fs.stat(file.path), key = `${file.path}:${stat.mtimeMs}:${stat.size}`;
  if (!fileCache.has(key)) {
    if (stat.size > MAX_UPLOAD) throw new HttpError(413, 'That subtitle file is too large.');
    const vtt = await toVtt(await fs.readFile(file.path), { filename: file.path, language });
    if (fileCache.size >= 40) fileCache.delete(fileCache.keys().next().value);
    fileCache.set(key, vtt);
  }
  return fileCache.get(key);
}

function register(app) {
  const { router, db, library, dataDir } = app;
  const assets = createAssetCache(dataDir);
  const embedded = createEmbedded(dataDir, assets), frames = createFrames(dataDir, assets), transcode = createStreams({ dataDir });
  const activity = createPlaybackActivity(app.scanner.setPlayback);
  app.playbackActivity = () => ({ playing: activity.list(transcode.encoder), preparation: transcode.stats() });
  // Whether a restart would interrupt somebody: a running player, a file on its way, or a preparation that would start over.
  app.inUse = () => activity.busy() || transcode.active() > 0;
  app.transferring = () => activity.transfer();
  app.closePlayback = () => { activity.close(); transcode.close(); };
  const q = {
    uploaded: db.prepare(`SELECT s.id, s.name, s.language, s.kind, s.created, s.user_id AS userId, u.username AS addedBy FROM subtitles s
      LEFT JOIN users u ON u.id = s.user_id WHERE s.item_id = :item
      UNION ALL SELECT f.id, f.name, f.language, f.kind, f.created, f.user_id, u.username FROM found_subtitles f
      JOIN users u ON u.id = f.user_id WHERE f.item_id = :item AND f.user_id = :user ORDER BY language, name`),
    sub: db.prepare('SELECT * FROM subtitles WHERE id = ?'),
    found: db.prepare('SELECT * FROM found_subtitles WHERE id = ? AND user_id = ?'),
    count: db.prepare('SELECT (SELECT COUNT(*) FROM subtitles WHERE item_id = :item) + (SELECT COUNT(*) FROM found_subtitles WHERE item_id = :item AND user_id = :user) AS n'),
    sameFound: db.prepare('SELECT id, created FROM found_subtitles WHERE item_id = ? AND user_id = ? AND name = ? AND language = ? AND kind = ? AND vtt = ? LIMIT 1'),
    // The id is the time it was added, or one past the last id ever given: restoring an older backup rewinds only the latter.
    insertFound: db.prepare(`INSERT INTO found_subtitles (id, item_id, user_id, name, language, kind, vtt, created)
      SELECT MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'found_subtitles'), 0) + 1, ?7), ?1, ?2, ?3, ?4, ?5, ?6, ?7`),
    updateFound: db.prepare('UPDATE found_subtitles SET name = ?, language = ?, kind = ? WHERE id = ?'),
    removeFound: db.prepare('DELETE FROM found_subtitles WHERE id = ?'),
    sameSubtitle: db.prepare('SELECT id, created FROM subtitles WHERE item_id = ? AND user_id = ? AND name = ? AND language = ? AND kind = ? AND vtt = ? LIMIT 1'),
    nextId: db.prepare('UPDATE subtitle_sequence SET last_id = last_id + 1 WHERE singleton = 1 RETURNING last_id'),
    insert: db.prepare('INSERT INTO subtitles (id, item_id, user_id, name, language, kind, vtt, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE subtitles SET name = ?, language = ?, kind = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM subtitles WHERE id = ?')
  };
  const find = id => { const item = library.item(id); if (!item) throw new HttpError(404, 'That title is not in the library.'); return item; };
  const source = (ctx, item, session, preload, mode) => activity.source(session, {
    username: ctx.user.username, title: item.title, groupTitle: item.group_title, season: item.season, episode: item.episode, mode
  }, preload);
  const watchSending = (ctx, session, preload) => { if (!preload) ctx.res.on('drain', () => activity.sent(session)); };
  const label = ctx => {
    const name = String(ctx.query.get('name') || '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 60) throw new HttpError(400, 'Give the subtitles a name (up to 60 characters).');
    const language = normalize(ctx.query.get('lang'));
    const kind = ctx.query.get('kind') || 'full';
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Kind must be full, forced or sdh.');
    return { name, language, kind };
  };
  const subtitleOut = (row, user) => ({ id: row.id, name: row.name, language: row.language, kind: row.kind, addedBy: row.addedBy, created: row.created,
    mine: row.userId === user.id, canEdit: row.userId === user.id || user.role === 'admin', ...(row.id > FOUND_IDS ? { found: true } : {}) });
  // A found subtitle exists only for the account that asked for it; for anyone else, the head account included, there is no such id.
  const subtitleRow = (id, user) => id > FOUND_IDS ? q.found.get(id, user.id) : q.sub.get(id);
  const qualityOf = query => {
    const quality = query.get('quality');
    if (quality === null || quality === 'original') return null;
    if (!QUALITIES[quality]) throw new HttpError(400, 'Unknown quality.');
    return quality;
  };

  const limited = (item, user) => q.count.get({ item: item.id, user: user.id }).n >= MAX_SUBS_PER_ITEM;
  const overLimit = () => new HttpError(409, 'This title already has the maximum number of subtitle tracks.');
  function saveSubtitle(item, meta, user, vtt, { deduplicate, found } = {}) {
    let row = deduplicate ? (found ? q.sameFound : q.sameSubtitle).get(item.id, user.id, meta.name, meta.language, meta.kind, vtt) : null;
    if (!row) {
      if (limited(item, user)) throw overLimit();
      const created = Date.now(), values = [item.id, user.id, meta.name, meta.language, meta.kind, vtt, created];
      const { lastInsertRowid } = found ? q.insertFound.run(...values) : q.insert.run(q.nextId.get().last_id, ...values);
      row = { id: Number(lastInsertRowid), created };
    }
    return { subtitle: subtitleOut({ ...row, ...meta, userId: user.id, addedBy: user.username }, user) };
  }

  const asking = ({ user }) => ({ id: user.id, owner: user.role === 'admin' });
  router.add('GET', '/api/subtitle-search', () => app.subtitleSearch.status());
  router.add('GET', '/api/items/:id/subtitle-search', ctx =>
    app.subtitleSearch.search(find(ctx.params.id), ctx.query.get('language'), asking(ctx), ctx.query.get('title')));
  router.add('POST', '/api/items/:id/subtitle-search', async ctx => {
    const item = find(ctx.params.id), { token } = await readJson(ctx.req);
    if (limited(item, ctx.user)) throw overLimit();
    const { name, language, kind, body, quota } = await app.subtitleSearch.download(item, token, asking(ctx));
    const vtt = await toVtt(body, { filename: 'download.srt', language, charset: 'utf-8' });
    return { ...saveSubtitle(item, { name: name.replace(/\s+/g, ' ').slice(0, 60), language, kind }, ctx.user, vtt, { deduplicate: true, found: true }), quota };
  });

  router.add('GET', '/api/items/:id/info', async ctx => {
    const item = find(ctx.params.id);
    let info;
    try { info = await library.info(item); } catch { throw new HttpError(422, 'This file could not be read. It may be damaged or unsupported.'); }
    const files = await sidecarFiles(item).catch(() => []);
    if (info.broken) throw new HttpError(422, 'This file could not be read. It may be damaged or unsupported.');
    return {
      id: item.id, groupId: item.group_id, title: item.title, groupTitle: item.group_title, kind: item.kind, season: item.season, episode: item.episode, ...(item.prelude ? { prelude: true } : {}),
      duration: info.duration, bitrate: info.duration > 0 ? Math.round(item.size * 8 / info.duration) : undefined,
      video: info.video, directPlay: canDirectPlay(item.path, info), mkvDirect: canDirectPlayMkv(item.path, info), chapters: info.chapters,
      hdrToneMap: !!info.video?.hdr && await transcode.supportsToneMap(),
      hdrDirectMime: canDirectPlay(item.path, info, { hdr: true }) ? hdrDirectType(item.path, info) : null,
      audio: info.audio.map(t => ({ ...t, language: normalize(t.language) })),
      embedded: info.subtitles.map(t => ({ ...t, language: normalize(t.language) })),
      uploaded: q.uploaded.all({ item: item.id, user: ctx.user.id }).map(row => subtitleOut(row, ctx.user)),
      files: files.map(f => ({ id: f.id, language: normalize(f.language), title: f.title, codec: f.codec, forced: f.forced, sdh: f.sdh }))
    };
  });

  router.add('GET', '/api/items/:id/direct', async ctx => {
    const item = find(ctx.params.id);
    const session = playbackSession(ctx, ctx.query.get('session'));
    const preload = ctx.query.get('preload') === '1';
    if (!preload) transcode.releaseMain(session);
    source(ctx, item, session, preload, 'Direct play');
    watchSending(ctx, session, preload);
    await sendFile(ctx.req, ctx.res, item.path, MIME[path.extname(item.path).toLowerCase()] || 'video/mp4', { 'Cache-Control': 'private, no-store' });
  });

  async function offline(ctx, download = false) {
    const item = find(ctx.params.id), info = await library.info(item);
    activity.transfer();
    ctx.res.on('drain', () => activity.transfer());
    // One audio track, or several as a comma list (the first is the default); the rest are kept beside it in the copy.
    const chosen = ctx.query.has('audio') ? ctx.query.get('audio').split(',').map(Number) : [];
    if (new Set(chosen).size !== chosen.length || chosen.some(track => !Number.isInteger(track))) throw new HttpError(400, 'Unknown audio track.');
    const audio = chosen.length ? chosen[0] : null, more = chosen.slice(1);
    const burn = ctx.query.has('burn') ? Number(ctx.query.get('burn')) : null;
    const asked = qualityOf(ctx.query);
    // A tier at or above the picture's height would only cap the bitrate of a copy that small already: clients do not offer it, and one that asks gets the original.
    const quality = asked && info.video && QUALITIES[asked].height >= info.video.height ? null : asked;
    if (chosen.some(track => !info.audio.some(known => known.index === track))) throw new HttpError(400, 'Unknown audio track.');
    if (burn !== null && (!info.video || !info.subtitles.some(track => track.index === burn && track.bitmap))) throw new HttpError(400, 'Unknown image subtitle track.');
    if (quality && !info.video) throw new HttpError(400, 'There is no video to resize.');
    const selectedAudio = audio === null ? info.audio[0] : info.audio.find(track => track.index === audio);
    const originalAudio = info.audio.find(track => track.default) ?? info.audio[0];
    const direct = !quality && burn === null && !more.length && selectedAudio === originalAudio && canDirectPlay(item.path, { ...info, audio: selectedAudio ? [selectedAudio] : [] });
    const copyAudio = !quality && [selectedAudio, ...more.map(track => info.audio.find(known => known.index === track))].every(track => track?.codec === 'aac' && track.channels <= 2);
    const changed = () => new HttpError(409, 'The offline file changed. Retry the download.');
    const sourceRevision = direct ? undefined : (await sourceStat(item.path).catch(() => { throw changed(); })).fingerprint;
    const entry = direct ? null : await transcode.offline(item.path, info, { audio, more, burn, quality, copyAudio, sourceRevision });
    if (entry?.error) throw new HttpError(422, 'This file could not be prepared for offline playback.');
    if (entry && !entry.done) {
      if (download) throw changed();
      return { state: 'preparing', progress: info.duration > 0 ? Math.min(0.99, (entry.preparedSeconds || 0) / info.duration) : null };
    }
    const type = direct ? MIME[path.extname(item.path).toLowerCase()] || 'video/mp4' : 'video/mp4';
    if (entry) entry.readers++;
    try {
      const handle = await fs.open(entry?.file || item.path, 'r').catch(error => {
        if (download && error.code === 'ENOENT') throw changed();
        throw error;
      });
      try {
        const { size, mtimeMs, ctimeMs, ino } = await handle.stat();
        const identity = [2, item.id, direct ? null : audio, size, mtimeMs, ctimeMs, ino];
        if (burn !== null || quality) identity.push(burn, quality);
        if (more.length) identity.push(more);
        if (sourceRevision) identity.push(sourceRevision);
        const version = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
        if (!download) {
          const revision = direct ? fingerprintOf(await handle.stat({ bigint: true })) : sourceRevision;
          return { state: 'ready', size, version, type, sourceRevision: revision };
        }
        if (ctx.query.get('version') !== version) throw changed();
        await sendOpenFile(ctx.req, ctx.res, handle, size, type, { 'Cache-Control': 'private, no-store' });
      } finally { await handle.close(); }
    } finally {
      if (entry) { entry.used = Date.now(); entry.readers--; }
    }
  }
  router.add('GET', '/api/items/:id/offline', ctx => offline(ctx));
  router.add('GET', '/api/items/:id/offline/file', ctx => offline(ctx, true));

  router.add('POST', '/api/playback/state', async ctx => {
    const body = await readJson(ctx.req), session = playbackSession(ctx, body.session);
    // Any report, paused or not, proves the player is still open and keeps its prepared stream alive.
    transcode.renew(session);
    // Older apps send no session id and no heartbeat: keep their activity until they report playing:false or stop.
    activity.set(session, body.playing === true, body.buffering === true, body.session == null);
  });

  router.add('POST', '/api/playback/stop', async ctx => {
    const body = await readJson(ctx.req), session = playbackSession(ctx, body.session);
    transcode.stop(session, body.keepPreload === true);
    activity.stop(session, body.keepPreload === true);
  });

  router.add('GET', '/api/items/:id/transcode', async ctx => {
    const session = playbackSession(ctx, ctx.query.get('session'));
    const item = find(ctx.params.id), info = await library.info(item);
    const number = name => ctx.query.get(name) === null ? null : Number(ctx.query.get(name));
    const offset = number('t') ?? 0, audio = number('audio'), burn = number('burn'), delay = Math.max(-60, Math.min(60, number('delay') ?? 0)), audioDelay = Math.max(-10, Math.min(10, number('adelay') || 0)), preload = ctx.query.get('preload') === '1';
    if (!Number.isFinite(offset) || offset < 0 || (info.duration && offset >= info.duration)) throw new HttpError(400, 'Bad start time.');
    if (audio !== null && !info.audio.some(t => t.index === audio)) throw new HttpError(400, 'Unknown audio track.');
    if (burn !== null && !info.subtitles.some(t => t.index === burn && t.bitmap)) throw new HttpError(400, 'Unknown image subtitle track.');
    const channels = ctx.query.get('channels') === '6' ? 6 : 2;
    const quality = qualityOf(ctx.query);
    source(ctx, item, session, preload, describePlayback(info, { offset, audio, burn, quality, channels, audioDelay }).mode);
    watchSending(ctx, session, preload);
    await transcode(ctx.req, ctx.res, { session, file: item.path, info, offset, audio, burn, delay: Number.isFinite(delay) ? delay : 0, audioDelay, preload, channels, quality });
  });

  // A still frame, used for seek previews and thumbnails.
  router.add('GET', '/api/items/:id/frame', async ctx => {
    const item = find(ctx.params.id), t = Number(ctx.query.get('t') || 0), width = Number(ctx.query.get('w')) || 320;
    if (!Number.isFinite(t) || t < 0) throw new HttpError(400, 'Bad time.');
    let jpeg; try { jpeg = await frames(item, t, width); } catch { throw new HttpError(404, 'No preview for that moment.'); }
    await sendBytes(ctx.req, ctx.res, jpeg, 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' });
  });

  // Subtitle text for the player: e<stream index> is embedded in the file, u<id> was uploaded by a viewer or found online by this account, f<id> is a file next to the video, named by a hash of its file name.
  router.add('GET', '/api/items/:id/subtitles/:key', async ctx => {
    const item = find(ctx.params.id), key = ctx.params.key;
    let vtt;
    if (/^u\d+$/.test(key)) {
      const row = subtitleRow(Number(key.slice(1)), ctx.user);
      if (!row || row.item_id !== item.id) throw new HttpError(404, 'Subtitles not found.');
      vtt = row.vtt;
    } else if (/^f\d+$/.test(key)) {
      const file = (await sidecarFiles(item).catch(() => [])).find(f => f.id === Number(key.slice(1)));
      if (!file) throw new HttpError(404, 'Subtitles not found.');
      try { vtt = await sidecarVtt(file, normalize(file.language)); }
      catch (error) { throw error instanceof HttpError ? error : new HttpError(422, 'That subtitle file could not be read.'); }
    } else if (/^e\d+$/.test(key)) {
      const index = Number(key.slice(1)), info = await library.info(item);
      if (!info.subtitles.some(t => t.index === index && t.text)) throw new HttpError(404, 'That track is not a text subtitle.');
      try { vtt = await embedded(item, index); } catch { throw new HttpError(502, 'Could not read the subtitles inside this file.'); }
    } else throw new HttpError(404, 'Subtitles not found.');
    ctx.res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, no-cache' }).end(vtt);
  });

  // Every signed-in account may add subtitles; the file body is the raw subtitle file, labelled through the query string.
  router.add('POST', '/api/items/:id/subtitles', async ctx => {
    const item = find(ctx.params.id), meta = label(ctx);
    const queued = ctx.query.get('queued') === '1';
    if (!queued && limited(item, ctx.user)) throw overLimit();
    const body = await readBody(ctx.req, MAX_UPLOAD + 1024);
    const vtt = await toVtt(body, { filename: ctx.query.get('filename'), language: meta.language, charset: ctx.query.get('charset') });
    return saveSubtitle(item, meta, ctx.user, vtt, { deduplicate: queued });
  });

  const own = (ctx) => {
    const row = subtitleRow(Number(ctx.params.id), ctx.user);
    if (!row) throw new HttpError(404, 'Subtitles not found.');
    if (row.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'Only the person who added these subtitles, or the head account, can change them.');
    return row;
  };
  // The subtitle files this person added (everyone's, for the head account) and the ones they found online, for the profile page.
  router.add('GET', '/api/me/subtitles', ctx => ({ subtitles: db.prepare(`SELECT s.id, s.name, s.language, s.kind, s.created AS created, i.group_title AS groupTitle, i.title, i.kind AS itemKind, i.season, i.episode, u.username AS addedBy
    FROM subtitles s JOIN items i ON i.id = s.item_id LEFT JOIN users u ON u.id = s.user_id WHERE :role = 'admin' OR s.user_id = :user
    UNION ALL SELECT f.id, f.name, f.language, f.kind, f.created, i.group_title, i.title, i.kind, i.season, i.episode, u.username
    FROM found_subtitles f JOIN items i ON i.id = f.item_id JOIN users u ON u.id = f.user_id WHERE f.user_id = :user ORDER BY created DESC LIMIT 500`)
    .all({ role: ctx.user.role, user: ctx.user.id }).map(row => row.id > FOUND_IDS ? { ...row, found: true } : row) }));

  router.add('PATCH', '/api/subtitles/:id', async ctx => {
    const row = own(ctx), body = await readJson(ctx.req);
    const name = body.name === undefined ? row.name : String(body.name).trim().replace(/\s+/g, ' ');
    const language = body.language === undefined ? row.language : normalize(body.language);
    const kind = body.kind === undefined ? row.kind : body.kind;
    if (!name || name.length > 60) throw new HttpError(400, 'Give the subtitles a name (up to 60 characters).');
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Kind must be full, forced or sdh.');
    (row.id > FOUND_IDS ? q.updateFound : q.update).run(name, language, kind, row.id);
  });
  router.add('DELETE', '/api/subtitles/:id', ctx => { const { id } = own(ctx); (id > FOUND_IDS ? q.removeFound : q.remove).run(id); });
}
module.exports = { register };
