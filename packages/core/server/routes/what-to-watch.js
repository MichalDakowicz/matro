const { HttpError, readJson } = require('../http');
const { createWhatToWatch } = require('../what-to-watch');

function register(app, options) {
  const whatToWatch = createWhatToWatch(app, options);
  app.router.add('POST', '/api/what-to-watch', async ctx => {
    const { exclude = [] } = await readJson(ctx.req, 65536);
    if (!Array.isArray(exclude) || exclude.length > 200 || exclude.some(key => typeof key !== 'string' || !key || key.length > 180)) {
      throw new HttpError(400, 'Bad title exclusions.');
    }
    return whatToWatch(ctx.user, exclude);
  });
}

module.exports = { register };
