const { HttpError, readJson } = require('../http');
const { createWhatToWatch } = require('../what-to-watch');

function register(app, options) {
  const whatToWatch = app.whatToWatch = createWhatToWatch(app, options);
  app.router.add('POST', '/api/what-to-watch', async ctx => {
    const { exclude = [], another = false } = await readJson(ctx.req, 65536);
    if (!Array.isArray(exclude) || exclude.length > 200 || exclude.some(key => typeof key !== 'string' || !key || key.length > 180)) {
      throw new HttpError(400, 'Bad title exclusions.');
    }
    if (typeof another !== 'boolean') throw new HttpError(400, 'Bad suggestion refresh.');
    return whatToWatch.get(ctx.user, exclude, another);
  });
}

module.exports = { register };
