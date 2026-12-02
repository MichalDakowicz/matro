const config = require('./config');
const { tx } = require('./db');
const { HttpError } = require('./http');
const { createOutbox, retryInterval } = require('./mnemo-outbox');
const { mergePulledRatings } = require('./ratings');
const { parseTitleKey } = require('./title-catalog');

const pullInterval = 15 * 60_000;
const pullOverlap = 5000;
const rpcErrors = new Set(['invalid_link', 'invalid_input', 'invalid_code', 'code_expired', 'scope_denied', 'not_authenticated']);

function createMnemo(db, userState, catalog, tmdb, {
  url = config.mnemoUrl, anonKey = config.mnemoAnonKey, webUrl = config.mnemoWeb, fetchImpl = fetch
} = {}) {
  const enabled = Boolean(url && anonKey);
  webUrl = webUrl.replace(/\/+$/, '');
  const q = {
    get: db.prepare('SELECT * FROM mnemo_links WHERE user_id = ?'),
    accounts: db.prepare('SELECT user_id FROM mnemo_links WHERE token IS NOT NULL'),
    start: db.prepare(`INSERT INTO mnemo_links (user_id, pending_code, pending_secret, pending_expires) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET pending_code = excluded.pending_code, pending_secret = excluded.pending_secret, pending_expires = excluded.pending_expires`),
    claim: db.prepare(`UPDATE mnemo_links SET token = ?, mnemo_user_id = ?, display_name = ?, linked_at = ?,
      pending_code = NULL, pending_secret = NULL, pending_expires = NULL WHERE user_id = ? AND pending_code = ?`),
    pulled: db.prepare('UPDATE mnemo_links SET last_pull = ?, remote_items = ? WHERE user_id = ? AND token = ?'),
    remove: db.prepare('DELETE FROM mnemo_links WHERE user_id = ?')
  };
  const actions = new Map(), pulls = new Map(), publications = new Map(), published = new Map();
  const lifetime = new AbortController();
  let closed = false, pullTimer, retryTimer;
  const rowOf = userId => closed ? undefined : q.get.get(userId);
  const currentLink = (userId, token) => {
    if (!enabled) return null;
    const row = rowOf(userId);
    return row?.token && (token === undefined || row.token === token) ? row : null;
  };
  const outbox = createOutbox(db, catalog, rpc, currentLink);

  function clearLink(userId, clearOutbox) {
    tx(db, () => {
      q.remove.run(userId);
      if (clearOutbox) outbox.clear(userId);
    });
    published.delete(userId);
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
    throw new HttpError(502, 'Mnemo could not complete the request.', code);
  }
  function invalidLink(userId, token, error) {
    if (error.code === 'invalid_link' && currentLink(userId, token)) clearLink(userId, true);
  }
  function action(userId, work) {
    if (!enabled) throw new HttpError(503, 'Mnemo is not configured on this server.');
    const task = (actions.get(userId) || Promise.resolve()).catch(() => {}).then(work);
    actions.set(userId, task);
    return task.finally(() => { if (actions.get(userId) === task) actions.delete(userId); });
  }
  function status(userId) {
    const row = currentLink(userId);
    return { enabled, linked: Boolean(row), name: row?.display_name ?? null, lastSync: row?.last_pull ?? null, webUrl };
  }
  function startLink(user, serverUrl) {
    return action(user.id, async () => {
      const existing = rowOf(user.id);
      if (existing?.token) throw new HttpError(409, 'This account is already linked to Mnemo.');
      let code = existing?.pending_code, expires = existing?.pending_expires;
      if (!code || expires <= Date.now()) {
        const result = await rpc('link_start', { p_app: 'matro', p_label: user.username, p_server_url: serverUrl });
        code = result?.code;
        expires = Date.parse(result?.expires_at);
        if (typeof code !== 'string' || typeof result.secret !== 'string' || !Number.isFinite(expires)) throw new HttpError(502, 'Mnemo returned an invalid link code.');
        q.start.run(user.id, code, result.secret, expires);
      }
      return { code, approveUrl: `${webUrl}/link?code=${encodeURIComponent(code)}`, expiresAt: new Date(expires).toISOString() };
    });
  }
  function poll(userId) {
    return action(userId, async () => {
      const row = rowOf(userId);
      if (row?.token) return { status: 'linked', ...status(userId) };
      if (!row?.pending_code || row.pending_expires <= Date.now()) {
        if (row) clearLink(userId, false);
        return { status: 'expired' };
      }
      let result;
      try { result = await rpc('link_claim', { p_code: row.pending_code, p_secret: row.pending_secret }); }
      catch (error) {
        if (error.code === 'code_expired') result = { status: 'expired' };
        else if (error.code === 'invalid_code') {
          clearLink(userId, false);
          throw new HttpError(409, 'Start a new Mnemo link.', error.code);
        } else throw error;
      }
      if (result?.status === 'expired') clearLink(userId, false);
      if (result?.status === 'pending' || result?.status === 'expired') return { status: result.status };
      if (result?.status !== 'linked' || typeof result.token !== 'string' || !result.token || typeof result.user_id !== 'string') {
        if (result?.status === 'linked') {
          clearLink(userId, false);
          throw new HttpError(409, 'The Mnemo code was already claimed. Start a new link.', 'mnemo-claim-lost');
        }
        throw new HttpError(502, 'Mnemo returned an invalid link.');
      }
      q.claim.run(result.token, result.user_id, typeof result.display_name === 'string' ? result.display_name : null, Date.now(), userId, row.pending_code);
      void pull(userId);
      void publish(userId);
      return { status: 'linked', ...status(userId) };
    });
  }
  function unlink(userId) {
    return action(userId, async () => {
      const row = currentLink(userId);
      if (row) {
        try {
          const result = await rpc('link_revoke', { p_token: row.token });
          if (result?.ok !== true) throw new HttpError(502, 'Mnemo could not revoke the link.');
        } catch (error) { if (error.code !== 'invalid_link') throw error; }
      }
      clearLink(userId, Boolean(row));
      return status(userId);
    });
  }

  async function flush(userId, unknown) {
    const row = currentLink(userId);
    if (!row) return;
    try { await outbox.flush(userId, unknown); }
    catch (error) { invalidLink(userId, row.token, error); }
  }
  async function pullOnce(userId, row) {
    try {
      const since = row.last_pull ? new Date(Date.parse(row.last_pull) - pullOverlap).toISOString() : null;
      const result = await rpc('link_pull', { p_token: row.token, p_since: since });
      if (!currentLink(userId, row.token) || !Number.isFinite(Date.parse(result?.now)) || !Array.isArray(result.items)) return;
      await tmdb.loaded;
      if (!currentLink(userId, row.token)) return;
      const items = JSON.parse(row.remote_items);
      const clearedSeasons = [];
      for (const item of result.items) {
        const key = `${item?.type}:${item?.tmdb_id}`, parsed = parseTitleKey(key);
        if (!parsed || parsed.season !== null || !Number.isFinite(Date.parse(item.updated_at))) continue;
        const previous = items[key];
        if (previous && item.updated_at === previous.updated_at) continue;
        if (item.type === 'tv' && previous) {
          const removed = Object.keys(previous.season_ratings || {}).filter(season => !(season in (item.season_ratings || {})));
          if (removed.length) clearedSeasons.push({ ...item, season_ratings: Object.fromEntries(removed.map(season => [season, null])) });
        }
        items[key] = item;
      }
      const state = userState.read(userId);
      tx(db, () => {
        if (mergePulledRatings(state.ratings, catalog.read().matches, [...Object.values(items), ...clearedSeasons])) userState.write(userId, state);
        q.pulled.run(result.now, JSON.stringify(items), userId, row.token);
      });
      void flush(userId, true);
    } catch (error) { invalidLink(userId, row.token, error); }
  }
  function pull(userId) {
    const row = currentLink(userId);
    if (!row) return;
    return runForLink(pulls, userId, row, pullOnce);
  }

  async function publishOnce(userId, row) {
    try {
      await tmdb.loaded;
      while (currentLink(userId, row.token)) {
        const keys = [...catalog.read().matches.keys()].sort(), signature = keys.join(',');
        if (published.get(userId) === signature) return;
        const items = keys.map(key => {
          const { type, tmdbId } = parseTitleKey(key);
          return { type, tmdb_id: tmdbId };
        });
        const result = await rpc('link_set_library', { p_token: row.token, p_items: items });
        if (!currentLink(userId, row.token) || result?.count !== items.length) return;
        published.set(userId, signature);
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
  function publishAll(force = false) {
    if (enabled && !closed) for (const { user_id } of q.accounts.all()) {
      if (force) published.delete(user_id);
      void publish(user_id);
    }
  }
  function start() {
    if (!enabled || closed) return;
    const pullAll = () => {
      for (const { user_id } of q.accounts.all()) void pull(user_id);
      publishAll();
    };
    const flushAll = () => { for (const { user_id } of outbox.pendingUsers()) void flush(user_id); };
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
    enabled, status, startLink, poll, unlink, start, close, pull, publishAll, flush,
    linkedAt: userId => currentLink(userId)?.linked_at ?? null,
    remoteItems: userId => JSON.parse(currentLink(userId)?.remote_items ?? '{}'),
    recordWatch: (userId, item, at, metadata) => currentLink(userId) && outbox.recordWatch(userId, item, at, metadata),
    recordRating: outbox.recordRating
  };
}

module.exports = { createMnemo };
