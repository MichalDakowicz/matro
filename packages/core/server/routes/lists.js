const { readJson, HttpError } = require('../http');
const { tx } = require('../db');
const { editTitleLists } = require('../../title-lists.cjs');

function createTitleLists(db, onWatchLaterChanged) {
  const get = db.prepare('SELECT data FROM title_lists WHERE user_id = ?');
  const put = db.prepare('INSERT INTO title_lists (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data');
  const title = db.prepare("SELECT 1 FROM active_items WHERE (kind = 'movie' AND (id = ? OR edition_group = ?)) OR (kind = 'show' AND group_id = ?) LIMIT 1");
  const read = userId => JSON.parse(get.get(userId)?.data || '[]');
  return { read, update(userId, change) {
    const current = read(userId);
    let lists;
    try {
      lists = editTitleLists(current, change, key => typeof key === 'string' && Boolean(title.get(key, key, key)));
    } catch (error) { throw new HttpError(400, error.message); }
    const wasSaved = current.find(list => list.id === 'watch-later')?.titles.includes(change?.titleId) ?? false;
    tx(db, () => {
      put.run(userId, JSON.stringify(lists));
      if (change?.action === 'set' && change.listId === 'watch-later' && wasSaved !== change.present) onWatchLaterChanged?.(userId);
    });
    return lists;
  } };
}
function register(app) {
  app.titleLists = createTitleLists(app.db, userId => app.whatToWatch.invalidate(userId));
  app.router.add('POST', '/api/lists', async ctx => ({ lists: app.titleLists.update(ctx.user.id, await readJson(ctx.req, 4096)) }));
}
module.exports = { register, createTitleLists };
