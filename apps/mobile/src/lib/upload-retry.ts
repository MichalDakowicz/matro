// How often waiting subtitle uploads are tried again while the server keeps answering: doubling waits, then they stop
// until a reconnect, a new upload or the person asks.
export const RETRY_FIRST = 15_000, RETRY_MAX = 5 * 60_000, RETRY_LIMIT = 8;

export function createUploadRetry(now: () => number = Date.now) {
  let attempts = 0, due = 0, busy = false;
  return {
    reset() { attempts = 0; due = 0; },
    /** Runs `flush` when one is due; null when it was not. */
    async run(flush: () => Promise<{ sent: number; waiting: number }>) {
      if (busy || attempts >= RETRY_LIMIT || now() < due) return null;
      busy = true;
      let waiting = true;
      try {
        const result = await flush();
        waiting = result.waiting > 0;
        return result;
      } finally {
        busy = false;
        if (waiting) due = now() + Math.min(RETRY_MAX, RETRY_FIRST * 2 ** attempts++);
        else { attempts = 0; due = 0; }
      }
    },
  };
}
