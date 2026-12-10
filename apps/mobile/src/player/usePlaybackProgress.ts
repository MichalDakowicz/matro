import { useCallback, useRef, type RefObject } from 'react';
import { titleKey } from '../../../../packages/core/client/library';
import { episodeCompleted, isContinueDismissed, nearEndSeconds, reachedCompletion } from '../../../../packages/core/client/watch-progress.js';
import { saveProgress, type Info, type Item, type Library, type Progress, type Segment } from '../lib/server';
import { progressRecovery, recoveryScope } from '../lib/storage';
import { checkpointDue } from './progressCadence';

type Inputs = {
  base: string; item: Item; data: RefObject<Library>; at: RefObject<number>; info: RefObject<Info | null>;
  markers: RefObject<Segment[]>; sampled: RefObject<boolean>; offline: RefObject<boolean>; onRecoveryError: () => void;
};

export function usePlaybackProgress({ base, item, data, at, info, markers, sampled, offline, onRecoveryError }: Inputs) {
  const saved = useRef<Progress | null>(null), confirmed = useRef<Progress | null>(null);
  const inFlight = useRef<Promise<void> | null>(null), lastTick = useRef<number | null>(null);
  const rewatching = useRef(!!data.current.progress[item.id]?.completed);
  const marking = useRef(false), manual = useRef<{ completed: boolean; waitForReplay: 'end' | 'nearEnd' | false } | null>(null);
  const recoveryError = useRef(onRecoveryError);
  recoveryError.current = onRecoveryError;

  const persist = useCallback(async (periodic = false, beforeMark = false, leaving = false) => {
    if (marking.current && !beforeMark) return;
    if (periodic) {
      const now = Date.now();
      if (!checkpointDue(lastTick.current, now)) return;
      lastTick.current = now;
    }
    // A tick can still save local recovery while the preceding server write is running.
    if (!periodic) {
      while (inFlight.current) await inFlight.current.catch(() => {});
      if (marking.current && !beforeMark) return;
    }
    const { items, progress, user } = data.current;
    const duration = info.current?.duration || 0, previous = progress[item.id];
    if (!duration || (!at.current && !previous?.position)) return;
    const waiting = item.kind === 'show' && !sampled.current;
    const position = Math.min(duration, at.current);
    if (waiting && (rewatching.current || position === previous?.position)) return;
    const hidden = waiting
      ? (previous?.hidden || isContinueDismissed(items.filter(i => i.kind === 'show' && titleKey(i) === titleKey(item)), progress) || undefined)
      : false;
    const nearEnd = sampled.current ? nearEndSeconds(data.current.preferences) : 0;
    const reachedTrueEnd = !waiting && reachedCompletion(position, duration, markers.current, 0);
    const inNearEndZone = !waiting && reachedCompletion(position, duration, markers.current, nearEnd);
    const reachedEnd = leaving ? inNearEndZone : reachedTrueEnd;
    // An explicit unwatched choice holds until playback leaves that zone, or reaches the true end after a near-end mark.
    if (manual.current?.waitForReplay === 'end' && !reachedTrueEnd) manual.current.waitForReplay = false;
    else if (manual.current?.waitForReplay === 'nearEnd' && (!inNearEndZone || reachedTrueEnd)) manual.current.waitForReplay = false;
    const completed = manual.current?.completed === false
      ? !manual.current.waitForReplay && reachedEnd
      : manual.current?.completed ?? ((!rewatching.current && !!previous?.completed) || !!saved.current?.completed || reachedEnd);
    let entry: Progress = { ...previous, position, duration, hidden, completed, manual: false, updated: Date.now() };
    if (saved.current?.position === position && saved.current.duration === duration && saved.current.completed === completed && saved.current.hidden === hidden) entry = saved.current;
    if (confirmed.current === entry) return;
    saved.current = entry;
    const local = progressRecovery.write(recoveryScope(base, user), item.id, entry).catch(() => recoveryError.current());
    if (offline.current || inFlight.current) { await local; return; }
    const sync = local.then(async () => {
      if ((await saveProgress(base, item.id, entry, user))?.[item.id]) confirmed.current = entry;
    });
    inFlight.current = sync;
    try { await sync; } finally { inFlight.current = null; }
  }, [at, base, data, info, item, markers, offline, sampled]);

  const markWatched = async (onComplete: (entry: Item) => void | Promise<void | boolean>) => {
    if (marking.current) return;
    const completed = !episodeCompleted(item, data.current.items ?? [], data.current.progress);
    marking.current = true;
    try {
      await persist(false, true).catch(() => {});
      const wasRewatching = rewatching.current;
      rewatching.current = false;
      try {
        if (await onComplete(item) === false) throw new Error('Could not save progress.');
      } catch (error) {
        rewatching.current = wasRewatching;
        throw error;
      }
      const duration = info.current?.duration ?? 0;
      const waitForReplay = !completed
        ? reachedCompletion(at.current, duration, markers.current, 0) ? 'end'
          : sampled.current && reachedCompletion(at.current, duration, markers.current, nearEndSeconds(data.current.preferences)) ? 'nearEnd'
            : false
        : false;
      manual.current = { completed, waitForReplay };
    } finally { marking.current = false; }
  };
  return { persist, markWatched };
}
