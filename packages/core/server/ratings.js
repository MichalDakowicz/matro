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

const scoresEqual = (a, b) => ratingFields.every(field => a?.[field] === b[field]);
function cachePulledItem(item, previous) {
  const ratings = ratingScores(item.ratings ?? item.rating);
  const previousRatings = previous ? ratingScores(previous.ratings ?? previous.rating) : null;
  const ratedAt = scoresEqual(previousRatings, ratings) ? previous?.ratedAt ?? previous?.updated_at : item.updated_at;
  const season_ratings = {}, seasonRatedAt = {};
  const seasons = new Set([...Object.keys(previous?.season_ratings || {}), ...Object.keys(item.season_ratings || {})]);
  for (const season of seasons) {
    if (!parseTitleKey(`tv:1:s${season}`)) continue;
    const scores = ratingScores(item.season_ratings?.[season]);
    const before = previous?.season_ratings?.[season];
    season_ratings[season] = scores;
    seasonRatedAt[season] = before !== undefined && scoresEqual(ratingScores(before), scores)
      ? previous?.seasonRatedAt?.[season] ?? previous?.updated_at : item.updated_at;
  }
  return { ...item, ratings, ratedAt, season_ratings, seasonRatedAt };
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
    apply(key, item.ratings ?? item.rating, item.ratedAt ?? item.updated_at);
    for (const [season, rating] of Object.entries(item.season_ratings || {})) {
      const seasonKey = `${key}:s${season}`;
      if (parseTitleKey(seasonKey)) apply(seasonKey, rating, item.seasonRatedAt?.[season] ?? item.updated_at);
    }
  }
  return changed;
}

module.exports = { ratingLimit, ratingScores, storedRating, validRatingPatch, validRatingTime, mergeRating, cachePulledItem, mergePulledRatings };
