import { request, type LibraryScanStatus } from './server';

export const scanErrors = ({ errors }: LibraryScanStatus) => errors.map(({ folder, error }) => `${folder}: ${error}`);

export async function rescanFolders(base: string, accountId: number, refresh: () => Promise<void> | void, notify: (text: string) => void) {
  notify('Refreshing your folders…');
  const { results }: { results: { folder?: string; error?: string }[] } = await request(base, '/api/admin/rescan', { method: 'POST', body: {}, accountId });
  await refresh();
  const errors = results.flatMap(({ folder, error }) => error ? [folder ? `${folder}: ${error}` : error] : []);
  notify(errors.join('\n') || 'Library is up to date.');
}
