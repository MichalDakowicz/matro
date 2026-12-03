const config = require('../config');
const { tx } = require('../db');
const { HttpError, readJson } = require('../http');
const { mergeRating, ratingLimit, ratingScores, validRatingPatch, validRatingTime } = require('../ratings');
const { parseTitleKey } = require('../title-catalog');

function titleKey(key) {
  const parsed = parseTitleKey(key);
  if (!parsed) throw new HttpError(400, 'Bad title key.');
  return parsed;
}

function register(app, { publicUrl = config.publicUrl } = {}) {
  const { router, db, tmdb, catalog, mnemo, userState } = app;
  router.add('GET', '/api/mnemo', ctx => mnemo.status(ctx.user.id));
  router.add('POST', '/api/mnemo/link', ctx => {
    if (!mnemo.enabled) throw new HttpError(503, 'Mnemo is not configured on this server.');
    const url = typeof publicUrl === 'string' && URL.parse(publicUrl);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw new HttpError(503, 'Set MATRO_PUBLIC_URL to Matro’s public HTTP(S) URL to start a Mnemo link.');
    }
    return mnemo.startLink(ctx.user, url.origin);
  });
  router.add('POST', '/api/mnemo/link/poll', ctx => mnemo.poll(ctx.user.id));
  router.add('DELETE', '/api/mnemo/link', ctx => mnemo.unlink(ctx.user.id));
  router.add('GET', '/api/mnemo/title/:key', ctx => {
    const { key } = ctx.params;
    titleKey(key);
    void mnemo.pull(ctx.user.id, { title: true });
    const { ratings } = userState.read(ctx.user.id);
    return { ...mnemo.status(ctx.user.id), key, rating: ratings[key] ?? null };
  });
  router.add('PUT', '/api/ratings/:key', async ctx => {
    const { key } = ctx.params, userId = ctx.user.id;
    const { type, season } = titleKey(key);
    const { updated, ...patch } = await readJson(ctx.req, 512);
    const wholeShow = type === 'tv' && season === null;
    if (!validRatingPatch(patch) || wholeShow && Object.entries(patch).some(([field, value]) => field !== 'overall' && value > 0)
        || updated !== undefined && !validRatingTime(updated)) throw new HttpError(400, 'Bad rating.');
    await tmdb.loaded;
    if (userState.revision(userId, ctx.user.accountKey) === undefined) {
      throw new HttpError(409, 'The signed-in account changed. Open Matro again.', 'account-changed');
    }
    const state = userState.read(userId), now = Date.now();
    if (!state.ratings[key] && Object.keys(state.ratings).length >= ratingLimit) throw new HttpError(413, 'Your rating list is full.');
    const at = updated === undefined ? Math.max(now, (state.ratings[key]?.updated ?? 0) + 1) : Math.min(updated, now);
    const merged = ratingScores({ ...state.ratings[key], ...patch });
    // A show's title carries only its overall (Mnemo rejects categories there), even if a pulled row had some.
    const scores = wholeShow ? ratingScores({ overall: merged.overall }) : merged;
    let queued = false;
    if (mergeRating(state.ratings, key, scores, at)) {
      tx(db, () => {
        userState.write(userId, state, now);
        app.whatToWatch.invalidate(userId);
        queued = mnemo.recordRating(userId, key, scores, at);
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
