const { parseTitleKey } = require('./title-catalog');

const validRating = value => value === null || (Number.isFinite(value) && value >= 0 && value <= 5 && Number.isInteger(value * 10));
const validRatingTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;

function mergeRating(ratings, key, value, updated) {
  if (ratings[key] && ratings[key].updated >= updated) return false;
  ratings[key] = { value, updated };
  return true;
}

function mergePulledRatings(ratings, matches, items) {
  let changed = false;
  for (const item of items) {
    const key = `${item?.type}:${item?.tmdb_id}`, updated = Date.parse(item?.updated_at);
    if (!matches.has(key) || !validRatingTime(updated)) continue;
    if (validRating(item.rating)) changed = mergeRating(ratings, key, item.rating, updated) || changed;
    for (const [season, rating] of Object.entries(item.season_ratings || {})) {
      const seasonKey = `${key}:s${season}`;
      const value = rating && typeof rating === 'object' ? rating.overall : rating;
      if (parseTitleKey(seasonKey) && validRating(value)) changed = mergeRating(ratings, seasonKey, value, updated) || changed;
    }
  }
  return changed;
}

module.exports = { validRating, validRatingTime, mergeRating, mergePulledRatings };
