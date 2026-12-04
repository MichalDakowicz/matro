export const PROGRESS_INTERVAL_MS = 1000;
export const checkpointDue = (lastTick: number | null, now: number) => lastTick === null || now - lastTick >= PROGRESS_INTERVAL_MS;
