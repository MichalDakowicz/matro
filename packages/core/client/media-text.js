export function runtimeText(minutes) {
  if (!Number.isFinite(minutes)) return '';
  const total = Math.round(minutes);
  if (total <= 0) return '';
  const hours = Math.floor(total / 60), remainder = total % 60;
  return hours ? `${hours}h${remainder ? ` ${remainder}m` : ''}` : `${total}m`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes === 0) return '0 B';
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`;
}

/** The remaining time for a partially watched title. */
export function timeLeftText(length, position, format) {
  return position > 0 && length > position ? `${format(length - position)} left` : '';
}
