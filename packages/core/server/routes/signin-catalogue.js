const { HttpError, readJson, sendFile, sendJson } = require('../http');

// Public: the sign-in page shows these before anyone has signed in. Nothing is cached anywhere, so turning the setting off
// (or removing a title) takes effect on the next request; the posters are small and the page loads them once.
const PRIVATE = { 'Cache-Control': 'no-store' };
function register(app) {
  const { router, signinCatalogue } = app;
  router.add('GET', '/api/public/catalogue', { auth: 'none' }, async ctx => {
    sendJson(ctx.res, 200, { titles: await signinCatalogue.list() }, PRIVATE);
  });
  router.add('GET', '/api/public/catalogue/:name', { auth: 'none' }, async ctx => {
    const file = await signinCatalogue.poster(ctx.params.name);
    if (!file) throw new HttpError(404, 'No such poster.');
    await sendFile(ctx.req, ctx.res, file, 'image/jpeg', PRIVATE).catch(() => { throw new HttpError(404, 'No such poster.'); });
  });
  router.add('GET', '/api/admin/signin-catalogue', { auth: 'admin' }, () => signinCatalogue.settings());
  router.add('PUT', '/api/admin/signin-catalogue', { auth: 'admin' }, async ctx => signinCatalogue.configure((await readJson(ctx.req)).enabled));
}
module.exports = { register };
