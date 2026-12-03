const config = require('./config');
const { tx } = require('./db');
const { HttpError } = require('./http');
const { createOutbox, pullInterval, retryInterval } = require('./mnemo-outbox');
const { mergePulledRatings } = require('./ratings');
const { parseTitleKey } = require('./title-catalog');

const pollInterval = 2000;
const titlePullInterval = 60_000;
const fullPullInterval = 24 * 60 * 60_000;
const rpcErrors = new Set(['invalid_link', 'invalid_input', 'invalid_code', 'code_expired', 'scope_denied', 'not_authenticated', 'rate_limited', 'link_revoked']);

// A film's length, or a show's typical episode, in whole minutes from probed files (lower median, so
// a stray sample or a double episode does not move it); null when no file has a duration yet.
function titleMinutes(seconds) {
  const known = seconds.filter(value => value > 0).sort((a, b) => a - b);
  const minutes = known.length ? Math.round(known[Math.floor((known.length - 1) / 2)] / 60) : 0;
  return minutes >= 1 && minutes <= 1440 ? minutes : null;
}

function createMnemo(db, userState, catalog, tmdb, {
  url = config.mnemoUrl, anonKey = config.mnemoAnonKey, webUrl = config.mnemoWeb, fetchImpl = fetch, clock = Date.now, onChanged
} = {}) {
  const enabled = Boolean(url && anonKey);
  webUrl = config.webOrigin(webUrl);
  const q = {
    account: db.prepare('SELECT account_key FROM users WHERE id = ?'),
    link: db.prepare(`SELECT l.token, l.last_pull, l.pull_cursor, l.last_full_pull, l.display_name, u.account_key
      FROM mnemo_links l JOIN users u ON u.id = l.user_id WHERE l.user_id = ? AND l.token IS NOT NULL`),
    pending: db.prepare('SELECT pending_code, pending_secret, pending_expires, pending_polled_at FROM mnemo_links WHERE user_id = ? AND token IS NULL'),
    remote: db.prepare('SELECT remote_items FROM mnemo_links WHERE user_id = ? AND token = ?'),
    accounts: db.prepare('SELECT user_id FROM mnemo_links WHERE token IS NOT NULL'),
    start: db.prepare(`INSERT INTO mnemo_links (user_id, pending_code, pending_secret, pending_expires) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET pending_code = excluded.pending_code, pending_secret = excluded.pending_secret,
      pending_expires = excluded.pending_expires, pending_polled_at = NULL`),
    polled: db.prepare('UPDATE mnemo_links SET pending_polled_at = ? WHERE user_id = ?'),
    claim: db.prepare(`UPDATE mnemo_links SET token = ?, mnemo_user_id = ?, display_name = ?, linked_at = ?,
      pending_code = NULL, pending_secret = NULL, pending_expires = NULL, pending_polled_at = NULL WHERE user_id = ? AND pending_code = ?`),
    resetCursor: db.prepare('UPDATE mnemo_links SET pull_cursor = NULL WHERE user_id = ? AND token = ?'),
    pulled: db.prepare(`UPDATE mnemo_links SET pull_cursor = ?, last_pull = ?, remote_items = ?,
      last_full_pull = COALESCE(?, last_full_pull) WHERE user_id = ? AND token = ?`),
    remove: db.prepare('DELETE FROM mnemo_links WHERE user_id = ?'),
    durations: db.prepare('SELECT id, duration FROM active_items WHERE duration > 0')
  };
  const actions = new Map(), pulls = new Map(), publications = new Map(), published = new Map(), lastPullStarted = new Map();
  const lifetime = new AbortController();
  let closed = false, pullTimer, retryTimer;
  const linkOf = userId => closed ? undefined : q.link.get(userId);
  const accountKeyOf = userId => closed ? undefined : q.account.get(userId)?.account_key;
  const currentLink = (userId, token) => {
    if (!enabled) return null;
    const row = linkOf(userId);
    return row?.token && (token === undefined || row.token === token) ? row : null;
  };
  const outbox = createOutbox(db, catalog, rpc, currentLink, clock);
  const readRemote = (userId, token) => JSON.parse(q.remote.get(userId, token)?.remote_items ?? '{}');

  function clearLink(userId, accountKey, clearOutbox) {
    tx(db, () => {
      q.remove.run(userId);
      if (clearOutbox) {
        outbox.clear(userId);
        onChanged?.(userId, { discard: true });
      }
    });
    published.delete(accountKey);
    lastPullStarted.delete(accountKey);
  }
  async function rpc(name, payload) {
    let response, body;
    try {
      response = await fetchImpl(`${url.replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST', redirect: 'error',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(6000)]),
        body: JSON.stringify(payload)
      });
      body = await response.json();
    } catch { throw new HttpError(502, 'Could not reach Mnemo.'); }
    if (response.ok) return body;
    const code = rpcErrors.has(body?.message) ? body.message : undefined;
    if (code === 'invalid_link') throw new HttpError(409, 'This Mnemo link was revoked.', code);
    if (code === 'rate_limited' || response.status === 429) throw new HttpError(429, 'Mnemo is receiving too many requests. Try again shortly.', 'rate_limited');
    throw new HttpError(502, 'Mnemo could not complete the request.', code);
  }
  function invalidLink(userId, token, error) {
    const row = currentLink(userId, token);
    if (error.code === 'invalid_link' && row) clearLink(userId, row.account_key, true);
  }
  function action(userId, work, allowDisabled = false) {
    if (!enabled && !allowDisabled) throw new HttpError(503, 'Mnemo is not configured on this server.');
    const key = accountKeyOf(userId);
    const checkAccount = () => {
      if (!key || accountKeyOf(userId) !== key) throw new HttpError(409, 'The signed-in account changed. Open Matro again.', 'account-changed');
    };
    const task = (actions.get(key) || Promise.resolve()).catch(() => {}).then(() => {
      checkAccount();
      return work(key, checkAccount);
    });
    actions.set(key, task);
    return task.finally(() => { if (actions.get(key) === task) actions.delete(key); });
  }
  function status(userId) {
    const row = currentLink(userId);
    return { enabled, linked: Boolean(row), name: row?.display_name ?? null, lastSync: row?.last_pull ?? null, webUrl };
  }
  function startLink(user, serverUrl) {
    return action(user.id, async (_key, checkAccount) => {
      if (linkOf(user.id)) throw new HttpError(409, 'This account is already linked to Mnemo.');
      const existing = q.pending.get(user.id);
      let code = existing?.pending_code, expires = existing?.pending_expires;
      if (!code || expires <= clock()) {
        const result = await rpc('link_start', { p_app: 'matro', p_label: user.username, p_server_url: serverUrl });
        code = result?.code;
        expires = Date.parse(result?.expires_at);
        if (typeof code !== 'string' || typeof result.secret !== 'string' || !Number.isFinite(expires)) throw new HttpError(502, 'Mnemo returned an invalid link code.');
        checkAccount();
        q.start.run(user.id, code, result.secret, expires);
      }
      return { code, approveUrl: `${webUrl}/link?code=${encodeURIComponent(code)}`, expiresAt: new Date(expires).toISOString() };
    });
  }
  function poll(userId) {
    return action(userId, async (key, checkAccount) => {
      if (linkOf(userId)) return { status: 'linked', ...status(userId) };
      const row = q.pending.get(userId), now = clock();
      if (!row?.pending_code || row.pending_expires <= now) {
        if (row) clearLink(userId, key, false);
        return { status: 'expired' };
      }
      if (row.pending_polled_at !== null && now - row.pending_polled_at < pollInterval) {
        throw new HttpError(429, 'Wait at least two seconds between Mnemo link polls.', 'rate_limited');
      }
      q.polled.run(now, userId);
      let result;
      try { result = await rpc('link_claim', { p_code: row.pending_code, p_secret: row.pending_secret }); }
      catch (error) {
        if (error.code === 'code_expired') result = { status: 'expired' };
        else if (error.code === 'invalid_code') {
          checkAccount();
          clearLink(userId, key, false);
          throw new HttpError(409, 'Start a new Mnemo link.', error.code);
        } else throw error;
      }
      checkAccount();
      if (result?.status === 'expired') clearLink(userId, key, false);
      if (result?.status === 'pending' || result?.status === 'expired') return { status: result.status };
      if (result?.status !== 'linked' || typeof result.token !== 'string' || !result.token || typeof result.user_id !== 'string') {
        if (result?.status === 'linked') {
          clearLink(userId, key, false);
          throw new HttpError(409, 'The Mnemo code was already claimed. Start a new link.', 'mnemo-claim-lost');
        }
        throw new HttpError(502, 'Mnemo returned an invalid link.');
      }
      tx(db, () => {
        q.claim.run(result.token, result.user_id, typeof result.display_name === 'string' ? result.display_name : null, clock(), userId, row.pending_code);
        onChanged?.(userId, { discard: true });
      });
      void pull(userId);
      void publish(userId);
      void flush(userId);
      return { status: 'linked', ...status(userId) };
    });
  }
  async function revoke(token) {
    if (!token) return null;
    if (!enabled) return false;
    try { return (await rpc('link_revoke', { p_token: token }))?.ok === true; }
    catch (error) { return error.code === 'invalid_link'; }
  }
  function unlink(userId) {
    return action(userId, async key => {
      const row = linkOf(userId);
      clearLink(userId, key, Boolean(row));
      const local = status(userId);
      const remoteRevoked = await revoke(row?.token);
      return { ...local, remoteRevoked };
    }, true);
  }
  function deleteAccount(userId, remove) {
    return action(userId, async key => {
      const row = linkOf(userId);
      remove();
      published.delete(key);
      lastPullStarted.delete(key);
      return { ok: true, remoteRevoked: await revoke(row?.token) };
    }, true);
  }

  async function flush(userId, unknown = false, token) {
    const row = currentLink(userId, token);
    if (!row) return;
    try { await outbox.flush(userId, row.token, unknown); }
    catch (error) { invalidLink(userId, row.token, error); }
  }
  async function pullOnce(userId, row, periodic) {
    try {
      const blocked = new Set(outbox.pendingRatings(userId));
      const fullDue = periodic && (row.last_full_pull === null || clock() - row.last_full_pull >= fullPullInterval);
      let cursor = fullDue ? null : row.pull_cursor;
      const request = () => rpc('link_pull', { p_token: row.token, p_cursor: cursor });
      let result;
      try { result = await request(); }
      catch (error) {
        if (error.code !== 'invalid_input' || cursor === null) throw error;
        if (!currentLink(userId, row.token)) return false;
        q.resetCursor.run(userId, row.token);
        cursor = null;
        result = await request();
      }
      if (!currentLink(userId, row.token) || typeof result?.cursor !== 'string' || !result.cursor || !Array.isArray(result.items)) return false;
      await tmdb.loaded;
      if (!currentLink(userId, row.token)) return false;
      const remote = readRemote(userId, row.token), previous = JSON.stringify(remote);
      const items = cursor === null ? {} : remote;
      for (const item of result.items) {
        const key = `${item?.type}:${item?.tmdb_id}`, parsed = parseTitleKey(key);
        if (parsed && parsed.season === null) items[key] = item;
      }
      const state = userState.read(userId);
      const next = JSON.stringify(items);
      for (const key of outbox.pendingRatings(userId)) blocked.add(key);
      tx(db, () => {
        const ratingsChanged = mergePulledRatings(state.ratings, catalog.read().matches, Object.values(items), blocked);
        if (ratingsChanged) userState.write(userId, state);
        if (ratingsChanged || previous !== next) onChanged?.(userId);
        const now = clock();
        q.pulled.run(result.cursor, new Date(now).toISOString(), next, cursor === null ? now : null, userId, row.token);
      });
      return true;
    } catch (error) { invalidLink(userId, row.token, error); return false; }
  }
  function pull(userId, { title = false, periodic = false } = {}) {
    const row = currentLink(userId);
    if (!row) return;
    const now = clock();
    if (title && now - (lastPullStarted.get(row.account_key) ?? -Infinity) < titlePullInterval) return;
    lastPullStarted.set(row.account_key, now);
    const task = runForLink(pulls, userId, row, (id, link) => pullOnce(id, link, periodic));
    if (periodic) void task.then(ok => { if (ok) void flush(userId, true, row.token); });
    return task;
  }

  async function publishOnce(userId, row) {
    try {
      await tmdb.loaded;
      while (currentLink(userId, row.token)) {
        const { matches } = catalog.read(), durations = new Map(q.durations.all().map(item => [item.id, item.duration]));
        const items = [...matches.keys()].sort().map(key => {
          const { type, tmdbId } = parseTitleKey(key), minutes = titleMinutes(matches.get(key).map(item => durations.get(item.id)));
          return minutes ? { type, tmdb_id: tmdbId, minutes } : { type, tmdb_id: tmdbId };
        });
        const signature = JSON.stringify(items);
        if (published.get(row.account_key) === signature) return;
        const result = await rpc('link_set_library', { p_token: row.token, p_items: items });
        if (!currentLink(userId, row.token) || result?.count !== items.length) return;
        const previous = published.get(row.account_key);
        published.set(row.account_key, signature);
        if (previous !== undefined) void flush(userId, true, row.token);
      }
    } catch (error) { invalidLink(userId, row.token, error); }
  }
  function publish(userId) {
    const row = currentLink(userId);
    if (!row) return;
    return runForLink(publications, userId, row, publishOnce);
  }
  function runForLink(tasks, userId, row, work) {
    const active = tasks.get(userId);
    if (active?.token === row.token) return active.task;
    const task = work(userId, row).finally(() => {
      if (tasks.get(userId)?.task === task) tasks.delete(userId);
    });
    tasks.set(userId, { token: row.token, task });
    return task;
  }
  function publishAll() {
    if (enabled && !closed) for (const { user_id } of q.accounts.all()) void publish(user_id);
  }
  function start() {
    if (!enabled || closed) return;
    const pullAll = () => {
      for (const { user_id } of q.accounts.all()) void pull(user_id, { periodic: true });
      publishAll();
    };
    const flushAll = () => {
      outbox.prune();
      for (const { user_id } of outbox.pendingUsers()) void flush(user_id);
    };
    pullAll();
    flushAll();
    pullTimer = setInterval(pullAll, pullInterval).unref();
    retryTimer = setInterval(flushAll, retryInterval).unref();
  }
  function close() {
    closed = true;
    clearInterval(pullTimer);
    clearInterval(retryTimer);
    lifetime.abort();
  }
  return {
    enabled, status, startLink, poll, unlink, deleteAccount, start, close, pull, publishAll, flush,
    remoteItems(userId) {
      const row = currentLink(userId);
      return row ? readRemote(userId, row.token) : {};
    },
    recordWatch: (userId, item, at, metadata) => currentLink(userId) && outbox.recordWatch(userId, item, at, metadata),
    recordRating: outbox.recordRating
  };
}

module.exports = { createMnemo };
