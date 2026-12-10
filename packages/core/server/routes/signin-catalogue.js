const { HttpError, readJson, sendFile, sendJson } = require('../http');

// Public: the sign-in page shows these before anyone has signed in. Short shared caching keeps a busy page cheap,
// and turning the setting off empties the list within a minute. A response renewing someone's session cookie is never shared.
const shared = (ctx, seconds) => (ctx.res.hasHeader('set-cookie') ? 'private, no-store' : `public, max-age=${seconds}`);
function register(app) {
  const { router, signinCatalogue } = app;
  router.add('GET', '/api/public/catalogue', { auth: 'none' }, async ctx => {
    sendJson(ctx.res, 200, { titles: await signinCatalogue.list() }, { 'Cache-Control': shared(ctx, 60) });
  });
  router.add('GET', '/api/public/catalogue/:name', { auth: 'none' }, async ctx => {
    const file = await signinCatalogue.poster(ctx.params.name);
    if (!file) throw new HttpError(404, 'No such poster.');
    await sendFile(ctx.req, ctx.res, file, 'image/jpeg', { 'Cache-Control': shared(ctx, 86400) }).catch(() => { throw new HttpError(404, 'No such poster.'); });
  });
  router.add('GET', '/api/admin/signin-catalogue', { auth: 'admin' }, () => signinCatalogue.settings());
  router.add('PUT', '/api/admin/signin-catalogue', { auth: 'admin' }, async ctx => signinCatalogue.configure((await readJson(ctx.req)).enabled));
}
module.exports = { register };
