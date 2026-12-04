// Tells a viewer once per id that a request they sent has an answer.
type Update = { id: number; title: string; outcome: 'ready' | 'declined' };

const answer = ({ title, outcome }: Update) => `${title} ${outcome === 'ready' ? 'is ready to watch.' : 'was declined.'}`;

/** The message for updates not yet told, remembering them in `told`; null when there is nothing new. */
export function requestNotice(told: Set<number>, updates: readonly Update[] | undefined) {
  const fresh = (updates ?? []).filter(update => !told.has(update.id));
  for (const update of fresh) told.add(update.id);
  if (!fresh.length) return null;
  return fresh.length > 1 ? `${fresh.length} of your requests have an answer.` : answer(fresh[0]);
}
