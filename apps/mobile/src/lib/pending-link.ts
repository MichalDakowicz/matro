import { Linking } from 'react-native';
import { parseTitleLink } from './mnemo';
import { createPendingLinks } from './pending-links';

// A `matro://title/...` link that has arrived but has not been opened yet. It waits here while the app starts, the server connects
// or the account signs in, so a link from Mnemo works on a cold start and when signed out, and the title screen picks it up once the library is there.
// It belongs to that session: see createPendingLinks.
const links = createPendingLinks();
const accept = (url: string | null) => { const link = parseTitleLink(url); if (link) links.accept(link); };

/** Call once at the app root: the link that launched the app, then every link that arrives while it runs. Other URLs are ignored. */
export function watchTitleLinks() {
  void Linking.getInitialURL().then(accept).catch(() => {});
  const subscription = Linking.addEventListener('url', ({ url }) => accept(url));
  return () => subscription.remove();
}
export const bindPendingLinks = links.bind;
export const clearPendingLink = links.clear;
/** Hands out the waiting link once, only on the server it arrived for. */
export const takePendingLink = links.take;
export const onPendingLink = links.onAccept;
