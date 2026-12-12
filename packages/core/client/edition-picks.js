// Edition picks are written in order. A failed write may only roll the screen back to the last value the server acknowledged,
// and only when no later pick is still waiting; otherwise the later pick decides.
export function createEditionPicks() {
  /** @type {Map<string, { acked: string | undefined, latest: symbol, pending: number }>} */
  const state = new Map();
  return {
    /** `saved` is what the screen shows before this pick. Returns the pick's identity. @param {string} key @param {string | undefined} saved */
    start(key, saved) {
      const token = Symbol(key), entry = state.get(key);
      if (entry) { entry.latest = token; entry.pending++; } else state.set(key, { acked: saved, latest: token, pending: 1 });
      return token;
    },
    /** @param {string} key @param {symbol} token @param {string | undefined} id @returns {{ rollback: boolean, to?: string }} */
    settle(key, token, id) {
      const entry = state.get(key);
      if (!entry) return { rollback: false };
      if (id !== undefined) entry.acked = id;
      const rollback = id === undefined && entry.latest === token, to = entry.acked;
      if (--entry.pending === 0) state.delete(key);
      return { rollback, to };
    },
  };
}
