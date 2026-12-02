import type { TitleLink } from './mnemo.ts';

/**
 * A title link that has arrived and is not opened yet, kept for the session that received it. It is tied to the server the app is
 * on (`bind`), dropped when that changes or the person signs out (`clear`), and handed out once. A link that arrives before any
 * server is chosen waits for the first one, so a cold start still reaches the sign-in that follows.
 */
export function createPendingLinks() {
  let pending: { link: TitleLink; base: string | null } | null = null, bound: string | null = null;
  const listeners = new Set<() => void>();
  return {
    accept(link: TitleLink) { pending = { link, base: bound }; listeners.forEach(listener => listener()); },
    /** The server the app is connected to now (null on the server screen): a link kept for another server is dropped, an unbound one adopts it. */
    bind(base: string | null) {
      bound = base;
      if (!pending) return;
      if (pending.base === null) pending.base = base;
      else if (pending.base !== base) pending = null;
    },
    /** Sign-out and server switch: nothing that arrived before may open in the next session. */
    clear() { pending = null; },
    take(base: string): TitleLink | null {
      const held = pending && (pending.base === null || pending.base === base) ? pending.link : null;
      pending = null;
      return held;
    },
    onAccept(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
