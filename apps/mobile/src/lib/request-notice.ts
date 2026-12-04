// Tells a viewer once per id that a request they sent has an answer.
type Update = { id: number; title: string; outcome: 'ready' | 'declined' };
type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<unknown> };

const answer = ({ title, outcome }: Update) => `${title} ${outcome === 'ready' ? 'is ready to watch.' : 'was declined.'}`;

/** The message for updates not yet told, remembering them in `told`; null when there is nothing new. */
export function requestNotice(told: Set<number>, updates: readonly Update[] | undefined) {
  const fresh = (updates ?? []).filter(update => !told.has(update.id));
  for (const update of fresh) told.add(update.id);
  if (!fresh.length) return null;
  return fresh.length > 1 ? `${fresh.length} of your requests have an answer.` : answer(fresh[0]);
}

/** `requestNotice` with the told ids kept in storage per account, so they outlive the screen. */
export function createRequestTeller(storage: Storage, key: string) {
  let turn: Promise<unknown> = Promise.resolve();
  return (updates: readonly Update[] | undefined): Promise<string | null> => {
    if (!updates?.length) return Promise.resolve(null);
    const next = turn.then(async () => {
      let ids: unknown = [];
      const raw = await storage.getItem(key);
      try { ids = JSON.parse(raw ?? '[]'); } catch { /* A damaged list is rebuilt. */ }
      const told = new Set<number>(Array.isArray(ids) ? ids : []), message = requestNotice(told, updates);
      if (message) await storage.setItem(key, JSON.stringify([...told].slice(-200)));
      return message;
    });
    turn = next.catch(() => {});
    return next;
  };
}
