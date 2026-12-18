const { randomUUID } = require('node:crypto');
const { keyFor } = require('../desktop/metadata.cjs');
const { matchedTitleKey, parseTitleKey } = require('./title-catalog');
const { ratingScores } = require('./ratings');

const retryInterval = 30_000;
const pullInterval = 15 * 60_000;
const unknownMaxAge = 30 * 24 * 60 * 60_000;
const unknownLimit = 500;
const watchDedupeMs = 60_000;
const watchBatchSize = 100;
const earliestWatch = Date.UTC(1900, 0, 1);
const validWatchTime = (at, now) => Number.isFinite(at) && at >= earliestWatch && at <= now + 86_400_000;
const validEpisode = (season, episode) => Number.isInteger(season) && season >= 0 && season <= 999
  && Number.isInteger(episode) && episode >= 1 && episode <= 99999;

function validWatch(event, now) {
  const { event_id: id, tmdb_id: tmdbId, type, watched_at: at, season, episode } = event || {};
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && Number.isInteger(tmdbId)
    && Boolean(parseTitleKey(`${type}:${tmdbId}`)) && validWatchTime(Date.parse(at), now)
    && (type === 'tv' ? validEpisode(season, episode) : season == null && episode == null);
}

function createOutbox(db, catalog, rpc, currentLink, clock) {
  const q = {
    insert: db.prepare(`INSERT INTO mnemo_outbox (id, user_id, kind, payload, state, attempts, next_at)
      VALUES (?, ?, ?, ?, 'pending', 0, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, state = 'pending', attempts = 0, next_at = excluded.next_at, unknown_since = NULL`),
    due: db.prepare(`SELECT id, kind, payload, state, attempts, unknown_since
      FROM mnemo_outbox WHERE user_id = ? AND next_at <= ? AND (state = 'pending' OR ? = 1)
      ORDER BY next_at, rowid LIMIT ?`),
    pendingUsers: db.prepare(`SELECT DISTINCT o.user_id FROM mnemo_outbox o JOIN mnemo_links l ON l.user_id = o.user_id
      WHERE l.token IS NOT NULL AND o.state = 'pending' AND o.next_at <= ?`),
    remove: db.prepare('DELETE FROM mnemo_outbox WHERE id = ? AND payload = ?'),
    retry: db.prepare('UPDATE mnemo_outbox SET state = ?, attempts = attempts + 1, next_at = ?, unknown_since = ? WHERE id = ? AND payload = ?'),
    recentlyWatched: db.prepare(`INSERT INTO mnemo_recent_watches (user_id, item_id, recorded_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id, item_id) DO UPDATE SET recorded_at = excluded.recorded_at WHERE recorded_at <= ?`),
    pruneWatches: db.prepare('DELETE FROM mnemo_recent_watches WHERE recorded_at <= ?'),
    clearWatches: db.prepare('DELETE FROM mnemo_recent_watches WHERE user_id = ?'),
    expireUnknown: db.prepare("DELETE FROM mnemo_outbox WHERE state = 'unknown' AND unknown_since <= ?"),
    capUnknown: db.prepare(`DELETE FROM mnemo_outbox WHERE id IN (SELECT id FROM mnemo_outbox
      WHERE user_id = ? AND state = 'unknown' ORDER BY unknown_since DESC, rowid DESC LIMIT -1 OFFSET ?)`),
    ratingKeys: db.prepare("SELECT id FROM mnemo_outbox WHERE user_id = ? AND kind = 'rating'"),
    clear: db.prepare('DELETE FROM mnemo_outbox WHERE user_id = ?')
  };
  const active = new Map();
  function recordWatch(userId, item, at, metadata) {
    const key = matchedTitleKey(item, metadata), now = clock();
    if (!key || !validWatchTime(at, now)) return false;
    const { type, tmdbId } = parseTitleKey(key);
    const season = item.season ?? 1, episode = item.episode;
    if (type === 'tv' && (season === 0 || !validEpisode(season, episode))) return false;
    if (!q.recentlyWatched.run(userId, item.id, now, now - watchDedupeMs).changes) return false;
    const id = randomUUID();
    // title and year let Mnemo add a title the user does not have yet, then log the watch on it.
    const { title, year } = metadata[keyFor(item)] || {};
    const payload = { event_id: id, tmdb_id: tmdbId, type, watched_at: new Date(at).toISOString(),
      ...(typeof title === 'string' && title ? { title: title.slice(0, 300) } : {}),
      ...(/^\d{4}$/.test(year) ? { year: Number(year) } : {}),
      ...(type === 'tv' ? { season, episode } : {}) };
    q.insert.run(id, userId, 'watch', JSON.stringify(payload), now);
    return true;
  }
  function recordRating(userId, key, scores, updated) {
    const { type, tmdbId, season, titleKey } = parseTitleKey(key);
    if (!catalog.read().matches.has(titleKey)) return false;
    const payload = { p_tmdb_id: tmdbId, p_type: type, p_season: season, p_ratings: scores, p_rated_at: new Date(updated).toISOString() };
    q.insert.run(`rating:${userId}:${key}`, userId, 'rating', JSON.stringify(payload), clock());
    return true;
  }
  function retry(row, state = row.state) {
    const now = clock(), unknown = state === 'unknown';
    const next = unknown ? (row.state === 'unknown' ? (Math.floor(now / pullInterval) + 1) * pullInterval : now)
      : now + Math.min(pullInterval, retryInterval * 2 ** row.attempts);
    q.retry.run(state, next, unknown ? row.unknown_since ?? now : null, row.id, row.payload);
  }
  function finish(row, status) {
    if (status === 'unknown') retry(row, 'unknown');
    else if (['applied', 'duplicate', 'stale'].includes(status)) q.remove.run(row.id, row.payload);
    else retry(row);
  }
  async function pushWatches(userId, token, batch) {
    if (!currentLink(userId, token)) return;
    try {
      const result = await rpc('link_push_watch', { p_token: token, p_events: batch.map(entry => entry.event) });
      if (!currentLink(userId, token)) return;
      const statuses = new Map(['applied', 'duplicate', 'unknown'].flatMap(status => (result?.[status] || []).map(id => [id, status])));
      for (const { row } of batch) finish(row, statuses.get(row.id));
    } catch (error) {
      if (!currentLink(userId, token)) return;
      if (error.code !== 'invalid_input') {
        for (const { row } of batch) retry(row);
        throw error;
      }
      if (batch.length === 1) {
        const { row } = batch[0];
        q.remove.run(row.id, row.payload);
        return;
      }
      // Mnemo rejects the entire batch. Split it to retain the valid events.
      const middle = Math.floor(batch.length / 2);
      await pushWatches(userId, token, batch.slice(0, middle));
      await pushWatches(userId, token, batch.slice(middle));
    }
  }
  async function drain(userId, token, run) {
    while (run.requested) {
      run.requested = false;
      if (!currentLink(userId, token)) return;
      const now = clock();
      q.expireUnknown.run(now - unknownMaxAge);
      const rows = q.due.all(userId, now, Number(run.unknown), run.unknown ? -1 : 100);
      run.unknown = false;
      const watches = [];
      for (const row of rows.filter(row => row.kind === 'watch')) {
        let event;
        try { event = JSON.parse(row.payload); } catch { /* Discard an unreadable event. */ }
        if (validWatch(event, now) && event.event_id === row.id) watches.push({ row, event });
        else q.remove.run(row.id, row.payload);
      }
      for (let i = 0; i < watches.length; i += watchBatchSize) {
        await pushWatches(userId, token, watches.slice(i, i + watchBatchSize));
        if (currentLink(userId, token)) q.capUnknown.run(userId, unknownLimit);
      }
      for (const row of rows.filter(row => row.kind === 'rating')) {
        if (!currentLink(userId, token)) return;
        try {
          const { p_value, p_ratings, ...args } = JSON.parse(row.payload);
          const result = await rpc('link_push_rating', { p_token: token, ...args, p_ratings: p_ratings ?? ratingScores(p_value) });
          if (currentLink(userId, token)) {
            finish(row, result?.status);
            if (result?.status === 'unknown') q.capUnknown.run(userId, unknownLimit);
          }
        } catch (error) {
          if (!currentLink(userId, token)) return;
          if (error.code === 'invalid_input' || error instanceof SyntaxError) {
            q.remove.run(row.id, row.payload);
            continue;
          }
          retry(row);
          throw error;
        }
      }
    }
  }
  function flush(userId, token, unknown = false) {
    let run = active.get(token);
    if (!run) {
      run = { requested: true, unknown };
      active.set(token, run);
      run.task = Promise.resolve().then(() => drain(userId, token, run)).finally(() => active.delete(token));
    } else {
      run.requested = true;
      run.unknown ||= unknown;
    }
    return run.task;
  }
  return {
    recordWatch, recordRating, flush,
    pendingUsers: () => q.pendingUsers.all(clock()),
    pendingRatings: userId => q.ratingKeys.all(userId).map(({ id }) => id.slice(`rating:${userId}:`.length)),
    prune() {
      q.expireUnknown.run(clock() - unknownMaxAge);
      q.pruneWatches.run(clock() - watchDedupeMs);
    },
    clear(userId) { q.clear.run(userId); q.clearWatches.run(userId); }
  };
}

module.exports = { createOutbox, pullInterval, retryInterval };
