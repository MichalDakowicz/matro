export const HISTORY_LIMIT = 10;
/** Most recent first, no duplicates, capped. Saving a server that is already listed also switches to it. */
export const rememberServer = (list: string[], base: string) => [base, ...list.filter(entry => entry !== base)].slice(0, HISTORY_LIMIT);
/** Takes one saved address out of the list. It touches nothing else: saves on the phone belong to the address and account, not to this list. */
export const forgetFromHistory = (list: string[], base: string) => list.filter(entry => entry !== base);
export const serverHost = (base: string) => base.replace(/^https?:\/\//, '');

export type SavedServer = { base: string; name: string; address: string; active: boolean };
/** The Server page's list: every saved server in saved order, the open one included even when an older install never listed it. */
export const savedServers = (history: string[], active: string): SavedServer[] =>
  (history.includes(active) ? history : [active, ...history]).map(base => ({ base, name: serverHost(base), address: base, active: base === active }));
/** The open server is left out: it is forgotten by linking another one, so the app never ends up with no server at all. */
export const canForget = (server: SavedServer) => !server.active;
