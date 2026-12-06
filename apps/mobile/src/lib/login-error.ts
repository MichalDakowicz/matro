import { failure } from './network-errors.ts';

export type LoginError = { error: string; hint: string };

/** Sign-in and invite-signup errors: the error line plus the matching second hint line. */
export function loginError(thrown: unknown, { host, joining }: { host: string; joining: boolean }): LoginError {
  const status = typeof (thrown as { status?: unknown })?.status === 'number' ? (thrown as { status: number }).status : null;
  if (status === null) {
    return { error: `Couldn't reach ${host}.`, hint: 'Check your connection and that the server is running.' };
  }
  const error = failure(thrown);
  const badCode = joining && /code/i.test(error);
  const hint = status === 429 ? 'Too many attempts. Wait a minute, then try again.'
    : badCode ? 'Check the invite code. Each code works once; ask whoever runs the server for a new one.'
    : !joining && (status === 401 || status === 403) ? 'Check your username and password.' : '';
  return { error, hint };
}
