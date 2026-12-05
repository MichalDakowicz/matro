import { playbackError } from '../../../../packages/core/client/playback-status.js';
import { createQueueUndo } from '../../../../packages/core/client/queue.js';


// From the platform's transport error to the end of the text, so a prefix such as "Couldn’t save …" stays.
const transport = /(\b\w*Error: )?(fetch failed|network request failed|failed to fetch|java\.(io|net)\.)[\s\S]*$/i;
export const plainNotice = (text: string) => text.replace(transport, () => playbackError('fetch failed').text);

type Change = { before: string[]; after: string[] };
type Revert = (ids: string[]) => string[];
export type QueueWriteResult = { kind: 'kept' } | { kind: 'unreachable' | 'refused'; error: unknown; saved: Revert; playing?: Revert };

/** Sends queue writes. A failed one comes back with what undoes it, for the saved queue and for the player's;
 * only an HTTP answer carries a status, so anything else means the server could not be reached. */
export function createQueueWrites() {
  const trackSaved = createQueueUndo(), trackPlaying = createQueueUndo();
  return async (saved: Change, playing: Change | undefined, send: () => Promise<unknown>): Promise<QueueWriteResult> => {
    const write = trackSaved(saved.before, saved.after), player = playing && trackPlaying(playing.before, playing.after);
    try { await send(); write.kept(); player?.kept(); return { kind: 'kept' }; }
    catch (error) {
      const kind = typeof (error as { status?: unknown })?.status === 'number' ? 'refused' : 'unreachable';
      return { kind, error, saved: write.failed(), playing: player?.failed() };
    }
  };
}
