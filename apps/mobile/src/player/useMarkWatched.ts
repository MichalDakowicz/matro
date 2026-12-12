import { useEffect, useRef, useState } from 'react';
import { confirmUnwatched } from '../lib/confirm';
import type { Item, Library } from '../lib/server';
import { episodeWatched } from '../../../../packages/core/client/library';
import type { usePlayback } from './usePlayback';

/** The player's mark-complete button. Marking needs no confirmation; unmarking asks first, as it always has. */
export function useMarkWatched({ item, data, p, onComplete }: { item: Item; data: Library; p: ReturnType<typeof usePlayback>; onComplete: (item: Item) => void | Promise<void | boolean> }) {
  const [busy, setBusy] = useState(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // Watched in any edition counts, so the button and its unmark confirmation follow the episode, not just this file.
  const completed = episodeWatched(data, item);
  // Read after the confirmation, so playback that moved on meanwhile is marked from its latest progress.
  const mark = useRef({ id: item.id, completed, run: () => {} });
  useEffect(() => {
    mark.current = { id: item.id, completed, run: () => {
      setBusy(true);
      void p.markWatched(onComplete).catch(() => p.showNotice('Could not save progress.')).finally(() => { if (alive.current) setBusy(false); });
    } };
  });
  const toggle = () => {
    if (!completed) mark.current.run();
    else void confirmUnwatched().then(yes => { if (yes && alive.current && mark.current.id === item.id && mark.current.completed) mark.current.run(); });
  };
  return { completed, busy, toggle };
}
