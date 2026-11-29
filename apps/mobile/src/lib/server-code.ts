/** A server link QR code: the plain server URL, optionally with `?invite=CODE` (e.g. https://matro.example.com?invite=ABCD-EFGH-JKMN).
 *  Returns the address to connect to (http/https only; `connect` normalises it like typed input) and the invite, or null. */
export function parseServerCode(data: string): { address: string; invite?: string } | null {
  const match = /^(https?:\/\/[^\s/?#]+[^\s?#]*)(?:\?([^#\s]*))?(?:#\S*)?$/i.exec(data.trim());
  if (!match) return null;
  const address = match[1].replace(/\/+$/, '');
  const param = (match[2] ?? '').split('&').find(pair => /^invite=/i.test(pair));
  let invite = '';
  try { invite = decodeURIComponent((param ?? '').slice(7).replace(/\+/g, ' ')).trim().toUpperCase(); } catch { /* malformed escape: no invite */ }
  // Invite codes are 12 characters from the server's alphabet, shown as XXXX-XXXX-XXXX; anything else is dropped.
  return /^[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(invite) ? { address, invite } : { address };
}
