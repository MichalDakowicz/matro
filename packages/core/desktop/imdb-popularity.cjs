const fs = require('node:fs/promises');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGunzip, gunzipSync } = require('node:zlib');

const ratingsSource = 'https://datasets.imdbws.com/title.ratings.tsv.gz';
const day = 24 * 60 * 60 * 1000;
const titleId = value => /^tt\d{7,12}$/.test(value || '') ? Number(value.slice(2)) : null;
const scoreOf = item => item.imdbPopularity ?? -Infinity;
const byImdbPopularity = (a, b) => scoreOf(b) - scoreOf(a);

async function weeklyRanks(file) {
  const contents = await fs.readFile(file);
  const input = (file.endsWith('.gz') ? gunzipSync(contents) : contents).toString('utf8').trim();
  const rows = input.startsWith('[') ? JSON.parse(input) : input.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const ranks = new Map();
  let latest = '';
  for (const row of rows) {
    const id = titleId(row?.titleId), date = row?.date, rank = row?.rank;
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(rank) || rank < 1 || date < latest) continue;
    if (date > latest) { ranks.clear(); latest = date; }
    ranks.set(id, -rank);
  }
  return ranks;
}

async function lifetimeVotes(request, url) {
  const response = await request(new URL(url));
  if (!response.ok || !response.body) throw new Error('IMDb ratings are unavailable.');
  const votes = new Map();
  const record = line => {
    const [id, , count] = line.trimEnd().split('\t');
    const key = titleId(id), number = Number(count);
    if (key && count && Number.isSafeInteger(number) && number >= 0) votes.set(key, number);
  };
  await pipeline(Readable.fromWeb(response.body), createGunzip().setEncoding('utf8'), async input => {
    let remainder = '';
    for await (const chunk of input) {
      const lines = (remainder + chunk).split('\n');
      remainder = lines.pop();
      for (const line of lines) record(line);
    }
    if (remainder) record(remainder);
  });
  return votes;
}

function cachedScores(load) {
  let scores, expires = 0, pending;
  return async () => {
    if (expires <= Date.now()) {
      pending ??= load().then(result => { scores = result; expires = Date.now() + day; })
        .catch(() => { expires = Date.now() + 5 * 60_000; }).finally(() => { pending = null; });
      await pending;
    }
    return scores;
  };
}

function createImdbPopularity({ request, tvmeterPath, moviemeterPath, ratingsURL = ratingsSource }) {
  const weekly = {
    show: tvmeterPath ? cachedScores(() => weeklyRanks(tvmeterPath)) : undefined,
    movie: moviemeterPath ? cachedScores(() => weeklyRanks(moviemeterPath)) : undefined
  };
  const votes = ratingsURL && cachedScores(() => lifetimeVotes(request, ratingsURL));
  async function ranking(kind) {
    const week = await weekly[kind]?.();
    const scores = week?.size ? week : await (votes ? votes() : undefined);
    if (scores?.size) return id => scores.get(titleId(id));
  }
  return {
    ranking,
    async annotate(items, kind = 'show') {
      if (!items.some(item => item.imdbId)) return;
      const score = await ranking(kind);
      if (!score) return;
      for (const item of items) {
        const rank = score(item.imdbId);
        if (rank !== undefined) item.imdbPopularity = rank;
      }
    }
  };
}

module.exports = { createImdbPopularity, byImdbPopularity };
