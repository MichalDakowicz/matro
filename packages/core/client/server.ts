// Portable native client. Sessions are supplied by the platform's secure storage;
// media requests carry the same revocable bearer session as API requests.

import { fetchWithDeadline } from './offline-rules.js';
import { candidates } from './server-address.js';
export { fetchWithDeadline } from './offline-rules.js';
export { candidates };

export type MatroUser = { id: number; accountKey?: string; legacyScope?: true; username: string; role: string };
export type Status = { setup: boolean; user: MatroUser | null; api?: number };
/** Servers up to 0.7.12 send no `api` level: no batch progress, preference patches, stream or offline quality,
 * audio delay, remote devices or request decisions. Clients keep the old request shapes and hide those features for them. */
export const legacyServer = (value: { api?: number } | null | undefined) => !((value?.api ?? 0) >= 2);

export class ServerError extends Error {
  status?: number;
  code?: string;
  /** When a refused allowance frees up, in epoch milliseconds. */
  resetAt?: number;
  constructor(message: string, status?: number, code?: string, resetAt?: number) { super(message); this.status = status; this.code = code; this.resetAt = resetAt; }
}
/** A 401, or the server saying the signed-in account differs from the one this client opened. Other 409s are ordinary refusals. */
export const accountChanged = (error: unknown) => error instanceof ServerError && (error.status === 401 || error.status === 409 && error.code === 'account-changed');

let tokenStorage: { get: (base: string) => Promise<string | null>; set: (base: string, token: string | null) => Promise<void> } | null = null;
export function configureTokenStorage(storage: NonNullable<typeof tokenStorage>) { tokenStorage = storage; }
export async function mediaHeaders(base: string): Promise<Record<string, string>> {
  const token = await tokenStorage?.get(base);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function request(base: string, path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; accountId?: number; beforeFetch?: () => void } = {}, ms = 15000) {
  const headers = {
    'x-matro': '1',
    'x-matro-client': 'native',
    ...(init.accountId === undefined ? {} : { 'x-matro-account': String(init.accountId) }),
    ...await mediaHeaders(base),
    ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
  };
  // `beforeFetch` runs after the awaited token lookup, right before traffic, so a guard there sees the network the request will use.
  const json = await fetchWithDeadline(signal => {
    init.beforeFetch?.();
    return fetch(base + path, {
      method: init.method ?? 'GET',
      credentials: 'include',
      signal,
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  }, async res => {
    const json = await res.json().catch(error => {
      if (error instanceof SyntaxError) return null;
      if (!res.ok) throw new ServerError(`Server answered ${res.status}.`, res.status);
      throw error;
    });
    if (!res.ok) throw new ServerError(json?.error ?? `Server answered ${res.status}.`, res.status, json?.code, json?.resetAt);
    return json;
  }, { signal: init.signal, requestMs: ms, bodyMs: ms });
  if (json?.token) await tokenStorage?.set(base, json.token);
  return json;
}

/** Finds a working address for what the person typed and proves it is a Matro server. */
export async function connect(input: string): Promise<{ base: string; status: Status }> {
  const list = candidates(input);
  if (!list.length) throw new ServerError('Enter your server address.');
  let answered: ServerError | undefined;
  for (const base of list) {
    try {
      const status = await request(base, '/api/status');
      if (status && typeof status.setup === 'boolean') return { base, status };
    } catch (error) {
      if (error instanceof ServerError && error.status) answered = error; // The server replied: keep its own message.
      /* try the next scheme */
    }
  }
  throw answered ?? new ServerError("Couldn't reach a Matro server at that address.");
}

const sessionExchanges = new Map<string, Promise<void>>();
async function ensureNativeSession(base: string) {
  if (!tokenStorage || await tokenStorage.get(base)) return;
  if (!sessionExchanges.has(base)) sessionExchanges.set(base, request(base, '/api/session/native', { method: 'POST', body: {} }).then(() => {}).finally(() => sessionExchanges.delete(base)));
  await sessionExchanges.get(base);
}
export const status = async (base: string): Promise<Status> => {
  const value: Status = await request(base, '/api/status');
  if (value.user) await ensureNativeSession(base);
  return value;
};
export const login = (base: string, username: string, password: string): Promise<{ user: MatroUser }> =>
  request(base, '/api/login', { method: 'POST', body: { username, password } });
export const signup = (base: string, code: string, username: string, password: string): Promise<{ user: MatroUser }> =>
  request(base, '/api/signup', { method: 'POST', body: { code, username, password } });
export const logout = async (base: string): Promise<unknown> => {
  try { return await request(base, '/api/logout', { method: 'POST' }); }
  finally { await tokenStorage?.set(base, null); }
};

export type RequestKind = 'movie' | 'series' | 'season';
export type MovieRequest = {
  id: number; title: string; year: number | null; kind: RequestKind; season: number | null; tmdbId: number | null;
  status: 'pending' | 'handled'; outcome?: 'pending' | 'ready' | 'declined' | 'handled'; groupId: string | null; isNew: boolean;
  created: number; requester: string | null;
};
export type MovieRequests = { pending: MovieRequest[]; handled: MovieRequest[]; alertsConfigured?: boolean; canRemove?: boolean; tmdb?: boolean };
export type RequestDraft = { title: string; year?: string; kind: RequestKind; season?: number; tmdbId?: number };
export type TitleChoice = { id: number; title: string; year: string | null; overview: string; thumb: string | null };
export const movieRequests = (base: string, owner: boolean): Promise<MovieRequests> =>
  request(base, owner ? '/api/admin/movie-requests' : '/api/movie-requests');
export const sendMovieRequest = (base: string, draft: RequestDraft): Promise<{ request: MovieRequest; duplicate: boolean }> =>
  request(base, '/api/movie-requests', { method: 'POST', body: draft });
export const searchRequestTitles = async (base: string, kind: RequestKind, query: string): Promise<TitleChoice[]> =>
  (await request(base, `/api/movie-requests/search?kind=${kind === 'movie' ? 'movie' : 'show'}&query=${encodeURIComponent(query)}`)).results;
export const markMovieRequestHandled = (base: string, id: number, declined = false): Promise<{ request: MovieRequest }> =>
  request(base, `/api/admin/movie-requests/${id}`, { method: 'PATCH', body: declined ? { declined: true } : undefined });
export const removeMovieRequest = (base: string, id: number): Promise<unknown> =>
  request(base, `/api/movie-requests/${id}`, { method: 'DELETE' });
// Viewers and the head account register their phones on different routes.
const movieRequestDevicePath = (owner: boolean) => owner ? '/api/admin/movie-requests/device' : '/api/movie-requests/device';
export const registerMovieRequestDevice = (base: string, token: string, owner: boolean): Promise<{ registration: string }> =>
  request(base, movieRequestDevicePath(owner), { method: 'PUT', body: { token } });
export const unregisterMovieRequestDevice = (base: string, owner: boolean): Promise<unknown> =>
  request(base, movieRequestDevicePath(owner), { method: 'DELETE' });
export const testMovieRequestAlert = (base: string, owner: boolean): Promise<unknown> =>
  request(base, movieRequestDevicePath(owner) + '/test', { method: 'POST' });

export type Item = { id: string; groupId: string; title: string; group: string; kind: string; season: number | null; episode: number | null; prelude?: boolean; format: string; root?: string; path?: string; added?: number; editionGroup?: string; episodeEditionGroup?: string; editionLabel?: string; size?: number; seasonGroup?: string; duration?: number | null; sourceRevision?: string };
export type Progress = { position: number; duration: number; completed?: boolean; hidden?: boolean; manual?: boolean; updated: number };
export type Metadata = { tmdbId?: number; imdbId?: string | null; type?: 'movie' | 'tv'; collection?: { id: number; name: string }; title?: string; poster?: string; backdrop?: string; overview?: string; tagline?: string; year?: string | number; genres?: string[]; runtime?: number; rating?: number; votes?: number; people?: string[]; peopleLabel?: string; cast?: { name: string; role?: string; photo?: string }[]; episodes?: Record<string, Record<string, { name?: string; overview?: string; still?: string; runtime?: number }>>; companies?: string[]; producers?: string[]; writers?: string[]; directors?: string[]; music?: string[]; cinematography?: string[]; countries?: string[]; budget?: number; revenue?: number };
export type TrackChoice = { language: string; title: string; codec?: string; channels?: number };
export type TrackPreference = { audio?: TrackChoice | null; subtitle?: TrackChoice | null; off?: boolean; delay?: number; audioDelay?: number; size?: number; /** Added subtitles by item ID: see track-preferences. */ added?: Record<string, number | TrackChoice | null>; /** This title's entry of `added`, from choiceFor. */ pinned?: number | TrackChoice };
export type TrackDefaults = { audio?: string; subtitles?: 'off' | 'forced' | 'always'; subtitleLanguage?: string };
export type Preferences = { autoplay?: boolean; autoSkip?: boolean; volume?: number; nearEndMinutes?: number; tracks?: Record<string, TrackPreference>; /** The edition each title plays: an item ID per edition group. */ editions?: Record<string, string>; trackDefaults?: TrackDefaults; [key: string]: unknown };
export type Segment = { type: 'intro' | 'outro' | 'recap'; start: number; end: number; source: 'manual' | 'automatic' };
export type ScannerStatus = { ready: number; total: number; message: string; complete?: boolean };
export type LibraryScanStatus = { scanning: boolean; lastScanAt: number | null; errors: { folder: string; error: string }[] };
export type Library = { api?: number; features?: string[]; scanStatus?: LibraryScanStatus; markers?: Record<string, Segment[]>; scanner?: ScannerStatus; user: MatroUser; items: Item[]; folders?: string[]; progress: Record<string, Progress>; preferences: Preferences; metadata: Record<string, Metadata>; catalogRevision?: string; movieRequestsEnabled?: boolean; movieRequestPushEnabled?: boolean; metadataEnabled?: boolean; requestUpdates?: { id: number; title: string; outcome: 'ready' | 'declined' }[]; mnemo?: MnemoStatus; ratings?: Record<string, Rating>; whatToWatchEnabled?: boolean };
export type Track = { index: number; language: string; title: string; bitmap?: boolean; text?: boolean; codec?: string; channels?: number; default?: boolean; sidecar?: boolean; uploaded?: boolean; found?: boolean };
export type Info = { duration: number; bitrate?: number; directPlay: boolean; mkvDirect?: boolean; hdrToneMap?: boolean; video?: { codec: string; height: number; width: number } | null; chapters?: { start: number; title: string }[]; audio: Track[]; embedded: Track[]; uploaded: { id: number; language: string; name: string; kind?: string; /** Found online by this account. */ found?: boolean }[]; files?: { id: number; language: string; title: string; codec: string; forced: boolean; sdh: boolean }[] };
export const library = async (base: string, accountId?: number): Promise<Library> => { await ensureNativeSession(base); return request(base, '/api/library', { accountId }); };

export type TitleKey = `movie:${number}` | `tv:${number}` | `tv:${number}:s${number}`;
export type RatingScores = { overall: number | null; story: number | null; acting: number | null; ending: number | null; enjoyment: number | null };
export type Rating = RatingScores & { updated: number };
export type MnemoStatus = { enabled: boolean; linked: boolean; name: string | null; lastSync: string | null; webUrl: string };
export type MnemoLinkStart = { code: string; approveUrl: string; expiresAt: string };
export type MnemoLinkPoll = { status: 'pending' | 'expired' } | ({ status: 'linked' } & MnemoStatus);
export type MnemoTitle = MnemoStatus & { key: TitleKey; rating: Rating | null };
export type DiscoverPick = { key: `movie:${number}` | `tv:${number}`; title: string; year: number | null; reason: string };
export type OwnedPick = Omit<DiscoverPick, 'key'> & { key: DiscoverPick['key'] | `local:${string}`; itemId: string };
export type WatchSuggestions = { picks: OwnedPick[]; discover: DiscoverPick[]; source: 'ollama' | 'fallback'; cached: boolean; generatedAt: string; canSearchDownloads: boolean; canRequest: boolean };
export const mnemoStatus = (base: string, accountId: number): Promise<MnemoStatus> =>
  request(base, '/api/mnemo', { accountId });
export const startMnemoLink = (base: string, accountId: number): Promise<MnemoLinkStart> =>
  request(base, '/api/mnemo/link', { method: 'POST', accountId });
export const pollMnemoLink = (base: string, accountId: number): Promise<MnemoLinkPoll> =>
  request(base, '/api/mnemo/link/poll', { method: 'POST', accountId });
export const unlinkMnemo = (base: string, accountId: number): Promise<MnemoStatus & { remoteRevoked: boolean | null }> =>
  request(base, '/api/mnemo/link', { method: 'DELETE', accountId });
export const mnemoTitle = (base: string, accountId: number, key: TitleKey): Promise<MnemoTitle> =>
  request(base, `/api/mnemo/title/${encodeURIComponent(key)}`, { accountId });
export const putRating = (base: string, accountId: number, key: TitleKey, patch: Partial<Rating>): Promise<{ key: TitleKey; rating: Rating }> =>
  request(base, `/api/ratings/${encodeURIComponent(key)}`, { method: 'PUT', body: patch, accountId });
export const resolveTitle = (base: string, accountId: number, key: TitleKey): Promise<{ key: TitleKey; itemIds: string[] }> =>
  request(base, `/api/resolve/${encodeURIComponent(key)}`, { accountId });
export const whatToWatch = (base: string, accountId: number, options?: { another?: boolean; exclude?: string[] }): Promise<WatchSuggestions> =>
  request(base, '/api/what-to-watch', { method: 'POST', body: options, accountId }, 35000);

export const inspect = (base: string, id: string, signal?: AbortSignal, ms?: number, beforeFetch?: () => void): Promise<Info> =>
  request(base, `/api/items/${encodeURIComponent(id)}/info`, { signal, beforeFetch }, ms);
export const writeWatchState = (base: string, accountId: number, body: { progress?: Record<string, Progress>; preferences?: Preferences | { tracks: null } }): Promise<{ progress?: Record<string, Progress> }> =>
  request(base, '/api/state', { method: 'PUT', body, accountId });
export const changeProgress = (base: string, accountId: number, id: string, body: { dismiss: true; dismissedAt?: number } | { completed: boolean; checkpoint?: Progress }): Promise<{ progress: Record<string, Progress> }> =>
  request(base, `/api/items/${encodeURIComponent(id)}/progress`, { method: 'PATCH', body, accountId });
export async function changeProgressMany(base: string, accountId: number, ids: string[], completed: boolean, legacy = false): Promise<{ progress: Record<string, Progress> }> {
  if (!legacy) return request(base, '/api/progress', { method: 'PATCH', body: { ids, completed }, accountId });
  // An older server has no batch route: mark each title in turn, skipping ones it no longer has, as the batch route does.
  const progress: Record<string, Progress> = {};
  for (const id of ids) {
    try { Object.assign(progress, (await changeProgress(base, accountId, id, { completed })).progress); }
    catch (error) { if (!(error instanceof ServerError && error.status === 404)) throw error; }
  }
  return { progress };
}
type PlaybackOptions = {
  position: number;
  audio?: number | null;
  burn?: number | null;
  subtitleDelay?: number;
  session?: string;
  quality?: string;
  audioDelay?: number;
  /** This client plays the original MKV itself (Android); the server says in info.mkvDirect whether the file qualifies. */
  mkv?: boolean;
  preload?: boolean;
};

export function playbackPath(id: string, info: Info, { position, audio = null, burn = null, subtitleDelay = 0, session, quality, audioDelay = 0, mkv = false, preload = false }: PlaybackOptions) {
  const root = `/api/items/${encodeURIComponent(id)}`;
  const q = new URLSearchParams();
  if (session) q.set('session', session);
  const tier = info.video && quality && quality !== 'original' ? quality : null;
  if (!tier && !audioDelay && (info.directPlay || (mkv && info.mkvDirect)) && burn === null && (audio === null || audio === info.audio[0]?.index)) return { path: root + '/direct' + (session ? '?' + q : ''), offset: 0, start: position };
  if (preload) q.set('preload', '1');
  q.set('t', String(position));
  if (audio !== null) q.set('audio', String(audio));
  if (tier) q.set('quality', tier);
  if (burn !== null) { q.set('burn', String(burn)); if (subtitleDelay) q.set('delay', String(subtitleDelay)); }
  if (audioDelay) q.set('adelay', String(audioDelay));
  return { path: root + '/transcode?' + q, offset: position, start: 0 };
}

export function playbackState(base: string, session: string, playing: boolean, buffering = false) {
  return request(base, '/api/playback/state', { method: 'POST', body: { session, playing, buffering } });
}

export function stopPlayback(base: string, session: string, keepPreload = false) {
  return request(base, '/api/playback/stop', { method: 'POST', body: { session, ...(keepPreload ? { keepPreload } : {}) } });
}
