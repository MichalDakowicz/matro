type PosterPreview = { key: string; metadata: { poster?: string | null } | null };

/** Apply preview artwork only to the search that requested it. */
export function mergeTitlePosters<T extends { poster?: string }>(titles: T[], previews: PosterPreview[], requestedRun: number, currentRun: number): T[] {
  if (requestedRun !== currentRun) return titles;
  const posters = new Map(previews.flatMap(row => row.metadata?.poster ? [[row.key, row.metadata.poster] as const] : []));
  return titles.map((title, index) => {
    const poster = posters.get(String(index));
    return poster ? { ...title, poster } : title;
  });
}
