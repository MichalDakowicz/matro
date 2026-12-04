export const MAX_CODE_LENGTH = 512;
// The server's invite alphabet (packages/core/server/invites.js: no 0/O, 1/I/L), fully grouped XXXX-XXXX-XXXX or fully ungrouped.
const INVITE = /^[A-HJKMNP-Z2-9]{4}(-?)[A-HJKMNP-Z2-9]{4}\1[A-HJKMNP-Z2-9]{4}$/;

/** A server link QR code: the plain server URL, optionally with `?invite=CODE` (e.g. https://matro.example.com?invite=ABCD-EFGH-JKMN).
 *  Returns the canonical origin to connect to (http/https only, no user:pass@) and the invite, or null. */
export function parseServerCode(data: string): { address: string; invite?: string } | null {
  if (data.length > MAX_CODE_LENGTH) return null;
  const text = data.trim();
  if (/\s/.test(text)) return null; // the URL parser would silently strip tabs and newlines
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  // userinfo would let the shown text name one host while the connection goes to the one after @
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password || /^[a-z]+:\/\/[^/?#]*@/i.test(text)) return null;
  const fragment = /^#\/join\/([^/]+)$/.exec(url.hash);
  const invite = (fragment?.[1] ?? url.searchParams.get('invite') ?? '').trim().toUpperCase();
  return INVITE.test(invite) ? { address: url.origin, invite } : { address: url.origin };
}
