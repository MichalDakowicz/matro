const { HttpError } = require('./http');

const cacheAge = 6 * 60 * 60_000;
const idleAge = 14 * 24 * 60 * 60_000;
const maxBackgroundJobs = 1;
const maxRetryMs = 30 * 60_000;

function createSuggestionCache(db, userState, generate, {
  clock = Date.now, debounceMs = 30_000, maxAgeMs = cacheAge, sweepMs = 1000, available = (_user, result) => result
} = {}) {
  const q = {
    get: db.prepare('SELECT result, generated_at, state_revision, due_at, version FROM watch_suggestions WHERE user_id = ?'),
    requested: db.prepare(`INSERT INTO watch_suggestions (user_id, last_requested_at) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET last_requested_at = excluded.last_requested_at`),
    invalidate: db.prepare(`UPDATE watch_suggestions SET due_at = ?, version = version + 1,
      result = CASE WHEN ? THEN NULL ELSE result END, generated_at = CASE WHEN ? THEN NULL ELSE generated_at END
      WHERE user_id = ?`),
    invalidateAll: db.prepare('UPDATE watch_suggestions SET due_at = ?, version = version + 1 WHERE last_requested_at >= ?'),
    save: db.prepare(`UPDATE watch_suggestions SET result = ?, generated_at = ?, state_revision = ?, due_at = ?
      WHERE user_id = ? AND version = ?`),
    defer: db.prepare('UPDATE watch_suggestions SET due_at = ? WHERE user_id = ? AND version = ?'),
    ready: db.prepare(`SELECT u.id, u.account_key AS accountKey, u.role FROM watch_suggestions w
      JOIN users u ON u.id = w.user_id WHERE w.last_requested_at >= ?
        AND (w.due_at <= ? OR (w.due_at IS NULL AND w.generated_at <= ?))
      ORDER BY COALESCE(w.due_at, w.generated_at), w.user_id`)
  };
  const inFlight = new Map(), failures = new Map();
  let closed = false, timer, backgroundJobs = 0;

  function invalidate(userId, { discard = false } = {}) {
    if (closed) return;
    failures.delete(userId);
    q.invalidate.run(clock() + debounceMs, Number(discard), Number(discard), userId);
  }
  function invalidateAll() {
    if (closed) return;
    failures.clear();
    q.invalidateAll.run(clock() + debounceMs, clock() - idleAge);
  }
  function revision(user) {
    if (closed) return undefined;
    return userState.revision(user.id, user.accountKey);
  }
  function present(result, excluded, cached, generatedAt, user) {
    const allowed = pick => !excluded.has(pick.key);
    return {
      ...result, picks: result.picks.filter(allowed), discover: result.discover.filter(allowed),
      cached, generatedAt: new Date(generatedAt).toISOString(),
      canSearchDownloads: user.role === 'admin', canRequest: user.role === 'viewer'
    };
  }
  // A live job belongs to the requests waiting on it; when the last one goes away the job is abandoned and never saves.
  function follow(job, signal) {
    if (!signal) return;
    job.waiters++;
    const leave = () => { if (--job.waiters === 0) job.controller.abort(new HttpError(499, 'The request was cancelled.', 'suggestions-cancelled')); };
    if (signal.aborted) leave(); else signal.addEventListener('abort', leave, { once: true });
  }
  function run(user, excluded, priority, signal) {
    const key = user.accountKey, previous = inFlight.get(key);
    const excludeKey = JSON.stringify([...excluded].sort());
    if (previous && (priority === 'background' || previous.priority === 'live' && previous.excludeKey === excludeKey)) {
      if (priority === 'live') follow(previous, signal);
      return previous.task;
    }
    previous?.controller.abort(new HttpError(409, 'A newer request replaced these watch suggestions.', 'suggestions-superseded'));
    const controller = new AbortController();
    const job = { controller, priority, excludeKey, waiters: 0 };
    // The model answers one at a time, and nobody waits for a background job: it gives way to a live one of any user and stays due.
    for (const other of inFlight.values()) {
      if (other.priority === priority) continue;
      (priority === 'live' ? other : job).controller.abort(new HttpError(409, 'A live request came first.', 'suggestions-superseded'));
    }
    inFlight.set(key, job);
    if (priority === 'live') follow(job, signal);
    if (priority === 'background') backgroundJobs++;
    job.task = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted();
      const stateRevision = revision(user);
      if (stateRevision === undefined) throw new HttpError(409, 'The signed-in account changed. Open Matro again.', 'account-changed');
      const { version } = q.get.get(user.id);
      try {
        const { result, retry } = await generate(user, excluded, priority, controller.signal);
        controller.signal.throwIfAborted();
        const generatedAt = clock();
        // A refresh that excluded titles and found nothing says nothing about the library: the usable cache stays.
        const emptied = excluded.size > 0 && !result.picks.length && !result.discover.length;
        if (revision(user) !== undefined && inFlight.get(key) === job && !emptied) {
          // A refresh that keeps coming back degraded waits twice as long each time, up to half an hour.
          const misses = retry ? failures.get(user.id) ?? 0 : 0;
          if (retry) failures.set(user.id, misses + 1); else failures.delete(user.id);
          q.save.run(JSON.stringify(result), generatedAt, stateRevision, retry ? generatedAt + Math.min(debounceMs * 2 ** misses, maxRetryMs) : null, user.id, version);
        }
        return { result, generatedAt };
      } catch (error) {
        if (priority === 'background' && !controller.signal.aborted && revision(user) !== undefined) {
          q.defer.run(clock() + debounceMs, user.id, version);
        }
        throw error;
      }
    }).finally(() => {
      if (priority === 'background') backgroundJobs--;
      if (inFlight.get(key) === job) inFlight.delete(key);
    });
    return job.task;
  }
  async function get(user, excluded, another, signal) {
    const currentRevision = revision(user);
    if (currentRevision === undefined) throw new HttpError(409, 'The signed-in account changed. Open Matro again.', 'account-changed');
    q.requested.run(user.id, clock());
    const exclude = new Set(excluded), stored = q.get.get(user.id);
    if (!another && stored?.result) {
      const cached = JSON.parse(stored.result), result = available(user, cached);
      const trimmed = result.picks.length !== cached.picks.length || result.discover.length !== cached.discover.length;
      if (stored.due_at === null && (stored.state_revision !== currentRevision || trimmed)) invalidate(user.id);
      return present(result, exclude, true, stored.generated_at, user);
    }
    const { result, generatedAt } = await run(user, exclude, 'live', signal);
    return present(result, exclude, false, generatedAt, user);
  }
  function sweep() {
    if (closed || backgroundJobs >= maxBackgroundJobs) return;
    const now = clock();
    for (const user of q.ready.all(now - idleAge, now, now - maxAgeMs)) {
      if (inFlight.has(user.accountKey)) continue;
      void run(user, new Set(), 'background').catch(() => { /* Keep the last result and try again later. */ });
      if (backgroundJobs >= maxBackgroundJobs) break;
    }
  }
  function start() {
    sweep();
    timer = setInterval(sweep, sweepMs).unref();
  }
  function close() {
    closed = true;
    clearInterval(timer);
    for (const { controller } of inFlight.values()) controller.abort();
  }
  return { get, invalidate, invalidateAll, start, close };
}

module.exports = { createSuggestionCache };
