const { storedRating } = require('./ratings');

function createUserState(db) {
  const get = db.prepare('SELECT data, updated FROM user_state WHERE user_id = ?');
  const set = db.prepare(`INSERT INTO user_state (user_id, data, updated, revision) VALUES (?, ?, ?, 1)
    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated = excluded.updated,
      revision = revision + (user_state.data <> excluded.data)`);
  const accountRevision = db.prepare(`SELECT COALESCE(s.revision, 0) AS revision FROM users u
    LEFT JOIN user_state s ON s.user_id = u.id WHERE u.id = ? AND u.account_key = ?`);
  const defaults = () => ({ progress: {}, queue: [], preferences: { autoplay: true, volume: 0.72 }, markers: {}, markerDismissals: {}, ratings: {} });
  return {
    revision: (userId, accountKey) => accountRevision.get(userId, accountKey)?.revision,
    read(userId) {
      const row = get.get(userId);
      let state = defaults();
      try { if (row) state = { ...state, ...JSON.parse(row.data) }; } catch { /* A damaged state starts empty. */ }
      state.progress = Object.assign(Object.create(null), state.progress);
      state.progressTimes = Object.assign(Object.create(null), state.progressTimes);
      state.ratings = Object.assign(Object.create(null), state.ratings);
      for (const [key, rating] of Object.entries(state.ratings)) {
        if (rating && Object.hasOwn(rating, 'value')) state.ratings[key] = storedRating(rating);
      }
      // Recover rows written before the server owned the public update timestamp.
      for (const entry of Object.values(state.progress)) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry) && entry.updated > row?.updated) entry.updated = row.updated;
      }
      return state;
    },
    write(userId, state, now = Date.now()) { set.run(userId, JSON.stringify(state), now); }
  };
}

module.exports = { createUserState };
