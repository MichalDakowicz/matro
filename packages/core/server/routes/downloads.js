const { HttpError, readJson } = require('../http');

function register({ router, downloads, tmdb }) {
  const prefix = '/api/admin/downloads';
  const run = async fn => {
    try { return { result: await fn() }; }
    catch (error) {
      const status = error?.status;
      // The download client words its own mistakes for the person, as plain Errors. System and programming errors stay hidden.
      if (status === undefined && error?.constructor === Error && !error.code && !error.syscall) throw new HttpError(400, error.message);
      if (!Number.isInteger(status) || status < 400 || status >= 600) throw new Error('Download request failed.', { cause: error });
      if (status >= 500) throw new HttpError(status, 'The download service could not complete the request.');
      throw error;
    }
  };
  router.add('GET', `${prefix}/config`, { auth: 'admin' }, () => run(() => downloads.config()));
  router.add('GET', `${prefix}/list`, { auth: 'admin' }, () => run(async () => {
    const [items, jobs] = await Promise.all([downloads.list('server'), downloads.jobs('server')]);
    return tmdb.downloadArtwork(items.map(item => {
      const job = jobs.find(job => job.hash === item.hash);
      return { ...item, ...(job ? { title: job.title, year: job.year, kind: job.kind } : {}) };
    }));
  }));
  router.add('GET', `${prefix}/jobs`, { auth: 'admin' }, () => run(async () => tmdb.downloadArtwork(await downloads.jobs('server'))));
  const actions = { configure: 'configure', search: 'search', discover: 'discovery', 'series-search': 'seriesSearch', 'series-releases': 'seriesReleases', add: 'add', remove: 'remove' };
  for (const [route, method] of Object.entries(actions)) router.add('POST', `${prefix}/${route}`, { auth: 'admin' }, async ctx => {
    const body = await readJson(ctx.req);
    if (['add', 'remove', 'configure'].includes(route) && body.target && body.target !== 'server') throw new HttpError(400, 'Downloads run on the Matro host.');
    if (['add', 'remove'].includes(route)) body.target = 'server';
    return run(async () => {
      const result = await downloads[method](body);
      if (route !== 'search' || !tmdb.enabled) return result;
      // The catalog returns at most 20 movies. Share the existing bounded preview cache
      // and leave the search usable if artwork is unavailable.
      try {
        const titles = result.movies.slice(0, 20).map((movie, index) => ({ key: String(index), kind: 'movie', title: movie.title, year: movie.year, tmdbId: movie.tmdbId, imdbId: movie.imdbId }));
        const previews = await tmdb.preview({ titles });
        const posters = new Map(previews.results.map(row => [row.key, row.metadata?.poster]));
        return { ...result, movies: result.movies.map((movie, index) => posters.get(String(index)) ? { ...movie, poster: posters.get(String(index)) } : movie) };
      } catch { return result; }
    });
  });
  router.add('POST', `${prefix}/preview`, { auth: 'admin' }, async ctx => {
    const body = await readJson(ctx.req);
    return run(() => tmdb.preview(body));
  });
  router.add('POST', `${prefix}/retry`, { auth: 'admin' }, async ctx => { const { id } = await readJson(ctx.req); return run(() => downloads.retry(id)); });
}
module.exports = { register };
