const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { HttpError } = require('./http');
const { normalize } = require('./lang');
const { MAX_UPLOAD } = require('./subtitles');
const { cleanQuery, yearOf } = require('../desktop/metadata.cjs');
const { createOpenSubtitles, secretFile, movieHash, refusal, resetOf, unreachable } = require('./opensubtitles');

// The key registered for Matro at OpenSubtitles.com. Public by design: they ask for one key per application, shipped inside it, and it
// only identifies Matro. To replace it, make a new one at https://www.opensubtitles.com/consumers (anonymous downloads on, 'Under dev'
// off) and change it here; a server can switch at once with MATRO_OPENSUBTITLES_KEY.
const APP_KEY = 'ScbuPetFjgfVY0Hg3U4QikAHLJ2JGP04';
const DOWNLOAD_HOSTS = new Set(['api.opensubtitles.com', 'www.opensubtitles.com', 'dl.opensubtitles.com']);
const TTL = 10 * 60 * 1000;
const FILES = 20, FILE_TTL = 24 * 60 * 60 * 1000, HASH_WAIT = 3000;
// Without a login OpenSubtitles gives this whole server 5 downloads a day. A viewer may take 3 of them, so no single one empties
// it for the others. The head account is only held to a sane number and can use up all 5 while it is not signed in.
const LIMITS = { searches: 10, searchWindow: 60 * 1000, downloads: 3, ownerDownloads: 20, downloadWindow: 24 * 60 * 60 * 1000 };
// OpenSubtitles files these two only under their regions.
const REGIONS = { pt: 'pt-br,pt-pt', zh: 'zh-cn,zh-tw' };

const idNumber = value => { const id = Number(String(value ?? '').replace(/^tt/, '')); return Number.isSafeInteger(id) && id > 0 ? id : null; };
const count = value => Number.isFinite(value) ? Math.max(0, value) : null;

function createSubtitleSearch({ dir, secure, envKey = '', appKey = APP_KEY, metadata = () => null, fetch = globalThis.fetch, limits = {}, now = Date.now, requestGap }) {
  const matches = new Map(), files = new Map();
  const max = { ...LIMITS, ...limits }, hits = new Map();
  // What the API last said is left today: for the server's address, and for the owner's login while it stays signed in.
  const shared = { quota: null };
  let login = { quota: null };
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
  // The operator can replace a blocked app key. Accounts never enter one: the terms of OpenSubtitles forbid it.
  const key = envKey || appKey;
  function apiKey() {
    if (!key) throw new HttpError(403, 'OpenSubtitles search is off.', 'search-off');
    return key;
  }
  const service = createOpenSubtitles({ fetch, now, apiKey, loginFile: secretFile(path.join(dir, 'opensubtitles.login'), secure), requestGap });
  const status = () => ({ enabled: !!key });
  // Unknown until the first download, and again once it has reset or the login it counted for is gone.
  const left = ({ quota }) => quota?.resetAt && quota.resetAt <= now() ? null : quota;
  async function settings() {
    const account = key ? await service.account() : null, last = left(account && !account.refused ? login : shared);
    return { enabled: !!key, account: account && { name: account.name, refused: account.refused },
      quota: count(account?.remaining) === null ? last : { remaining: count(account.remaining), allowed: count(account.allowed), resetAt: last?.resetAt ?? null } };
  }
  async function signIn({ username, password } = {}) {
    apiKey();
    await service.signIn(username, password);
    login = { quota: null };
    return settings();
  }
  async function signOut() {
    await service.signOut();
    login = { quota: null };
    return settings();
  }
  // The login belongs to the server's owner and counts only for them.
  const ask = (owner, endpoint, options) => owner ? service.asOwner(endpoint, options) : service.send(endpoint, options);

  // `who` is { id, owner }: the account asking, and whether it is the one the login belongs to.
  async function search(item, language, who, custom) {
    apiKey();
    const lang = normalize(language);
    if (lang === 'und') throw new HttpError(400, 'Choose a subtitle language.');
    const typed = String(custom ?? '').replace(/\s+/g, ' ').trim();
    if (typed.length > 200) throw new HttpError(400, 'That title is too long.');
    spend(who.id, 'search', max.searches, max.searchWindow, 'subtitle searches');
    const show = item.kind === 'show', named = String(show ? item.group_title || item.group : item.title), entry = typed ? null : metadata(item);
    const match = entry?.type && entry.type !== (show ? 'tv' : 'movie') ? null : entry;
    const title = typed || (cleanQuery(named) || named).slice(0, 200);
    const year = show || typed ? null : Number(item.year || match?.year || yearOf(named) || yearOf(path.basename(item.path || ''))) || null;
    const episode = show && item.season != null && item.episode != null ? { season_number: item.season, episode_number: item.episode } : {};
    // A slow or unreadable file only costs the exact match.
    const moviehash = await Promise.race([movieHash(item.path).catch(() => null), delay(HASH_WAIT, null, { ref: false })]);
    const imdb = idNumber(match?.imdbId), tmdb = idNumber(match?.tmdbId), same = (theirs, ours) => ours !== null && theirs === ours;
    const id = imdb ? { [show ? 'parent_imdb_id' : 'imdb_id']: imdb } : tmdb ? { [show ? 'parent_tmdb_id' : 'tmdb_id']: tmdb } : null;
    // Parameters filter each other, so an id goes without the title. Sorted lower-case requests are answered without a redirect.
    async function find(about) {
      const params = Object.entries({ ...about, ...episode, languages: REGIONS[lang] || lang, ...(moviehash ? { moviehash } : {}) }).sort(([a], [b]) => a < b ? -1 : 1);
      const reply = await ask(who.owner, 'subtitles?' + new URLSearchParams(params.map(([name, value]) => [name, String(value).toLowerCase()])), { optional: true });
      if (!reply.ok) throw refusal(reply);
      return resultsOf(reply.body, item, lang, who.id, feature => isAbout(feature, about === id));
    }
    // The hash also brings what people linked to it by mistake, for any title. With an id the title must be that one;
    // without, at least the type, the year and the episode must fit.
    function isAbout(feature, byId) {
      if (!feature?.feature_type) return true;
      if (show && episode.season_number !== undefined && (feature.season_number !== item.season || feature.episode_number !== item.episode)) return false;
      if (byId) return show ? same(feature.parent_imdb_id, imdb) || same(feature.parent_tmdb_id, tmdb) : same(feature.imdb_id, imdb) || same(feature.tmdb_id, tmdb);
      return /^episode$/i.test(feature.feature_type) === show && !(year && feature.year && Math.abs(feature.year - year) > 1);
    }
    const byTitle = { query: title, type: show ? 'episode' : 'movie', ...(year ? { year } : {}) };
    let results = await find(id || byTitle), sent = id && match.title || title;
    // The id can be a wrong match, or unknown to OpenSubtitles.
    if (id && !results.some(result => result.about)) { results = await find(byTitle); sent = title; }
    return { results: results.map(({ about, ...result }) => result), searched: { title: sent, year, season: episode.season_number ?? null, episode: episode.episode_number ?? null, language: lang } };
  }
  function resultsOf(body, item, lang, scope, isAbout) {
    const found = [];
    for (const entry of (Array.isArray(body.data) ? body.data : [])) {
      const attr = entry?.attributes, source = attr?.files?.[0], about = isAbout(attr?.feature_details);
      if (!Number.isSafeInteger(source?.file_id) || source.file_id < 1 || attr.files.length > 1 || Number(source.cd_number) > 1) continue; // A release split over CDs does not fit one file.
      const name = String(attr.release || source.file_name || 'OpenSubtitles').trim().slice(0, 200) || 'OpenSubtitles';
      found.push({ fileId: source.file_id, name, language: normalize(attr.language) === 'und' ? lang : normalize(attr.language),
        kind: attr.foreign_parts_only ? 'forced' : attr.hearing_impaired ? 'sdh' : 'full', exact: attr.moviehash_match === true && about, about,
        region: /^[a-z]{2}-[a-z]{2}$/i.test(attr.language) ? attr.language.toLowerCase() : null });
    }
    for (const [token, result] of matches) if (result.expires <= now()) matches.delete(token);
    return found.sort((a, b) => b.exact - a.exact || b.about - a.about).slice(0, 20).map(({ fileId, ...result }) => {
      const token = randomUUID();
      if (matches.size >= 400) matches.delete(matches.keys().next().value);
      matches.set(token, { ...result, fileId, itemId: item.id, scope, expires: now() + TTL });
      return { token, ...result };
    });
  }

  async function fetchFile(fileId, owner) {
    // Signing out meanwhile replaces `login`, so a late answer cannot bring the old count back.
    const current = login, reply = await ask(owner, 'download', { data: { file_id: fileId, sub_format: 'srt' } });
    const counter = reply.signedIn ? current : shared;
    if (count(reply.body?.remaining) !== null) counter.quota = { remaining: count(reply.body.remaining), allowed: null, resetAt: resetOf(reply.body) };
    if (!reply.ok) {
      const refused = refusal(reply);
      if (refused.code === 'limit-reached') throw refused;
      if (reply.status === 401 && !reply.signedIn) throw new HttpError(403, 'OpenSubtitles needs an account for downloads with this API key.', 'account-needed');
      if (/file_id/i.test(reply.message)) throw new HttpError(404, 'Those subtitles are no longer on OpenSubtitles. Search again.', 'search-again');
      throw refused;
    }
    let link = URL.parse(reply.body.link);
    for (let redirect = 0; redirect < 4; redirect++) {
      if (!link || link.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(link.host) || link.username || link.password) throw unreachable('OpenSubtitles returned an invalid download link.');
      const file = await service.request(link, { redirect: 'manual' }, MAX_UPLOAD);
      if (file.ok) return { body: file.bytes, counter };
      if (file.status < 300 || file.status >= 400 || !file.location) break;
      link = URL.parse(file.location, link);
    }
    throw unreachable('Could not download the OpenSubtitles file.');
  }
  async function download(item, token, who) {
    apiKey();
    const result = matches.get(token);
    if (!result || result.expires <= now() || result.itemId !== item.id || result.scope !== who.id) throw new HttpError(404, 'Search again to refresh subtitle results.', 'search-again');
    const { fileId, name, language, kind } = result;
    // A file this account fetched before, or is fetching right now, costs nothing more. It is never handed to another account.
    const own = `${who.id}:${fileId}`;
    let kept = files.get(own);
    if (!kept || kept.expires <= now()) {
      const giveBack = spend(who.id, 'download', who.owner ? max.ownerDownloads : max.downloads, max.downloadWindow, 'subtitle downloads today');
      kept = { expires: now() + FILE_TTL, task: fetchFile(fileId, who.owner) };
      files.delete(own); files.set(own, kept);
      if (files.size > FILES) files.delete(files.keys().next().value);
      kept.task.catch(() => { giveBack(); if (files.get(own) === kept) files.delete(own); });
    }
    const { body, counter } = await kept.task;
    return { name, language, kind, body, quota: counter === shared || counter === login ? left(counter) : null };
  }
  return { status, settings, signIn, signOut, search, download };
}

module.exports = { createSubtitleSearch };
