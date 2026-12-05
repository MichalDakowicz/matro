import type { Library } from './server';

export function profileStats(data: Pick<Library, 'progress' | 'items' | 'preferences'> | null) {
  const progress = Object.values(data?.progress ?? {});
  return {
    watched: progress.filter(entry => entry.completed).length,
    inProgress: progress.filter(entry => !entry.completed && entry.position > 10 && !entry.hidden).length,
    library: data?.items.length ?? 0,
    remembered: Object.keys(data?.preferences.tracks ?? {}).length,
  };
}
