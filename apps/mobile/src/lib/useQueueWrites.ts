import { useState, type Dispatch, type SetStateAction } from 'react';
import { QUEUE_RECONNECT } from '../../../../packages/core/client/queue.js';
import type { queueChange } from '../../../../packages/core/client/watch-progress.js';
import { createQueueWrites, type QueueWriteResult } from './network-errors';
import { accountChanged, updateWatchOptions, type Item, type Library } from './server';

type Options<D, P> = {
  base: string; data: D | null; offline: boolean; playing: P | null;
  setData: Dispatch<SetStateAction<D | null>>; setPlaying: Dispatch<SetStateAction<P | null>>;
  onSignedOut: () => void; say: (message: string) => void;
};

/** Shows a queue change at once, sends it, and takes back exactly that change if the server does not accept it. */
export function useQueueWrites<D extends Library, P extends { queue: Item[] }>({ base, data, offline, playing, setData, setPlaying, onSignedOut, say }: Options<D, P>) {
  const write = useState(() => createQueueWrites())[0];
  // `tell` takes what went wrong, so the player can say it in place of the library's toast.
  return async (queue: string[], change: ReturnType<typeof queueChange>, playingQueue?: Item[], tell = say): Promise<QueueWriteResult['kind']> => {
    if (!data) return 'refused';
    const writes = !!(change.add.length || change.remove.length);
    if (writes && offline) { tell(QUEUE_RECONNECT); return 'unreachable'; }
    const apply = (saved: (ids: string[]) => string[], player?: (items: Item[]) => Item[]) => {
      setData(latest => latest?.user.id === data.user.id ? { ...latest, queue: saved(latest.queue) } : latest);
      if (player) setPlaying(current => current && { ...current, queue: player(current.queue) });
    };
    apply(() => queue, playingQueue && (() => playingQueue));
    if (!writes) return 'kept';
    const before = playingQueue && playing?.queue;
    // `queue` is for older servers, which ignore `queueChange`; newer ones apply the change and ignore the list.
    const result = await write({ before: data.queue, after: queue },
      before && { before: before.map(item => item.id), after: playingQueue.map(item => item.id) },
      () => updateWatchOptions(base, data, { queueChange: change, queue }));
    if (result.kind === 'kept') return result.kind;
    const revert = result.playing;
    apply(result.saved, revert && before ? items => {
      const byId = new Map([...before, ...items].map(item => [item.id, item]));
      return revert(items.map(item => item.id)).flatMap(id => byId.get(id) || []);
    } : undefined);
    const { error } = result;
    if (result.kind === 'unreachable') tell(QUEUE_RECONNECT);
    else if (accountChanged(error)) onSignedOut();
    else tell(error instanceof Error ? error.message : String(error));
    return result.kind;
  };
}
