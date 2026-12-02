const { HttpError } = require('./http');

const cacheAge = 6 * 60 * 60_000;

function createSuggestionCache(db, userState, generate, {
  clock = Date.now, debounceMs = 30_000, maxAgeMs = cacheAge, sweepMs = 1000, available = (_user, result) => result
} = {}) {
  const q = {
    get: db.prepare('SELECT result, generated_at, state_revision, due_at, version FROM watch_suggestions WHERE user_id = ?'),
    init: db.prepare('INSERT OR IGNORE INTO watch_suggestions (user_id) VALUES (?)'),
    invalidate: db.prepare(`INSERT INTO watch_suggestions (user_id, due_at, version) VALUES (?, ?, 1)
      ON CONFLICT(user_id) DO UPDATE SET due_at = excluded.due_at, version = version + 1,
      result = CASE WHEN ? THEN NULL ELSE result END, generated_at = CASE WHEN ? THEN NULL ELSE generated_at END`),
    save: db.prepare(`UPDATE watch_suggestions SET result = ?, generated_at = ?, state_revision = ?, due_at = NULL
      WHERE user_id = ? AND version = ?`),
    defer: db.prepare('UPDATE watch_suggestions SET due_at = ? WHERE user_id = ? AND version = ?'),
    ready: db.prepare(`SELECT u.id, u.account_key AS accountKey, u.role FROM watch_suggestions w
      JOIN users u ON u.id = w.user_id WHERE w.due_at <= ? OR (w.due_at IS NULL AND w.generated_at <= ?)
      ORDER BY COALESCE(w.due_at, w.generated_at), w.user_id`)
  };
  const inFlight = new Map();
  let closed = false, timer;

  function invalidate(userId, { discard = false } = {}) {
    if (!closed) q.invalidate.run(userId, clock() + debounceMs, Number(discard), Number(discard));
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
  function run(user, excluded, priority) {
    const key = user.accountKey, previous = inFlight.get(key);
    if (previous?.priority === 'live' || (priority === 'background' && previous)) return previous.task;
    previous?.controller.abort();
    const controller = new AbortController();
    const job = { controller, priority };
    inFlight.set(key, job);
    job.task = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted();
      const stateRevision = revision(user);
      if (stateRevision === undefined) throw new HttpError(409, 'The signed-in account changed. Open Matro again.', 'account-changed');
      q.init.run(user.id);
      const { version } = q.get.get(user.id);
      try {
        const result = await generate(user, excluded, priority, controller.signal);
        controller.signal.throwIfAborted();
        const generatedAt = clock();
        if (revision(user) !== undefined && inFlight.get(key) === job) {
          q.save.run(JSON.stringify(result), generatedAt, stateRevision, user.id, version);
        }
        return { result, generatedAt };
      } catch (error) {
        if (priority === 'background' && !controller.signal.aborted && revision(user) !== undefined) {
          q.defer.run(clock() + debounceMs, user.id, version);
        }
        throw error;
      }
    }).finally(() => { if (inFlight.get(key) === job) inFlight.delete(key); });
    return job.task;
  }
  async function get(user, excluded, another) {
    const currentRevision = revision(user);
    if (currentRevision === undefined) throw new HttpError(409, 'The signed-in account changed. Open Matro again.', 'account-changed');
    const exclude = new Set(excluded), stored = q.get.get(user.id);
    if (!another && stored?.result) {
      const cached = JSON.parse(stored.result), result = available(user, cached);
      const trimmed = result.picks.length !== cached.picks.length || result.discover.length !== cached.discover.length;
      if (stored.due_at === null && (stored.state_revision !== currentRevision || trimmed)) invalidate(user.id);
      return present(result, exclude, true, stored.generated_at, user);
    }
    const { result, generatedAt } = await run(user, exclude, 'live');
    return present(result, exclude, false, generatedAt, user);
  }
  function sweep() {
    if (closed) return;
    const now = clock();
    for (const user of q.ready.all(now, now - maxAgeMs)) {
      if (inFlight.has(user.accountKey)) continue;
      void run(user, new Set(), 'background').catch(() => { /* Keep the last result and try again later. */ });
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
  return { get, invalidate, start, close };
}

module.exports = { createSuggestionCache };
