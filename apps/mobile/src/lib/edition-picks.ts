// Edition picks are written in order. A failed write may only roll the screen back to the last value the server acknowledged,
// and only when no later pick is still waiting; otherwise the later pick decides.
export function createEditionPicks() {
  const state = new Map<string, { acked: string | undefined; latest: symbol; pending: number }>();
  return {
    /** `saved` is what the screen shows before this pick. Returns the pick's identity. */
    start(key: string, saved: string | undefined) {
      const token = Symbol(key), entry = state.get(key);
      if (entry) { entry.latest = token; entry.pending++; } else state.set(key, { acked: saved, latest: token, pending: 1 });
      return token;
    },
    settle(key: string, token: symbol, id: string | undefined): { rollback: boolean; to?: string } {
      const entry = state.get(key);
      if (!entry) return { rollback: false };
      if (id !== undefined) entry.acked = id;
      const rollback = id === undefined && entry.latest === token, to = entry.acked;
      if (--entry.pending === 0) state.delete(key);
      return { rollback, to };
    },
  };
}
