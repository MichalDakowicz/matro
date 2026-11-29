/** Watch-state writes (queue, progress, preferences) still on their way to the server. A library reload waits for
 * them, so a response read before a write lands never restores the queue or watched state from before it. */
export function createPendingWrites() {
  const pending = new Set<Promise<unknown>>();
  let started = 0;
  return {
    track<T>(write: Promise<T>) {
      started++; pending.add(write);
      const done = () => { pending.delete(write); };
      write.then(done, done);
      return write;
    },
    /** Runs `load` once no write is pending. A write that starts while it loads makes it wait and load again. */
    async after<T>(load: () => Promise<T>, attempts = 3): Promise<T> {
      for (let attempt = 1; ; attempt++) {
        while (pending.size) await Promise.allSettled([...pending]);
        const before = started, result = await load();
        if (before === started || attempt >= attempts) return result;
      }
    },
  };
}
