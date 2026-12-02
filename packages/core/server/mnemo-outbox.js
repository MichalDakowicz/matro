const { randomUUID } = require('node:crypto');
const { matchedTitleKey, parseTitleKey } = require('./title-catalog');

const retryInterval = 30_000;
const watchBatchSize = 100;
const earliestWatch = Date.UTC(1900, 0, 1);
const validWatchTime = at => Number.isFinite(at) && at >= earliestWatch && at <= Date.now() + 86_400_000;
const validEpisode = (season, episode) => Number.isInteger(season) && season >= 0 && season <= 9999
  && Number.isInteger(episode) && episode >= 1 && episode <= 99999;

function validWatch(event) {
  const { event_id: id, tmdb_id: tmdbId, type, watched_at: at, season, episode } = event || {};
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && Number.isInteger(tmdbId)
    && Boolean(parseTitleKey(`${type}:${tmdbId}`)) && validWatchTime(Date.parse(at))
    && (type === 'tv' ? validEpisode(season, episode) : season == null && episode == null);
}

function createOutbox(db, catalog, rpc, currentLink) {
  const q = {
    insert: db.prepare(`INSERT INTO mnemo_outbox (id, user_id, kind, payload, state, attempts, next_at)
      VALUES (?, ?, ?, ?, 'pending', 0, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, state = 'pending', attempts = 0, next_at = excluded.next_at`),
    due: db.prepare(`SELECT * FROM mnemo_outbox WHERE user_id = ? AND next_at <= ? AND (state = 'pending' OR ? = 1)
      ORDER BY next_at, rowid LIMIT ?`),
    pendingUsers: db.prepare(`SELECT DISTINCT o.user_id FROM mnemo_outbox o JOIN mnemo_links l ON l.user_id = o.user_id
      WHERE l.token IS NOT NULL AND o.state = 'pending' AND o.next_at <= ?`),
    remove: db.prepare('DELETE FROM mnemo_outbox WHERE id = ? AND payload = ?'),
    retry: db.prepare('UPDATE mnemo_outbox SET state = ?, attempts = attempts + 1, next_at = ? WHERE id = ? AND payload = ?'),
    clear: db.prepare('DELETE FROM mnemo_outbox WHERE user_id = ?')
  };
  const active = new Map();
  function recordWatch(userId, item, at, metadata) {
    const key = matchedTitleKey(item, metadata);
    if (!key || !validWatchTime(at)) return false;
    const { type, tmdbId } = parseTitleKey(key);
    const season = item.season ?? 1, episode = item.episode;
    if (type === 'tv' && (season === 0 || !validEpisode(season, episode))) return false;
    const id = randomUUID();
    const payload = { event_id: id, tmdb_id: tmdbId, type, watched_at: new Date(at).toISOString(),
      ...(type === 'tv' ? { season, episode } : {}) };
    q.insert.run(id, userId, 'watch', JSON.stringify(payload), Date.now());
    return true;
  }
  function recordRating(userId, key, value, updated) {
    const { type, tmdbId, season, titleKey } = parseTitleKey(key);
    if (!catalog.read().matches.has(titleKey)) return false;
    const payload = { p_tmdb_id: tmdbId, p_type: type, p_season: season, p_value: value, p_rated_at: new Date(updated).toISOString() };
    q.insert.run(`rating:${userId}:${key}`, userId, 'rating', JSON.stringify(payload), Date.now());
    return true;
  }
  function retry(row, state = row.state) {
    const delay = state === 'unknown' ? 0 : Math.min(15 * 60_000, retryInterval * 2 ** row.attempts);
    q.retry.run(state, Date.now() + delay, row.id, row.payload);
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
  async function drain(userId, run) {
    while (run.requested) {
      run.requested = false;
      const link = currentLink(userId);
      if (!link) return;
      const rows = q.due.all(userId, Date.now(), Number(run.unknown), run.unknown ? -1 : 100);
      run.unknown = false;
      const watches = [];
      for (const row of rows.filter(row => row.kind === 'watch')) {
        let event;
        try { event = JSON.parse(row.payload); } catch { /* Discard an unreadable event. */ }
        if (validWatch(event) && event.event_id === row.id) watches.push({ row, event });
        else q.remove.run(row.id, row.payload);
      }
      for (let i = 0; i < watches.length; i += watchBatchSize) await pushWatches(userId, link.token, watches.slice(i, i + watchBatchSize));
      for (const row of rows.filter(row => row.kind === 'rating')) {
        if (!currentLink(userId, link.token)) return;
        try {
          const result = await rpc('link_push_rating', { p_token: link.token, ...JSON.parse(row.payload) });
          if (currentLink(userId, link.token)) finish(row, result?.status);
        } catch (error) {
          if (!currentLink(userId, link.token)) return;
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
  function flush(userId, unknown = false) {
    let run = active.get(userId);
    if (!run) {
      run = { requested: true, unknown };
      active.set(userId, run);
      run.task = Promise.resolve().then(() => drain(userId, run)).finally(() => active.delete(userId));
    } else {
      run.requested = true;
      run.unknown ||= unknown;
    }
    return run.task;
  }
  return { recordWatch, recordRating, flush, pendingUsers: () => q.pendingUsers.all(Date.now()), clear: userId => q.clear.run(userId) };
}

module.exports = { createOutbox, retryInterval };
