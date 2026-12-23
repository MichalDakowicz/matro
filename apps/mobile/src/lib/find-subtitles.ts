// What "Find subtitles" shows: the shapes the server answers with and the words for each result and failure.
import type { SubtitleKind } from './admin';

export type FoundSubtitle = { token: string; name: string; language: string; kind: SubtitleKind; exact?: boolean };
export type Searched = { title: string; year: number | null; season: number | null; episode: number | null; language: string };
export type AddedTrack = { id: number; name: string; language: string; kind?: string };
export type SubtitleAccount = { enabled: boolean; account: { name: string; refused: boolean } | null; quota: { remaining: number; allowed: number | null; resetAt: number | null } | null };

export const supportsFindSubtitles = (data: { features?: string[] }) => !!data.features?.includes('findSubtitles');

export const resultMeta = (result: FoundSubtitle, language: string) =>
  [language, result.exact ? 'Made for this file' : '', result.kind === 'sdh' ? 'SDH' : result.kind === 'forced' ? 'Forced' : ''].filter(Boolean).join(' · ');

export function nothingFound(searched: Searched | undefined, language: string) {
  if (!searched) return 'No subtitles found.';
  const episode = searched.season != null && searched.episode != null ? ` S${searched.season} E${searched.episode}` : '';
  return `No subtitles found for “${searched.title}”${searched.year ? ` (${searched.year})` : ''}${episode}, ${language}.`;
}

export const OFFLINE_SEARCH = 'Search needs a connection. You can still add a file.';

export type SearchProblem = { text: string; retry?: boolean; signIn?: boolean; settings?: boolean };
/** What a failed search or add says, and what the person can do about it. `owner` is the head account. */
export function searchProblem(error: unknown, owner: boolean): SearchProblem {
  const { message = '', status, code, resetAt } = (error ?? {}) as { message?: string; status?: number; code?: string; resetAt?: number };
  if (!status) return { text: OFFLINE_SEARCH, retry: true };
  if (code === 'search-off') return { text: owner
    ? 'OpenSubtitles search is off on this server. To turn it on, set MATRO_OPENSUBTITLES_KEY on the server and restart it.'
    : 'OpenSubtitles search is off on this server. Only the head account can turn it on.' };
  if (code === 'limit-reached') return { text: resetAt ? `${message} It frees up ${new Date(resetAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : message, signIn: owner };
  if (code === 'account-needed') return { text: message, signIn: owner };
  if (code === 'account-limit') return { text: message };
  return { text: message, retry: true, settings: owner && (code === 'unreachable' || code === 'key-refused') };
}
