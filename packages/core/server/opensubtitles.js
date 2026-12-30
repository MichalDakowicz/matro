// The OpenSubtitles.com REST client: requests, the optional login of this server's owner, and the reasons a request can fail.
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { HttpError } = require('./http');

const HOST = 'api.opensubtitles.com';
// The only hosts that may ever see the API key, the login or its token.
const API_HOSTS = new Set([HOST, 'vip-api.opensubtitles.com']);
const USER_AGENT = `Matro v${require('../../../package.json').version}`;
// Tokens last 24 hours.
const TOKEN_LIFE = 23 * 60 * 60 * 1000;
// Their limit is 30 sign-ins an hour. The pause doubles with every failure in a row, which leaves about ten in the first hour.
const PAUSE = 5000, LONGEST_PAUSE = 60 * 60 * 1000, REFUSED_FOR = 10 * 60 * 1000;
const CHUNK = 65536;
// Five requests a second are allowed for this address, whoever they are for.
const GAP = 210;

const unreachable = (message = 'Could not reach OpenSubtitles.') => new HttpError(502, message, 'unreachable');

async function bytes(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > limit) throw unreachable('OpenSubtitles returned too much data.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
}

// The file hash OpenSubtitles indexes: size plus the first and last 64 KB as little-endian 64-bit words. Null when the file is too small.
async function movieHash(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size < 2 * CHUNK) return null;
    const buffer = Buffer.alloc(CHUNK);
    let sum = BigInt(size);
    for (const position of [0, size - CHUNK]) {
      const { bytesRead } = await handle.read(buffer, 0, CHUNK, position);
      if (bytesRead < CHUNK) return null;
      for (let at = 0; at < CHUNK; at += 8) sum += buffer.readBigUInt64LE(at);
    }
    return BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
  } finally { await handle.close(); }
}

// One secret in a file only this account can read; on desktop the operating system encrypts it too.
function secretFile(file, secure) {
  return {
    async read() {
      try {
        const raw = await fs.readFile(file);
        return secure ? secure.decryptString(raw) : raw.toString('utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return '';
        throw new HttpError(500, 'Could not read OpenSubtitles settings.');
      }
    },
    async write(secret) {
      if (secure && !secure.isEncryptionAvailable()) throw new HttpError(503, 'OS password storage is unavailable.');
      const pending = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(pending, secure ? secure.encryptString(secret) : secret, { mode: 0o600, flag: 'wx' });
        await fs.rename(pending, file);
      } finally { await fs.rm(pending, { force: true }); }
    },
    remove: () => fs.rm(file, { force: true })
  };
}

const resetOf = body => Date.parse(body?.reset_time_utc) || null;
function refusal({ status, body }) {
  if ((typeof body?.remaining === 'number' && body.remaining <= 0) || resetOf(body)) return new HttpError(429, 'The OpenSubtitles download limit for today is reached.', 'limit-reached', resetOf(body));
  if (status === 403) return new HttpError(502, 'OpenSubtitles refused the API key.', 'key-refused');
  if (status === 429) return unreachable('OpenSubtitles is busy. Try again in a moment.');
  return unreachable('OpenSubtitles could not answer. Try again later.');
}

function createOpenSubtitles({ fetch, now, apiKey, loginFile, requestGap = GAP }) {
  let session = null, signingIn = null, failures = 0, pausedUntil = 0, refused = null, edits = Promise.resolve();
  const edit = apply => { const task = edits.then(apply); edits = task.catch(() => {}); return task; };
  function reset() { session = null; signingIn = null; }
  function failed() { pausedUntil = now() + Math.min(PAUSE * 2 ** failures++, LONGEST_PAUSE); }
  function worked() { failures = 0; pausedUntil = 0; }

  async function request(url, options, limit) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
      return { status: response.status, ok: response.ok, location: response.headers.get('location'), bytes: await bytes(response, limit) };
    } catch (error) { throw error instanceof HttpError ? error : unreachable(); }
  }
  let nextRequest = 0;
  async function turn() {
    if (requestGap <= 0) return;
    const wait = nextRequest - performance.now();
    nextRequest = Math.max(nextRequest, performance.now()) + requestGap;
    if (wait > 0) await delay(wait);
  }
  async function send(host, endpoint, { method, data, token } = {}) {
    const headers = { 'Api-Key': await apiKey(), 'User-Agent': USER_AGENT, Accept: '*/*',
      ...(data ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    let url = new URL(`https://${host}/api/v1/${endpoint}`);
    // The service redirects searches to its cached address; a request with a body is never replayed elsewhere.
    for (let hop = 0; hop < 4; hop++) {
      await turn();
      const reply = await request(url, { headers, ...(method ? { method } : {}), redirect: data || method ? 'error' : 'manual', ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}) }, 1024 * 1024);
      if (reply.status < 300 || reply.status >= 400) {
        let body = null;
        try { body = JSON.parse(reply.bytes.toString('utf8')); } catch { /* Error pages are HTML; the status says enough. */ }
        if (reply.ok && !body) throw unreachable('OpenSubtitles returned an invalid response.');
        return { status: reply.status, ok: reply.ok, body, message: body?.message ?? (reply.ok ? '' : reply.bytes.toString('utf8').slice(0, 2000)) };
      }
      url = reply.location && URL.parse(reply.location, url);
      if (!url || url.protocol !== 'https:' || !API_HOSTS.has(url.host)) break;
    }
    throw unreachable('OpenSubtitles returned an invalid response.');
  }

  async function openSession(username, password) {
    const pair = createHash('sha256').update(JSON.stringify([username, password])).digest('hex');
    // Not 401: to a Matro client that means its own session ended.
    const notAccepted = () => new HttpError(400, 'OpenSubtitles did not accept that user name and password.', 'sign-in-refused');
    if (refused?.pair === pair && refused.until > now()) throw notAccepted();
    if (now() < pausedUntil) throw new HttpError(429, 'Too many failed sign-ins to OpenSubtitles. Try again in a moment.', 'sign-in-paused', pausedUntil);
    try { return await requestSession(username, password); }
    catch (error) {
      failed();
      if (error.code !== 'not-accepted') throw error;
      refused = { pair, until: now() + REFUSED_FOR };
      throw notAccepted();
    }
  }
  async function requestSession(username, password) {
    const reply = await send(HOST, 'login', { data: { username, password } });
    if (reply.status === 401) throw new HttpError(400, 'Refused.', 'not-accepted');
    if (!reply.ok) throw refusal(reply);
    const { token, base_url: host = HOST } = reply.body;
    if (!API_HOSTS.has(host) || typeof token !== 'string' || !/^[!-~]+$/.test(token)) throw unreachable('OpenSubtitles returned an invalid response.');
    return { host, token, expires: now() + TOKEN_LIFE };
  }
  // A login without a password was refused (or cannot be read any more): it is shown to the owner but never sent again.
  async function login() {
    try {
      const text = await loginFile.read();
      if (!text) return null;
      const { username, password } = JSON.parse(text);
      return { username: String(username), password };
    } catch { return { username: '', password: null }; }
  }
  // The running session, a new one from the saved login, or null to continue without an account.
  async function authorise() {
    if (session?.expires > now()) return session;
    if (signingIn) return signingIn;
    const task = (async () => {
      const saved = await login();
      if (!saved?.password) return null;
      try {
        const opened = await openSession(saved.username, saved.password);
        if (signingIn === task) session = opened;
        return opened;
      } catch (error) {
        if (error.code === 'sign-in-paused') throw unreachable('Signing in to OpenSubtitles does not work right now. Try again later.');
        if (error.code !== 'sign-in-refused') throw error;
        await edit(() => signingIn === task ? loginFile.write(JSON.stringify({ username: saved.username })) : undefined);
        return null;
      }
    })();
    signingIn = task;
    const done = () => { if (signingIn === task) signingIn = null; };
    task.then(done, done);
    return task;
  }
  // As the signed-in owner when there is one. A token that stopped working is replaced once, never in a loop.
  // With `optional` a sign-in that does not work right now is no reason to fail.
  async function asOwner(endpoint, { optional, ...options } = {}) {
    for (let retried = false; ; retried = true) {
      const user = await authorise().catch(error => { if (!optional) throw error; return null; });
      const reply = await send(user?.host ?? HOST, endpoint, { ...options, token: user?.token });
      // An expired token is answered with 401, 406 "invalid token" or 500 "invalid".
      const stale = reply.status === 401 || (!reply.ok && (reply.status === 500 ? /invalid/i : /invalid token/i).test(reply.message));
      if (user && retried && stale) failed();
      if (user && !stale) worked();
      if (optional && user && retried && stale) return send(HOST, endpoint, options);
      if (!user || !stale || retried) return { ...reply, signedIn: !!user };
      if (session === user) session = null;
    }
  }

  return {
    request, asOwner,
    send: (endpoint, options) => send(HOST, endpoint, options),
    signIn: (username, password) => edit(async () => {
      if (![username, password].every(value => typeof value === 'string' && value.length <= 200) || !username.trim() || !password) throw new HttpError(400, 'Enter your OpenSubtitles user name and password.');
      const opened = await openSession(username.trim(), password);
      await loginFile.write(JSON.stringify({ username: username.trim(), password }));
      reset(); worked();
      session = opened;
    }),
    signOut: () => edit(async () => {
      const ended = session;
      await loginFile.remove(); reset();
      // Asked for by OpenSubtitles. The token is forgotten here either way and expires within a day.
      if (ended) void send(ended.host, 'logout', { method: 'DELETE', token: ended.token }).catch(() => {});
    }),
    async account() {
      const saved = await login();
      if (!saved) return null;
      if (!saved.password) return { name: saved.username, refused: true };
      let data = null;
      try {
        const reply = await asOwner('infos/user');
        if (!reply.signedIn) return { name: saved.username, refused: true };
        data = reply.body?.data;
      } catch (error) { if (!(error instanceof HttpError)) throw error; /* The name is still worth showing while the service is away. */ }
      return { name: saved.username, refused: false, remaining: data?.remaining_downloads, allowed: data?.allowed_downloads };
    }
  };
}

module.exports = { createOpenSubtitles, secretFile, movieHash, refusal, resetOf, unreachable };
