/** `$12M`, `$1.4B`; empty when the number is missing or small. */
export function money(n) {
  return n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${Math.round(n / 1e6)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : '';
}

/** Rows of the Production section as [label, value, sub]. Empty when TMDB knows nothing. */
export function productionFacts(m) {
  if (!m) return [];
  const people = (label, list, n = 2) => list?.length ? [label, list.slice(0, n).join(', '), list.length > n ? `${list.length - n} more` : ''] : null;
  return [people('Production companies', m.companies), people('Executive producers', m.producers), people('Writers', m.writers), m.type === 'movie' ? people('Directors', m.directors) : null,
    people('Music', m.music, 1), people('Cinematography', m.cinematography, 1), money(m.budget) ? ['Budget', money(m.budget), money(m.revenue) ? `${money(m.revenue)} box office` : ''] : null,
    m.countries?.length ? ['Made in', m.countries.join(', '), ''] : null].filter(Boolean);
}

/** The Starring fact: two names, then the next three as its sub line. */
export function starring(m) {
  const cast = m?.cast || [];
  return cast.length ? { value: cast.slice(0, 2).map(c => c.name).join(', '), sub: cast.slice(2, 5).map(c => c.name).join(', ') } : null;
}

export const FILE_NOTE = 'Audio tracks, subtitles and chapters appear when playback starts. HDR plays as HDR on an HDR display when the file allows it, otherwise it is tone-mapped. 5.1 is kept when the output supports it.';
