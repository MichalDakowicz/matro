const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { HttpError } = require('./http');
const { normalize } = require('./lang');
const { MAX_UPLOAD } = require('./subtitles');
const { cleanQuery, yearOf } = require('../desktop/metadata.cjs');
const { createOpenSubtitles, secretFile, movieHash, refusal, resetOf, unreachable } = require('./opensubtitles');

// The key registered for Matro at OpenSubtitles.com (one per application). Empty until it is registered.
const APP_KEY = '';
const DOWNLOAD_HOSTS = new Set(['api.opensubtitles.com', 'www.opensubtitles.com', 'dl.opensubtitles.com']);
const TTL = 10 * 60 * 1000;
const FILES = 20, FILE_TTL = 24 * 60 * 60 * 1000, HASH_WAIT = 3000;
// Every account shares the server's OpenSubtitles quota, so each one is held to its own share.
const LIMITS = { searches: 10, searchWindow: 60 * 1000, downloads: 20, downloadWindow: 24 * 60 * 60 * 1000 };
// OpenSubtitles files these two only under their regions.
const REGIONS = { pt: 'pt-br,pt-pt', zh: 'zh-cn,zh-tw' };

const idNumber = value => { const id = Number(String(value ?? '').replace(/^tt/, '')); return Number.isSafeInteger(id) && id > 0 ? id : null; };
const count = value => Number.isFinite(value) ? Math.max(0, value) : null;

function createSubtitleSearch({ dir, secure, envKey = '', appKey = APP_KEY, metadata = () => null, fetch = globalThis.fetch, limits = {}, now = Date.now }) {
  const keyFile = secretFile(path.join(dir, 'opensubtitles.key'), secure);
  const matches = new Map(), files = new Map();
  const max = { ...LIMITS, ...limits }, hits = new Map();
  let quota = null;
  // Spend one use of a per-user allowance, or refuse with 429 and when it frees up. Returns how to give it back.
  function spend(user, kind, allowed, windowMs, what) {
    const id = `${kind}:${user}`, at = now(), recent = (hits.get(id) || []).filter(time => time > at - windowMs);
    if (recent.length >= allowed) {
      hits.set(id, recent);
      const resetAt = recent[0] + windowMs, wait = Math.ceil((resetAt - at) / 1000);
      throw new HttpError(429, `Too many ${what}. Try again in ${wait >= 3600 ? Math.ceil(wait / 3600) + ' hours' : wait >= 60 ? Math.ceil(wait / 60) + ' minutes' : wait + ' seconds'}.`, 'account-limit', resetAt);
    }
    hits.set(id, [...recent, at]);
    return () => { const times = hits.get(id), index = times.lastIndexOf(at); if (index >= 0) times.splice(index, 1); };
  }
  // The head account's own key wins, then the operator's, then Matro's.
  async function key() {
    const own = await keyFile.read();
    if (own) return { value: own, source: 'own' };
    if (envKey) return { value: envKey, source: 'server' };
    return appKey ? { value: appKey, source: 'app' } : { value: '', source: null };
  }
  async function apiKey() {
    const { value } = await key();
    if (!value) throw new HttpError(403, 'OpenSubtitles search is off.', 'search-off');
    return value;
  }
  const service = createOpenSubtitles({ fetch, now, apiKey, loginFile: secretFile(path.join(dir, 'opensubtitles.login'), secure) });
  const status = async () => ({ enabled: !!(await key()).value });
  async function configure(input) {
    if (typeof input !== 'string' || !/^[!-~]{0,200}$/.test(input.trim())) throw new HttpError(400, 'Enter a valid OpenSubtitles API key.');
    const secret = input.trim();
    if (secret) await keyFile.write(secret); else await keyFile.remove();
    matches.clear(); service.reset(); quota = null;
    return status();
  }
  // What the API last said is left today. Unknown until the first download, and again once it has reset.
  const known = () => quota?.resetAt && quota.resetAt <= now() ? null : quota;
  async function settings() {
    const { source } = await key(), account = source ? await service.account() : null, last = known();
    return { enabled: !!source, key: source, account: account && { name: account.name, refused: account.refused },
      quota: count(account?.remaining) === null ? last : { remaining: count(account.remaining), allowed: count(account.allowed), resetAt: last?.resetAt ?? null } };
  }
  async function signIn({ username, password } = {}) {
    await apiKey();
    await service.signIn(username, password);
    quota = null;
    return settings();
  }
  async function signOut() {
    await service.signOut();
    quota = null;
    return settings();
  }

  async function search(item, language, scope, custom) {
    await apiKey();
    const lang = normalize(language);
    if (lang === 'und') throw new HttpError(400, 'Choose a subtitle language.');
    const typed = String(custom ?? '').replace(/\s+/g, ' ').trim();
    if (typed.length > 200) throw new HttpError(400, 'That title is too long.');
    spend(scope, 'search', max.searches, max.searchWindow, 'subtitle searches');
    const show = item.kind === 'show', named = String(show ? item.group_title || item.group : item.title), entry = typed ? null : metadata(item);
    const match = entry?.type && entry.type !== (show ? 'tv' : 'movie') ? null : entry;
    const title = typed || (cleanQuery(named) || named).slice(0, 200);
    const year = show || typed ? null : Number(item.year || match?.year || yearOf(named) || yearOf(path.basename(item.path || ''))) || null;
    const episode = show && item.season != null && item.episode != null ? { season_number: item.season, episode_number: item.episode } : {};
    // A slow or unreadable file only costs the exact match.
    const moviehash = await Promise.race([movieHash(item.path).catch(() => null), delay(HASH_WAIT, null, { ref: false })]);
    const imdb = idNumber(match?.imdbId), tmdb = idNumber(match?.tmdbId);
    const id = imdb ? { [show ? 'parent_imdb_id' : 'imdb_id']: imdb } : tmdb ? { [show ? 'parent_tmdb_id' : 'tmdb_id']: tmdb } : null;
    // Parameters filter each other, so an id goes without the title. Sorted lower-case requests are answered without a redirect.
    async function find(about) {
      const params = Object.entries({ ...about, ...episode, languages: REGIONS[lang] || lang, ...(moviehash ? { moviehash } : {}) }).sort(([a], [b]) => a < b ? -1 : 1);
      const reply = await service.send('subtitles?' + new URLSearchParams(params.map(([name, value]) => [name, String(value).toLowerCase()])));
      if (!reply.ok) throw refusal(reply);
      return resultsOf(reply.body, item, lang, scope);
    }
    const byTitle = { query: title, type: show ? 'episode' : 'movie', ...(year ? { year } : {}) };
    let results = await find(id || byTitle);
    // The id can be a wrong match, or unknown to OpenSubtitles.
    if (id && !results.length) results = await find(byTitle);
    return { results, searched: { title: id && match.title || title, year, season: episode.season_number ?? null, episode: episode.episode_number ?? null, language: lang } };
  }
  function resultsOf(body, item, lang, scope) {
    const found = [];
    for (const entry of (Array.isArray(body.data) ? body.data : [])) {
      const attr = entry?.attributes, source = attr?.files?.[0];
      if (!Number.isSafeInteger(source?.file_id) || source.file_id < 1 || Number(source.cd_number) > 1) continue;
      const name = String(attr.release || source.file_name || 'OpenSubtitles').trim().slice(0, 200) || 'OpenSubtitles';
      found.push({ fileId: source.file_id, name, language: normalize(attr.language) === 'und' ? lang : normalize(attr.language),
        kind: attr.foreign_parts_only ? 'forced' : attr.hearing_impaired ? 'sdh' : 'full', exact: attr.moviehash_match === true });
    }
    for (const [token, result] of matches) if (result.expires <= now()) matches.delete(token);
    return found.sort((a, b) => b.exact - a.exact).slice(0, 20).map(({ fileId, ...result }) => {
      const token = randomUUID();
      if (matches.size >= 400) matches.delete(matches.keys().next().value);
      matches.set(token, { ...result, fileId, itemId: item.id, scope, expires: now() + TTL });
      return { token, ...result };
    });
  }

  async function fetchFile(fileId) {
    const reply = await service.asOwner('download', { data: { file_id: fileId, sub_format: 'srt' } });
    if (count(reply.body?.remaining) !== null) quota = { remaining: count(reply.body.remaining), allowed: null, resetAt: resetOf(reply.body) };
    if (!reply.ok) {
      const refused = refusal(reply);
      if (refused.code === 'limit-reached') throw refused;
      if (reply.status === 401 && !reply.signedIn) throw new HttpError(403, 'OpenSubtitles needs an account for downloads with this API key.', 'account-needed');
      if (/file_id/i.test(reply.body?.message)) throw new HttpError(404, 'Those subtitles are no longer on OpenSubtitles. Search again.', 'search-again');
      throw refused;
    }
    let link = URL.parse(reply.body.link);
    for (let redirect = 0; redirect < 4; redirect++) {
      if (!link || link.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(link.host) || link.username || link.password) throw unreachable('OpenSubtitles returned an invalid download link.');
      const file = await service.request(link, { redirect: 'manual' }, MAX_UPLOAD);
      if (file.ok) return file.bytes;
      if (file.status < 300 || file.status >= 400 || !file.location) break;
      link = URL.parse(file.location, link);
    }
    throw unreachable('Could not download the OpenSubtitles file.');
  }
  async function download(item, token, scope) {
    await apiKey();
    const result = matches.get(token);
    if (!result || result.expires <= now() || result.itemId !== item.id || result.scope !== scope) throw new HttpError(404, 'Search again to refresh subtitle results.', 'search-again');
    const { fileId, name, language, kind } = result;
    // A file fetched before, or being fetched right now, costs nothing more.
    let kept = files.get(fileId);
    if (!kept || kept.expires <= now()) {
      const giveBack = spend(scope, 'download', max.downloads, max.downloadWindow, 'subtitle downloads today');
      kept = { expires: now() + FILE_TTL, task: fetchFile(fileId) };
      files.delete(fileId); files.set(fileId, kept);
      if (files.size > FILES) files.delete(files.keys().next().value);
      kept.task.catch(() => { giveBack(); if (files.get(fileId) === kept) files.delete(fileId); });
    }
    return { name, language, kind, body: await kept.task, quota: known() };
  }
  return { status, configure, settings, signIn, signOut, search, download };
}

module.exports = { createSubtitleSearch };
