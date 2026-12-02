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
  return used.length ? Math.round(used.reduce((sum, value) => sum + value, 0) / used.length * 10) / 10 : null;
}
/** Tapping the score already set clears it. */
export const toggleTick = (current: number, value: number) => current === value ? 0 : value;

const isShowTitle = (key: string) => /^tv:\d+$/.test(key);
/** What is sent for one key: the whole scorecard (null clears a score). A show's title carries only its overall; Mnemo rejects categories there. */
export function ratingBody(key: TitleKey, scores: Scores): Partial<Record<Field, number | null>> {
  return Object.fromEntries((isShowTitle(key) ? ['overall'] as const : FIELDS).map(field => [field, scores[field] || null]));
}

/** `movie:603`, `tv:1399`, season `tv:1399:s1`. A title without a TMDB match has no key and is outside the link. */
export function titleKeyFor(meta: Pick<Metadata, 'tmdbId' | 'type'> | undefined, show: boolean, season?: number): TitleKey | null {
  const id = Number(meta?.tmdbId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const type = meta?.type || (show ? 'tv' : 'movie');
  if (season !== undefined) return type === 'tv' && Number.isInteger(season) && season >= 0 && season <= 999 ? `tv:${id}:s${season}` : null;
  return `${type}:${id}`;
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
/** Where a Mnemo button goes: the app link first, the web page when the app is not installed. */
export const mnemoTitleUrls = (webUrl: string, key: TitleKey) => {
  const [type, id] = key.split(':');
  return { app: `mnemo://title/${type}/${id}`, web: `${webUrl.replace(/\/+$/, '')}/title/${type}/${id}` };
};

// ---- the account link: start, poll every two seconds, until Mnemo approves ------------------------------------------
export const POLL_MS = 2000;
export type LinkState =
  | { phase: 'idle'; note?: string }
  | { phase: 'waiting'; link: MnemoLinkStart; note?: string }
  | { phase: 'expired'; link: MnemoLinkStart }
  | { phase: 'linked' }
  | { phase: 'error'; message: string };
export type LinkEvent =
  | { type: 'started'; link: MnemoLinkStart; note?: string }
  | { type: 'poll'; result: MnemoLinkPoll }
  | { type: 'pollError'; status?: number; code?: string; message: string };
/** `next`: poll again in POLL_MS, ask for a fresh code (the state carries the note to show), or stop. */
export type LinkStep = { state: LinkState; next: 'poll' | 'restart' | 'stop' };

export function stepLink(state: LinkState, event: LinkEvent): LinkStep {
  if (event.type === 'started') return { state: { phase: 'waiting', link: event.link, note: event.note }, next: 'poll' };
  if (state.phase !== 'waiting') return { state, next: 'stop' };
  if (event.type === 'poll') {
    if (event.result.status === 'linked') return { state: { phase: 'linked' }, next: 'stop' };
    if (event.result.status === 'expired') return { state: { phase: 'expired', link: state.link }, next: 'stop' };
    return { state, next: 'poll' };
  }
  // Someone else claimed the code: only a new one helps.
  if (event.status === 409 || event.code === 'mnemo-claim-lost') return { state: { phase: 'idle', note: 'That code was already used. Here is a new one.' }, next: 'restart' };
  // Rate limits, a dropped connection and a server hiccup are retried; any other refusal ends the wait.
  if (event.status === undefined || event.status === 429 || event.status >= 500) return { state, next: 'poll' };
  return { state: { phase: 'error', message: event.message }, next: 'stop' };
}
