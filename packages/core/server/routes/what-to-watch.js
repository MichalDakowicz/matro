const { HttpError, readJson } = require('../http');
const { createWhatToWatch } = require('../what-to-watch');

function register(app, options) {
  const whatToWatch = app.whatToWatch = createWhatToWatch(app, options);
  app.router.add('POST', '/api/what-to-watch', async ctx => {
    // A client that went away abandons its live job; the job then never writes the cache.
    const gone = new AbortController();
    ctx.res.once('close', () => { if (!ctx.res.writableEnded) gone.abort(); });
    const { exclude = [], another = false } = await readJson(ctx.req, 65536);
    if (!Array.isArray(exclude) || exclude.length > 200 || exclude.some(key => typeof key !== 'string' || !key || key.length > 180)) {
      throw new HttpError(400, 'Bad title exclusions.');
    }
    if (typeof another !== 'boolean') throw new HttpError(400, 'Bad suggestion refresh.');
    if (gone.signal.aborted) throw new HttpError(499, 'The request was cancelled.', 'suggestions-cancelled');
    return whatToWatch.get(ctx.user, exclude, another, gone.signal);
  });
}

module.exports = { register };
