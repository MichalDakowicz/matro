const { parseTitleKey } = require('./title-catalog');

const ratingFields = ['overall', 'story', 'acting', 'ending', 'enjoyment'];
const ratingLimit = 5000;
const validRating = (field, value) => value === null || (Number.isFinite(value) && value >= 0 && value <= 5
  && Number.isInteger(value * (field === 'overall' ? 10 : 2)));
const validRatingTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;

function ratingScores(source) {
  const scores = typeof source === 'number' ? { overall: source } : source;
  return Object.fromEntries(ratingFields.map(field => {
    const value = scores?.[field];
    return [field, validRating(field, value) && value > 0 ? value : null];
  }));
}

function storedRating(entry) {
  return { ...ratingScores(Object.hasOwn(entry ?? {}, 'value') ? entry.value : entry), updated: entry?.updated ?? 0 };
}

function validRatingPatch(patch) {
  const fields = Object.keys(patch);
  return fields.length > 0 && fields.every(field => ratingFields.includes(field) && validRating(field, patch[field]));
}

function mergeRating(ratings, key, scores, updated) {
  if (ratings[key] && ratings[key].updated >= updated) return false;
  ratings[key] = { ...scores, updated };
  return true;
}

function mergePulledRatings(ratings, matches, items, blocked) {
  let changed = false;
  let count = Object.keys(ratings).length;
  function apply(key, raw, date) {
    const updated = Date.parse(date), scores = ratingScores(raw);
    if (blocked.has(key) || !validRatingTime(updated)) return;
    if (!ratings[key]) {
      if (count >= ratingLimit || !ratingFields.some(field => scores[field] !== null)) return;
      count++;
    }
    changed = mergeRating(ratings, key, scores, updated) || changed;
  }
  for (const item of items) {
    const key = `${item.type}:${item.tmdb_id}`;
    if (!matches.has(key)) continue;
    apply(key, item.ratings, item.ratings_at);
    // Mnemo sends a clock even when a cleared season no longer has scores.
    for (const [season, ratedAt] of Object.entries(item.season_ratings_at || {})) {
      const seasonKey = `${key}:s${season}`;
      if (parseTitleKey(seasonKey)) apply(seasonKey, item.season_ratings?.[season], ratedAt);
    }
  }
  return changed;
}

module.exports = { ratingLimit, ratingScores, storedRating, validRatingPatch, validRatingTime, mergeRating, mergePulledRatings };
