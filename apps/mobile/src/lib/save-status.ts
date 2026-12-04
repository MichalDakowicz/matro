// The one-line status of a save on the Saved screen, worded by the shared offline copy.
import { preparingText, transferText, waitingText } from '../../../../packages/core/client/offline-copy.js';

type Job = { have: number; size: number; prepared: number | null; initial: number; started: number };
type Record = { state?: string; paused?: boolean; error?: string; capped?: boolean; prepared?: number };

export function saveStatus({ job, record, offline, wifiWait, now = Date.now() }: { job?: Job; record?: Record; offline: boolean; wifiWait?: string; now?: number }) {
  if (wifiWait) return wifiWait;
  if (job) {
    if (!job.size) return preparingText(job.prepared);
    const speed = job.started ? (job.have - job.initial) / Math.max(1, (now - job.started) / 1000) : 0;
    return transferText(job.have, job.size, speed);
  }
  if (record?.state === 'preparing' && !record.paused) return preparingText(record.prepared);
  return waitingText({ queued: record?.state === 'queued', offline, capped: record?.capped, error: !!record?.error, paused: record?.paused });
}
