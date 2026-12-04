// Requests behind the account page's subtitle list, activity and OpenSubtitles sections.
import { request } from './server';
import type { SubtitleKind } from './admin';
import type { Activity, AddedSubtitle } from './account-text';

export const mySubtitles = async (base: string): Promise<AddedSubtitle[]> => (await request(base, '/api/me/subtitles')).subtitles;
export const relabelSubtitle = (base: string, id: number, body: { name: string; language: string; kind: SubtitleKind }) => request(base, `/api/subtitles/${id}`, { method: 'PATCH', body });
export const deleteSubtitle = (base: string, id: number) => request(base, `/api/subtitles/${id}`, { method: 'DELETE' });
export const loadActivity = (base: string): Promise<Activity> => request(base, '/api/admin/activity');
export const subtitleSearch = (base: string): Promise<{ enabled: boolean }> => request(base, '/api/subtitle-search');
export const setSubtitleKey = (base: string, accountId: number, key: string): Promise<{ enabled: boolean }> => request(base, '/api/admin/subtitle-search', { method: 'PUT', body: { key }, accountId });
