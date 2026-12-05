const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|[^.]+$|.*\.(local|lan|home)$)/i;

/** Probe bare LAN addresses over HTTP first, public names over HTTPS first. */
export function candidates(input) {
  const raw = String(input ?? '').trim().replace(/\/+$/, '');
  if (!raw) return [];
  if (/^https?:\/\//i.test(raw)) return [raw];
  const authority = raw.split('/')[0], host = authority.split(':')[0];
  const privateHost = authority.startsWith('[') || PRIVATE_HOST.test(host);
  return privateHost ? [`http://${raw}`, `https://${raw}`] : [`https://${raw}`, `http://${raw}`];
}
