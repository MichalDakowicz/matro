export function runtimeText(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60), remainder = total % 60;
  return hours ? `${hours}h${remainder ? ` ${remainder}m` : ''}` : `${total}m`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`;
}
