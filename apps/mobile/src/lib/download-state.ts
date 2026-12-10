// Pure pieces of the Downloads screen: server shapes, the "already sent" set and the reconnect clock.
import { reconnectDelay, temporaryError } from '../../../../packages/core/client/download-rules.js';

export type Job = { id: string; hash: string; title: string; phase: string; kind?: string; season?: number; episode?: number; error?: string; banner?: string; finalRoot?: string; seed?: boolean; selected?: number; skipped?: number };
export type Transfer = { hash: string; name: string; progress: number; state: string; speed: number; banner?: string; savePath: string; temporaryPath?: string };
export type Release = { hash: string | null; selectionId?: string; title?: string; releaseTitle?: string; quality: string; size: string; type?: string; codec?: string; seeds?: number | null; peers?: number | null; provider?: string; audioHint?: string; subtitleHint?: string; season?: number | null; episode?: number | null; absoluteEpisode?: number; pack?: boolean; downloadKind?: string; canChooseDownloadKind?: boolean };
export type Title = { id: string; title: string; year: string; tmdbId?: string | number; imdbId?: string; language?: string; overview?: string; summary?: string; genres?: string[]; status?: string; poster?: string; torrents?: Release[]; indexed?: boolean };
export type Config = { seeding?: boolean | null; server?: { username: string; passwordSaved?: boolean; storage?: { movieRoot?: string; showRoot?: string } } | null };
export type SeasonPack = Release & { packId?: string; verified?: boolean };
export type SeasonDownload = { season: number; from: number | null; expected: number; coverage: number; nextPage: number | null; pack: SeasonPack | null; packs?: SeasonPack[]; warning?: string; batch: { id: string; group: string; quality: string; count: number } | null };
export type SendBody = { hash?: string | null; selectionId?: string; seasonDownloadId?: string; seasonPackId?: string; magnet?: string; title?: string; year?: string; season?: string; kind?: string; downloadKind?: string };
export type SendResult = { hash?: string; duplicate?: boolean; queued?: boolean | string[]; duplicates?: string[] };

export const sendKey = (body: SendBody) => body.seasonDownloadId || body.seasonPackId || body.hash || body.selectionId || body.magnet || '';

/** Sent keys, each with the torrent hash it resolved to, so removing that download frees its buttons again. */
export type Sent = ReadonlyMap<string, string>;
export function markSent(sent: Sent, body: SendBody, result: SendResult): Sent {
  const next = new Map(sent), hash = result.hash || body.hash || '';
  for (const key of [body.hash, body.selectionId, body.seasonDownloadId, body.seasonPackId]) if (key) next.set(key, body.seasonDownloadId ? '' : hash);
  if (result.hash) next.set(result.hash, result.hash);
  if (body.seasonDownloadId) for (const episode of [...(Array.isArray(result.queued) ? result.queued : []), ...(result.duplicates || [])]) next.set(episode, episode);
  return next;
}
export const forgetSent = (sent: Sent, removed: string): Sent => new Map([...sent].filter(([key, hash]) => key !== removed && hash !== removed));
export const isSent = (sent: Sent, release: { hash?: string | null; selectionId?: string }) => !!(release.hash && sent.has(release.hash) || release.selectionId && sent.has(release.selectionId));

/** On the phone a request that never got an answer has no status: that is a dropped connection too. */
export const isTemporary = (error: unknown) => {
  if (temporaryError(error)) return true;
  const status = (error as { status?: number } | null)?.status;
  return error instanceof Error && (status === undefined || status === 408 || status === 429 || status >= 500);
};
/** One run at a time; calls made meanwhile share a single follow-up, and the older run learns its answer is outdated. */
export function createCoalescer(task: (superseded: () => boolean) => Promise<void>) {
  let current: Promise<void> | null = null, queued = false;
  const run = () => {
    if (current) { queued = true; return current; }
    current = (async () => {
      try { do { queued = false; await task(() => queued); } while (queued); }
      finally { current = null; }
    })();
    return current;
  };
  return { run, busy: () => !!current };
}

export type SeedAnswer = { seed: boolean; rememberSeed: boolean } | null;
/** What a send carries about seeding. The host is asked again each time: a saved choice is applied there, so nothing is sent. */
export async function seedFields(fetchConfig: () => Promise<Config>, ask: () => Promise<SeedAnswer>): Promise<Partial<NonNullable<SeedAnswer>> | null> {
  return typeof (await fetchConfig()).seeding === 'boolean' ? {} : ask();
}
/** A new page of results repeats the submitted query, whatever has been typed since. */
export const queryFor = (page: number, typed: string, submitted: string, refresh = page === 1) => {
  const value = refresh ? typed.trim() : submitted;
  return { value, changed: !!value && value !== submitted };
};
export function createBackoff(now = () => Date.now()) {
  let failures = 0, next = 0;
  return {
    due: () => now() >= next,
    fail: () => { next = now() + reconnectDelay(++failures); },
    reset: () => { failures = 0; next = 0; }
  };
}

/** Preparation jobs first, then running transfers; finished ones go under Done. */
export function splitActivity(jobs: Job[], transfers: Transfer[]) {
  const pending = jobs.filter(job => !['ready', 'complete'].includes(job.phase));
  const known = transfers.filter(item => !pending.some(job => job.hash === item.hash));
  return { pending, active: known.filter(item => item.progress < 1), done: known.filter(item => item.progress >= 1) };
}

export const RELEASE_FILTERS = [['quality', 'Resolution', 'Any resolution'], ['audioHint', 'Audio hint', 'Any audio'], ['subtitleHint', 'Subtitle hint', 'Any subtitles']] as const;
export type ReleaseFilter = Partial<Record<(typeof RELEASE_FILTERS)[number][0], string>>;
export const filterValues = (releases: Release[], field: keyof ReleaseFilter) => [...new Set(releases.map(item => item[field] || '').filter(value => value && value !== 'Unknown'))].sort();
export const filterReleases = (releases: Release[], filter: ReleaseFilter) => releases.filter(item => RELEASE_FILTERS.every(([field]) => !filter[field] || item[field] === filter[field]));
