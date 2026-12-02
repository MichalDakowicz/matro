import { Linking } from 'react-native';
import { parseTitleLink, type TitleLink } from './mnemo';

// A `matro://title/...` link that has arrived but has not been opened yet. It waits here while the app starts, the server connects
// or the account signs in, so a link from Mnemo works on a cold start and when signed out, and the title screen picks it up once the library is there.
let pending: TitleLink | null = null;
const listeners = new Set<() => void>();
const accept = (url: string | null) => { const link = parseTitleLink(url); if (!link) return; pending = link; listeners.forEach(listener => listener()); };

/** Call once at the app root: the link that launched the app, then every link that arrives while it runs. Other URLs are ignored. */
export function watchTitleLinks() {
  void Linking.getInitialURL().then(accept).catch(() => {});
  const subscription = Linking.addEventListener('url', ({ url }) => accept(url));
  return () => subscription.remove();
}
/** Hands out the waiting link once. */
export const takePendingLink = () => { const link = pending; pending = null; return link; };
export const onPendingLink = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
