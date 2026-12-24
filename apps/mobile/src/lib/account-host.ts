// Requests behind the account page's subtitle list, activity and OpenSubtitles sections.
import { request } from './server';
import type { SubtitleKind } from './admin';
import type { Activity, AddedSubtitle } from './account-text';
import type { SubtitleAccount } from './find-subtitles';

export const mySubtitles = async (base: string): Promise<AddedSubtitle[]> => (await request(base, '/api/me/subtitles')).subtitles;
export const relabelSubtitle = (base: string, id: number, body: { name: string; language: string; kind: SubtitleKind }) => request(base, `/api/subtitles/${id}`, { method: 'PATCH', body });
export const deleteSubtitle = (base: string, id: number) => request(base, `/api/subtitles/${id}`, { method: 'DELETE' });
export const loadActivity = (base: string): Promise<Activity> => request(base, '/api/admin/activity');
export const subtitleAccount = (base: string, accountId: number): Promise<SubtitleAccount> => request(base, '/api/admin/subtitle-search', { accountId }, 35000);
export const signInSubtitleAccount = (base: string, accountId: number, username: string, password: string): Promise<SubtitleAccount> =>
  request(base, '/api/admin/subtitle-search/account', { method: 'PUT', body: { username, password }, accountId }, 35000);
export const signOutSubtitleAccount = (base: string, accountId: number): Promise<SubtitleAccount> =>
  request(base, '/api/admin/subtitle-search/account', { method: 'DELETE', accountId }, 35000);
