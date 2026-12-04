import { useCallback, useEffect, useState } from 'react';
import type { MatroUser } from '../../../../packages/core/client/server';
import type { SubtitleUpload } from './subtitle-queue';
import { subtitleQueue } from './subtitle-uploads';

/** The uploads waiting on this account, with Retry and Discard. */
export function useSubtitleUploads(base: string, user: MatroUser) {
  const [uploads, setUploads] = useState<SubtitleUpload[]>([]);
  useEffect(() => {
    const queue = subtitleQueue(base, user), refresh = () => void queue.list().then(setUploads, () => {});
    refresh();
    return queue.onChange(refresh);
  }, [base, user.accountKey, user.id, user.username]);
  return {
    uploads,
    retry: (key: string) => void subtitleQueue(base, user).retry(key).catch(() => {}),
    discard: (key: string) => void subtitleQueue(base, user).discard(key).catch(() => {}),
  };
}
