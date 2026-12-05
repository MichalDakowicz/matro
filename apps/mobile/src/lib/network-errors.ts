import { playbackError } from '../../../../packages/core/client/playback-status.js';

export const QUEUE_RECONNECT = 'Reconnect to change the queue.';

// From the platform's transport error to the end of the text, so a prefix such as "Couldn’t save …" stays.
const transport = /(\b\w*Error: )?(fetch failed|network request failed|failed to fetch|java\.(io|net)\.)[\s\S]*$/i;
export const plainNotice = (text: string) => text.replace(transport, () => playbackError('fetch failed').text);

/** Queue writes that never got an answer from the server are not kept: `restore` receives what was shown before the
 * first of them, once no write is pending. An HTTP answer carries a status and is left to the caller. */
export function createQueueWrites<T>() {
  let pending = 0, lost: { previous: T } | undefined;
  return async (previous: T, send: () => Promise<unknown>, restore: (previous: T) => void): Promise<'kept' | 'unreachable' | { refused: unknown }> => {
    pending++;
    try { await send(); return 'kept'; }
    catch (error) {
      if (typeof (error as { status?: unknown })?.status === 'number') return { refused: error };
      lost ??= { previous };
      return 'unreachable';
    } finally {
      if (!--pending && lost) { restore(lost.previous); lost = undefined; }
    }
  };
}
