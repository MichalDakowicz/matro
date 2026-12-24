const { sessionHash } = require('./auth');
const { HttpError } = require('./http');

function playbackSession(ctx, id) {
  if (id != null && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id))) {
    throw new HttpError(400, 'Bad playback session.');
  }
  return `${ctx.user.id}:${sessionHash(ctx.token)}:${id ?? ''}`;
}

// A restart waits this long after the last sign of playback: a report of a running player (web and phone send one every 20 s) or media that
// went out (the only sign of an old app). So a short pause does not end in one, and a film left paused does not hold it back for longer.
const WATCHING_MS = 10 * 60_000;
// Uploads and offline copies need no pause, only the gap between two requests.
const TRANSFER_MS = 2 * 60_000;

function createPlaybackActivity(setPlayback, ttlMs = 90000) {
  const sessions = new Map();
  const sources = new Map();
  const busy = new Map(); // until when each player, and all transfers together, hold a restart back
  let timer;
  const hold = (key, ms) => {
    const now = Date.now();
    for (const [old, until] of busy) if (until <= now) busy.delete(old);
    busy.set(key, now + ms);
  };
  function refresh() {
    clearTimeout(timer);
    const now = Date.now();
    let expires = Infinity, buffering = false;
    for (const [key, activity] of sessions) {
      if (activity.expires <= now) { sessions.delete(key); continue; }
      expires = Math.min(expires, activity.expires);
      buffering ||= activity.buffering;
    }
    for (const [key, source] of sources) {
      if (source.expires <= now) sources.delete(key);
      else expires = Math.min(expires, source.expires);
    }
    setPlayback(sessions.size > 0, buffering);
    if (expires !== Infinity) timer = setTimeout(refresh, expires - now).unref();
  }
  return {
    set(key, playing, buffering = false, sticky = false) {
      if (playing) {
        hold(key, WATCHING_MS);
        const expires = sticky ? Infinity : Date.now() + ttlMs;
        sessions.set(key, { expires, buffering });
        const source = sources.get(key);
        if (source) source.expires = expires;
      }
      else {
        sessions.delete(key);
        const source = sources.get(key);
        if (source?.expires === Infinity) source.expires = Date.now() + ttlMs;
      }
      refresh();
    },
    source(key, value, preload) {
      if (!preload) hold(key, WATCHING_MS);
      const source = sources.get(key) || {};
      source[preload ? 'next' : 'current'] = value;
      source.expires = sessions.get(key)?.expires === Infinity ? Infinity : Date.now() + ttlMs;
      sources.set(key, source);
      refresh();
    },
    // Media of a player went out. Not after its `stop`: what was still on the way does not count.
    sent(key) { if (busy.has(key)) hold(key, WATCHING_MS); },
    transfer() { hold('transfer', TRANSFER_MS); },
    busy: () => [...busy.values()].some(until => until > Date.now()),
    stop(key, keepPreload) {
      if (!keepPreload) busy.delete(key);
      const next = sources.get(key)?.next;
      if (keepPreload && next) sources.set(key, { current: next, expires: Date.now() + ttlMs });
      else sources.delete(key);
      this.set(key, false);
    },
    list(encoder) {
      return [...sessions].flatMap(([key, { buffering }]) => {
        const source = sources.get(key)?.current;
        return source ? [{ ...source, buffering, encoder: source.mode === 'Direct play' ? null : encoder(key) }] : [];
      });
    },
    close() { clearTimeout(timer); sessions.clear(); sources.clear(); busy.clear(); }
  };
}

module.exports = { playbackSession, createPlaybackActivity };
