const { HttpError } = require('./http');

const cacheAge = 6 * 60 * 60_000;
const idleAge = 14 * 24 * 60 * 60_000;
const maxBackgroundJobs = 1;
const maxRetryMs = 30 * 60_000;
const visitMs = 30 * 60_000;
const maxStock = 3;
const keysOf = sets => sets.flatMap(({ picks, discover }) => [...picks, ...discover].map(pick => pick.key));

function createSuggestionCache(db, userState, generate, {
  clock = Date.now, debounceMs = 30_000, maxAgeMs = cacheAge, sweepMs = 1000, available = (_user, result) => result
} = {}) {
  const q = {
    get: db.prepare('SELECT result, generated_at, state_revision, due_at, version FROM watch_suggestions WHERE user_id = ?'),
    // Due at once while there is nothing to show, so sets are prepared even if this request is abandoned.
    requested: db.prepare(`INSERT INTO watch_suggestions (user_id, last_requested_at, due_at) VALUES (?1, ?2, ?2)
      ON CONFLICT(user_id) DO UPDATE SET last_requested_at = excluded.last_requested_at,
        due_at = CASE WHEN result IS NULL THEN COALESCE(due_at, excluded.due_at) ELSE due_at END`),
    invalidate: db.prepare(`UPDATE watch_suggestions SET due_at = ?, version = version + 1,
      result = CASE WHEN ? THEN NULL ELSE result END, generated_at = CASE WHEN ? THEN NULL ELSE generated_at END
      WHERE user_id = ?`),
    invalidateAll: db.prepare('UPDATE watch_suggestions SET due_at = ?, version = version + 1 WHERE last_requested_at >= ?'),
    show: db.prepare('UPDATE watch_suggestions SET result = ?, due_at = COALESCE(due_at, ?) WHERE user_id = ?'),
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
  // The result column holds the set shown last, with the titles of this visit, and around it the stock of sets nobody saw yet:
  // { source, picks, discover, generatedAt, shownAt, shown: [key], stock: [{ source, picks, discover, generatedAt, version, degraded }] }.
  // Rows from before the stock have only the first three, and a version from before it still reads those.
  function read(userId) {
    const row = q.get.get(userId), now = clock();
    let last = null;
    try { if (row?.result) last = JSON.parse(row.result); } catch { /* A damaged row counts as empty, and the next run writes it again. */ }
    const visiting = last?.shownAt !== undefined && now - last.shownAt < visitMs;
    const current = set => set.version === row.version && now - set.generatedAt < maxAgeMs;
    return { ...row, now, last, visiting, seen: visiting ? last.shown : [], stock: last?.stock ?? [], current, fresh: set => current(set) && !set.degraded };
  }
  const setOf = ({ source, picks, discover, generatedAt }) => ({ source, picks, discover, generatedAt });
  const shownSet = (set, seen, stock, now) => ({ ...setOf(set), shownAt: now, shown: [...new Set([...seen, ...keysOf([set])])], stock });
  function present({ source, picks, discover }, excluded, cached, generatedAt, user) {
    const allowed = pick => !excluded.has(pick.key);
    return {
      source, picks: picks.filter(allowed), discover: discover.filter(allowed),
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
  // A set for the stock avoids what this visit has shown and the other fresh sets. Stale sets are not avoided, or a refresh would
  // leave out the best titles; degraded ones are while there is room, or an outage would fill the stock with one set three times.
  async function restock(user, signal) {
    const { seen, stock, current, fresh } = read(user.id), avoid = new Set([...seen, ...keysOf(stock.filter(fresh))]);
    const degraded = stock.length < maxStock ? keysOf(stock.filter(set => current(set) && set.degraded)) : [];
    const made = await generate(user, new Set([...avoid, ...degraded]), 'background', signal);
    return degraded.length && !made.result.picks.length ? generate(user, avoid, 'background', signal) : made;
  }
  function save(user, { result, retry }, { now, version, stateRevision, live, excluded }) {
    const row = read(user.id), { last, seen, fresh } = row, keys = keysOf([result]);
    // A live run that excluded titles and found nothing says nothing about the library: what is prepared stays.
    if (row.version !== version || live && excluded.size && !keys.length) return;
    const made = { ...result, generatedAt: now, version, degraded: retry };
    // Suggestions from outside the library alone are not worth preparing: an opening would show them instead of the user's own titles.
    const exhausted = live ? !keys.length && !retry : !result.picks.length;
    let { stock } = row;
    // Nothing else to suggest: a stale set can only repeat what the fresh ones or this visit have.
    if (exhausted) stock = stock.filter(fresh);
    // A set used up while this one was made may share titles with it; then the next run makes another.
    else if (!live && !keys.some(key => seen.includes(key))) {
      if (retry) stock = stock.filter(set => !set.degraded || !keysOf([set]).some(key => keys.includes(key)));
      stock = [...stock, made];
      // Over the limit a good set replaces a stale or degraded one. A degraded set replaces only another degraded one, or goes itself.
      if (stock.length > maxStock) stock.splice(stock.findIndex(set => set.degraded || !retry && !fresh(set)), 1);
    }
    // A refresh that keeps coming back degraded waits twice as long each time, up to half an hour.
    const misses = retry ? failures.get(user.id) ?? 0 : 0;
    if (retry) failures.set(user.id, misses + 1); else failures.delete(user.id);
    const full = exhausted || stock.filter(fresh).length >= maxStock;
    // No title excluded is a first visit or "Start over", so what was seen before no longer counts.
    const next = live ? shownSet(made, excluded.size ? seen : [], stock, now) : { ...(last ?? setOf(made)), stock };
    const oldest = exhausted || !stock.length ? now : Math.min(...stock.map(set => set.generatedAt));
    const due = full ? null : retry ? now + Math.min(debounceMs * 2 ** misses, maxRetryMs) : now;
    q.save.run(JSON.stringify(next), oldest, stateRevision, due, user.id, version);
  }
  function run(user, excluded, priority, signal) {
    const key = user.accountKey, previous = inFlight.get(key);
    const excludeKey = JSON.stringify([...excluded].sort());
    if (previous && (priority === 'background' || previous.priority === 'live' && previous.excludeKey === excludeKey && !previous.controller.signal.aborted)) {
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
        const made = priority === 'live' ? await generate(user, excluded, priority, controller.signal) : await restock(user, controller.signal);
        controller.signal.throwIfAborted();
        const generatedAt = clock();
        if (revision(user) !== undefined && inFlight.get(key) === job) save(user, made, { now: generatedAt, version, stateRevision, live: priority === 'live', excluded });
        return { result: made.result, generatedAt };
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
    const exclude = new Set(excluded), row = read(user.id), { now, last, stock } = row;
    // What is left of a set once finished, missing and excluded titles are out. Suggestions from outside the library alone are an
    // answer only when the set never had anything else.
    const usable = set => {
      const left = available(user, set), picks = left.picks.filter(pick => !exclude.has(pick.key)), discover = left.discover.filter(pick => !exclude.has(pick.key));
      if (!picks.length && (set.picks.length || !discover.length)) return [];
      return [{ set, picks, discover, trimmed: left.picks.length < set.picks.length || left.discover.length < set.discover.length }];
    };
    const again = last && !another ? usable(last)[0] : undefined;
    // After the visit a set without own titles is not repeated if others were seen before it: those can be suggested again now.
    const repeat = again && (again.picks.length || !(last.shown?.length > keysOf([last]).length)) ? again : undefined;
    const chosen = row.visiting && again
      || stock.flatMap(usable).sort((a, b) => b.picks.length - a.picks.length || row.fresh(b.set) - row.fresh(a.set))[0] || repeat;
    if (chosen) {
      const { set, picks, discover, trimmed } = chosen, startOver = another && !exclude.size;
      // Watching a little of what was just suggested is no reason to make the whole stock again.
      const changed = row.state_revision !== currentRevision && !(row.visiting && set === last);
      if (row.due_at === null && (changed || trimmed)) invalidate(user.id);
      const shown = shownSet({ source: set.source, picks, discover, generatedAt: set.generatedAt ?? row.generated_at }, startOver ? [] : row.seen, stock.filter(other => other !== set), now);
      // A used set needs a replacement. So does a row from before the stock, and a stock that ran dry on titles of a visit now over.
      q.show.run(JSON.stringify(shown), set !== last || shown.shown.length !== last.shown?.length ? now : null, user.id);
      return present(shown, exclude, true, shown.generatedAt, user);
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
