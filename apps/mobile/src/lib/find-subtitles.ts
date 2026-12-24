// What "Find subtitles" shows: the shapes the server answers with and the words for each result and failure.
import { languageLabel } from '../../../../packages/core/client/language-names.js';
import { LANGUAGES } from './languages.ts';
import type { SubtitleKind } from './admin';

export type FoundSubtitle = { token: string; name: string; language: string; kind: SubtitleKind; exact?: boolean; region?: string | null };
export type Searched = { title: string; year: number | null; season: number | null; episode: number | null; language: string };
export type AddedTrack = { id: number; name: string; language: string; kind?: string; found?: boolean };
export type SubtitleAccount = { enabled: boolean; account: { name: string; refused: boolean } | null; quota: { remaining: number; allowed: number | null; resetAt: number | null } | null };

export const supportsFindSubtitles = (data: { features?: string[] }) => !!data.features?.includes('findSubtitles');

// The browser's Intl.DisplayNames names; Hermes has none.
const REGIONS: Record<string, string> = { 'pt-br': 'Brazilian Portuguese', 'pt-pt': 'European Portuguese', 'zh-cn': 'Chinese (China)', 'zh-tw': 'Chinese (Taiwan)', 'zh-ca': 'Chinese (Canada)', 'es-es': 'European Spanish', 'es-mx': 'Mexican Spanish' };

export const resultMeta = (result: FoundSubtitle) =>
  [REGIONS[result.region ?? ''] ?? languageLabel(result.language), result.exact ? 'Made for this file' : '', result.kind === 'sdh' ? 'SDH' : result.kind === 'forced' ? 'Forced' : ''].filter(Boolean).join(' · ');

/** The saved preference, else the device's language, else English. */
export function startLanguage(preferred: string, locale: string) {
  const device = locale.split(/[-_]/)[0].toLowerCase();
  return preferred || (LANGUAGES.some(([code]) => code === device) ? device : 'en');
}

export function nothingFound(searched: Searched | undefined) {
  if (!searched) return 'No subtitles found.';
  const { title, season, episode, year, language } = searched;
  const what = [`“${title}”`, season != null && episode != null && `S${season} E${episode}`, year && `(${year})`].filter(Boolean).join(' ');
  return `No subtitles found for ${what} in ${languageLabel(language)}.`;
}

export const OFFLINE_SEARCH = 'Finding subtitles needs a connection. You can still add a file.';
export const SEARCH_OFF = 'Subtitle search is not set up on this server.';

export type SearchProblem = { text: string; retry?: boolean; signIn?: boolean; settings?: boolean; off?: boolean };
/** What a failed search or add says, and what the person can do about it. `owner` is the head account. */
export function searchProblem(error: unknown, owner: boolean): SearchProblem {
  const { message = '', status, code, resetAt } = (error ?? {}) as { message?: string; status?: number; code?: string; resetAt?: number };
  if (!status) return { text: OFFLINE_SEARCH, retry: true };
  if (code === 'search-off') return { text: owner ? SEARCH_OFF : `${SEARCH_OFF} The server’s owner can turn it on.`, off: true };
  if (code === 'limit-reached') return { text: resetAt ? `${message} It frees up ${new Date(resetAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : message, signIn: owner };
  if (code === 'account-needed') return { text: message, signIn: owner };
  if (code === 'account-limit') return { text: message };
  return { text: message, retry: true, settings: owner && (code === 'unreachable' || code === 'key-refused') };
}

/** The choice that makes an added subtitle the one on at the next play; a later choice in the player replaces it. */
export const addedChoice = (track: { name: string; language: string }) => ({ subtitle: { language: track.language, title: track.name, codec: 'vtt' }, off: false });
export const ON_NEXT_PLAY = 'Added. It will be on when you play it.';
