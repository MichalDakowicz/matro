// Pure parts of the Mnemo link: title keys, scorecard scales, the deep link Mnemo opens, and the account link poll.
import type { Metadata, MnemoLinkPoll, MnemoLinkStart, TitleKey } from '../../../../packages/core/client/server';

export const FIELDS = ['overall', 'story', 'acting', 'ending', 'enjoyment'] as const;
export const CATEGORIES = [['story', 'Story'], ['acting', 'Acting'], ['ending', 'Ending'], ['enjoyment', 'Enjoyment']] as const;
export type Field = typeof FIELDS[number];
/** 0 is unrated, as in Mnemo. */
export type Scores = Record<Field, number>;

const clamp = (value: number) => Math.min(5, Math.max(0, value));
/** Overall: 0 to 5 in 0.1 steps. Anything that is not a number is unrated. */
export const roundOverall = (value: number) => Number.isFinite(value) ? clamp(Math.round(value * 10) / 10) : 0;
/** Story, Acting, Ending, Enjoyment: 0 to 5 in half points. */
export const roundCategory = (value: number) => Number.isFinite(value) ? clamp(Math.round(value * 2) / 2) : 0;
export const roundField = (field: Field, value: number) => field === 'overall' ? roundOverall(value) : roundCategory(value);

/** A stored scorecard as scores; missing, null and 0 are unrated, and an older `{ value }` is its overall. */
export function scoresOf(rating?: Partial<Record<Field | 'value', number | null>> | null): Scores {
  const read = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };
  return Object.fromEntries(FIELDS.map(field => [field, read(field === 'overall' ? rating?.overall ?? rating?.value : rating?.[field])])) as Scores;
}
/** The "Average" buttons: mean of the rated values to 0.1, or null when none are rated. Never applied on its own. */
export function average(values: number[]) {
  const used = values.filter(value => value > 0);
  return used.length ? parseFloat((used.reduce((sum, value) => sum + value, 0) / used.length).toFixed(1)) : null; // toFixed like Mnemo's Auto-calc: 3.0 and 3.1 give 3.0
}
/** Season numbers with a stored rating under a show key (`tv:1399:s2` gives 2; season 0 counts). */
export const ratedSeasons = (key: string, ratings?: Record<string, unknown>) => Object.keys(ratings ?? {}).filter(other => other.startsWith(`${key}:s`)).map(other => Number(other.slice(key.length + 2))).filter(Number.isInteger);
/** Seasons to rate, as Mnemo lists them: 1 up to the last of TMDB's count, the owned seasons and any rated season, gaps filled. */
export const seasonList = (seasonCount: unknown, owned: number[], rated: number[]) => Array.from({ length: Math.max(0, Number(seasonCount) || 0, ...rated, ...owned) }, (_, i) => i + 1);
/** Tapping the score already set clears it. */
export const toggleTick = (current: number, value: number) => current === value ? 0 : value;

const isShowTitle = (key: string) => /^tv:\d+$/.test(key);
/** `movie:603`, `tv:1399`, season `tv:1399:s1`. A title without a TMDB match has no key and is outside the link. */
export function titleKeyFor(meta: Pick<Metadata, 'tmdbId' | 'type'> | undefined, show: boolean, season?: number): TitleKey | null {
  const id = Number(meta?.tmdbId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const type = meta?.type === 'movie' || meta?.type === 'tv' ? meta.type : show ? 'tv' : 'movie';
  if (season !== undefined) return type === 'tv' && Number.isInteger(season) && season >= 0 && season <= 999 ? `tv:${id}:s${season}` : null;
  return `${type}:${id}`;
}

/** The scores on the featured reel: TMDB's, then your own Mnemo overall when you have rated the title. One that is missing is left out. */
export function reelScores(tmdb: number | undefined, ratings: Record<string, unknown> | undefined, meta: Pick<Metadata, 'tmdbId' | 'type'> | undefined, show: boolean) {
  const key = titleKeyFor(meta, show), mine = key ? scoresOf(ratings?.[key] as Parameters<typeof scoresOf>[0]).overall : 0, theirs = tmdb && tmdb > 0 ? tmdb : 0;
  const parts = [theirs ? `TMDB ${theirs.toFixed(1)}` : '', mine ? `Mnemo ${mine.toFixed(1)}` : ''].filter(Boolean);
  return parts.length ? { text: parts.join(' · '), label: [theirs ? `TMDB rating ${theirs.toFixed(1)}` : '', mine ? `Your Mnemo rating ${mine.toFixed(1)} out of 5` : ''].filter(Boolean).join(', ') } : null;
}

export type TitleLink = { type: 'movie' | 'tv'; tmdbId: number; season?: number; key: `movie:${number}` | `tv:${number}` };
/** `matro://title/movie/603`, `matro://title/tv/1399`, `matro://title/tv/1399/s2` (what Mnemo's "Watch in Matro" opens). Anything else is null. */
export function parseTitleLink(url: string | null | undefined): TitleLink | null {
  const match = /^matro:\/\/\/?title\/(movie|tv)\/(\d{1,9})(?:\/s(\d{1,3}))?\/?(?:[?#].*)?$/i.exec((url ?? '').trim());
  if (!match) return null;
  const type = match[1].toLowerCase() as 'movie' | 'tv', tmdbId = Number(match[2]), season = match[3] === undefined ? undefined : Number(match[3]);
  if (tmdbId <= 0 || season !== undefined && type !== 'tv') return null;
  return { type, tmdbId, season, key: `${type}:${tmdbId}` };
}
/** Fields a person edited since the last save, as the partial scorecard to send: zero clears (null), and a show title only takes its overall. */
export function dirtyBody(key: TitleKey, dirty: Partial<Scores>): Partial<Record<Field, number | null>> {
  const allowed: readonly Field[] = isShowTitle(key) ? ['overall'] : FIELDS;
  return Object.fromEntries(allowed.filter(field => dirty[field] !== undefined).map(field => [field, dirty[field] || null]));
}

/** A server-supplied link is opened only when it is plain http(s) with a host and no credentials; anything else (javascript:, intent:, file:, junk, undefined) is null. */
export function safeWebUrl(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/i.test(text) ? text : null;
}
const parts = (key: string) => /^(movie|tv):(\d{1,9})(?::s\d{1,3})?$/.exec(key);
/** Links built here from a title key / IMDb id, so nothing the server or metadata says can change their scheme or host. */
export const tmdbUrl = (key: string) => { const m = parts(key); return m ? `https://www.themoviedb.org/${m[1]}/${m[2]}` : null; };
export const imdbUrl = (id: unknown) => typeof id === 'string' && /^tt\d{1,12}$/.test(id) ? `https://www.imdb.com/title/${id}/` : null;
/** Where a Mnemo button goes: the app link first (always built here), the web page when the app is not installed (null when the server gave no usable address). */
export const mnemoTitleUrls = (webUrl: unknown, key: TitleKey) => {
  const m = parts(key), root = safeWebUrl(webUrl)?.replace(/[?#].*$/, '').replace(/\/+$/, '') ?? null;
  return { app: m ? `mnemo://title/${m[1]}/${m[2]}` : null, web: m && root ? `${root}/title/${m[1]}/${m[2]}` : null };
};
/** The server dropped this suggestion request because a newer one replaced it. Not a failure. */
export const suggestionsSuperseded = (error: unknown) => !!error && typeof error === 'object' && (error as { status?: unknown }).status === 409 && (error as { code?: unknown }).code === 'suggestions-superseded';

// ---- the account link: start, poll every two seconds, until Mnemo approves ------------------------------------------
export const POLL_MS = 2000;
export type LinkState =
  | { phase: 'idle'; note?: string }
  | { phase: 'waiting'; link: MnemoLinkStart; note?: string }
  | { phase: 'expired'; link: MnemoLinkStart }
  | { phase: 'linked' }
  | { phase: 'error'; message: string };
/** The code's own deadline, whatever the poll says (a dropped connection must not wait on a dead code). */
export const isExpired = (link: Pick<MnemoLinkStart, 'expiresAt'>, now = Date.now()) => { const at = Date.parse(link.expiresAt); return Number.isFinite(at) && at <= now; };
export type LinkEvent =
  | { type: 'started'; link: MnemoLinkStart; note?: string }
  | { type: 'check' }
  | { type: 'poll'; result: MnemoLinkPoll }
  | { type: 'pollError'; status?: number; code?: string; message: string };
/** `next`: poll again in POLL_MS, ask for a fresh code (the state carries the note to show), or stop. */
export type LinkStep = { state: LinkState; next: 'poll' | 'restart' | 'stop' };

export function stepLink(state: LinkState, event: LinkEvent, now = Date.now()): LinkStep {
  if (event.type === 'started') return { state: { phase: 'waiting', link: event.link, note: event.note }, next: 'poll' };
  if (state.phase !== 'waiting') return { state, next: 'stop' };
  const expired: LinkStep = { state: { phase: 'expired', link: state.link }, next: 'stop' };
  if (event.type === 'check') return isExpired(state.link, now) ? expired : { state, next: 'poll' };
  if (event.type === 'poll') {
    if (event.result.status === 'linked') return { state: { phase: 'linked' }, next: 'stop' };
    if (event.result.status === 'expired') return { state: { phase: 'expired', link: state.link }, next: 'stop' };
    return { state, next: 'poll' };
  }
  // Someone else claimed the code: only a new one helps.
  if (event.status === 409 || event.code === 'mnemo-claim-lost') return { state: { phase: 'idle', note: 'That code was already used. Here is a new one.' }, next: 'restart' };
  if (isExpired(state.link, now)) return expired;
  // Rate limits, a dropped connection and a server hiccup are retried; any other refusal ends the wait.
  if (event.status === undefined || event.status === 429 || event.status >= 500) return { state, next: 'poll' };
  return { state: { phase: 'error', message: event.message }, next: 'stop' };
}
