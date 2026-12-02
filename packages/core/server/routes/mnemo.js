const { tx } = require('../db');
const { HttpError, readJson } = require('../http');
const { mergeRating, validRating, validRatingTime } = require('../ratings');
const { parseTitleKey } = require('../title-catalog');

function titleKey(key) {
  const parsed = parseTitleKey(key);
  if (!parsed) throw new HttpError(400, 'Bad title key.');
  return parsed;
}

function register({ router, db, tmdb, catalog, mnemo, userState }) {
  router.add('GET', '/api/mnemo', ctx => mnemo.status(ctx.user.id));
  router.add('POST', '/api/mnemo/link', ctx => {
    const url = URL.parse(`${ctx.secure ? 'https' : 'http'}://${ctx.req.headers.host || 'localhost'}`);
    if (!url || url.username || url.password) throw new HttpError(400, 'Bad server address.');
    return mnemo.startLink(ctx.user, url.origin);
  });
  router.add('POST', '/api/mnemo/link/poll', ctx => mnemo.poll(ctx.user.id));
  router.add('DELETE', '/api/mnemo/link', ctx => mnemo.unlink(ctx.user.id));
  router.add('GET', '/api/mnemo/title/:key', async ctx => {
    const { key } = ctx.params;
    titleKey(key);
    await mnemo.pull(ctx.user.id);
    const { ratings } = userState.read(ctx.user.id);
    return { ...mnemo.status(ctx.user.id), key, rating: ratings[key] ?? null };
  });
  router.add('PUT', '/api/ratings/:key', async ctx => {
    const { key } = ctx.params, userId = ctx.user.id;
    titleKey(key);
    const { value, updated } = await readJson(ctx.req, 512);
    if (!validRating(value) || (updated !== undefined && !validRatingTime(updated))) throw new HttpError(400, 'Bad rating.');
    await tmdb.loaded;
    const state = userState.read(userId), now = Date.now();
    const at = updated === undefined ? Math.max(now, (state.ratings[key]?.updated ?? 0) + 1) : Math.min(updated, now);
    let queued = false;
    if (mergeRating(state.ratings, key, value, at)) {
      tx(db, () => {
        userState.write(userId, state, now);
        queued = mnemo.recordRating(userId, key, value, at);
      });
    }
    if (queued) void mnemo.flush(userId);
    return { key, rating: state.ratings[key] };
  });
  router.add('GET', '/api/resolve/:key', async ctx => {
    const { key } = ctx.params;
    const { titleKey: base, season } = titleKey(key);
    await tmdb.loaded;
    const items = catalog.read().matches.get(base) || [];
    return { key, itemIds: items.filter(item => season === null || (item.season ?? 1) === season).map(item => item.id) };
  });
}

module.exports = { register };
