export const updateChecksEnabled = (stored: string | null) => stored === 'on';

export async function checkOptedIn<T>(read: () => Promise<string | null>, check: () => Promise<T>): Promise<T | null> {
  try {
    return updateChecksEnabled(await read()) ? await check() : null;
  } catch {
    return null;
  }
}
