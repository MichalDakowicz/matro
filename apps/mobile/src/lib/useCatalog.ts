// Catalog search, browsing and TMDB artwork.
import { useEffect, useMemo, useRef, useState } from 'react';
import { discover as discoverReleases, previewTitles, type Discovery, type DiscoveryKind } from './admin';
import { alternateTitles } from './names';
import { groupReleases } from './release-groups';
import { mergeTitlePosters } from './title-posters';
import { queryFor, type Title } from './download-state';
import type { MovieRequest } from './server';
import { failure } from './network-errors';

export type Found = { mode: 'browse' | 'search'; value: string; aliases: string[]; response: Discovery | null; pending: boolean; error: string; limit: number };

export function useCatalog(base: string, call: (route: string, body?: unknown) => Promise<any>, initialRequest?: MovieRequest | null) {
  const [kind, setKind] = useState<DiscoveryKind>(initialRequest?.kind === 'series' || initialRequest?.kind === 'season' || initialRequest?.season != null ? 'show' : 'movie');
  const [query, setQuery] = useState(initialRequest?.title || ''), [titles, setTitles] = useState<Title[] | null>(null), [page, setPage] = useState(1), [total, setTotal] = useState(0);
  const [catalogTotal, setCatalogTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [found, setFound] = useState<Found | null>(null), [posters, setPosters] = useState<Record<string, string>>({});
  const [previewsOff, setPreviewsOff] = useState(false);
  const searchRun = useRef(0), discoverRun = useRef(0), submitted = useRef('');

  /** TMDB posters for the release cards. Without TMDB the generated cover stays. */
  const hydrate = async (releases: Discovery['results'], tab: DiscoveryKind, id: number) => {
    if (previewsOff || !releases.length) return;
    const wanted = groupReleases(releases).map(group => ({ key: group.key, kind: group.kind || tab, title: group.title, year: group.year, tmdbId: group.tmdbId, imdbId: group.imdbId }));
    try {
      const result = await previewTitles(base, wanted.slice(0, 24));
      if (result.enabled === false) setPreviewsOff(true);
      if (id === discoverRun.current) setPosters(previous => ({ ...previous, ...Object.fromEntries((result.results || []).flatMap(row => row.metadata?.poster ? [[row.key, row.metadata.poster]] : [])) }));
    } catch { /* The generated cover is enough. */ }
  };
  /** Prowlarr and the anime sources, grouped by title. An empty query opens the browse view. */
  const discover = async (value: string, aliases: string[] = [], tab = kind) => {
    const id = ++discoverRun.current, mode = value ? 'search' : 'browse';
    setFound(previous => ({ mode, value, aliases, response: previous?.mode === mode ? previous.response : null, pending: true, error: '', limit: 24 }));
    try {
      const response = await discoverReleases(base, { kind: tab, ...(value ? { query: value } : {}), ...(aliases.length ? { aliases } : {}), ...(value && tab === 'movie' ? { additionalOnly: true } : {}) });
      if (id !== discoverRun.current) return;
      setFound(previous => previous && { ...previous, response, pending: false });
      void hydrate(response.results, tab, id);
    } catch (e) {
      if (id === discoverRun.current) setFound(previous => previous && { ...previous, pending: false, error: failure(e, 'Could not load releases.') });
    }
  };
  const search = async (at = 1, refresh = at === 1) => {
    const { value, changed } = queryFor(at, query, submitted.current, refresh);
    if (!value) return;
    // The previous query's results must not stay actionable, even if this search fails.
    if (changed) { setTitles(null); setFound(null); setTotal(0); setPage(1); }
    submitted.current = value;
    if (at === 1) void discover(value);
    if (kind === 'anime') { setTitles(null); return; }
    const current = ++searchRun.current;
    setBusy(true); setError('');
    try {
      const result = await call(kind === 'movie' ? 'search' : 'series-search', { kind, query: value, page: at, refresh });
      if (current !== searchRun.current) return;
      const rows: Title[] = kind === 'movie' ? result.movies : result.shows;
      setTitles(rows); setPage(at); setTotal(result.total ?? rows.length); setCatalogTotal(result.catalogTotal ?? null);
      if (rows.length && !previewsOff) {
        void previewTitles(base, rows.map((title, index) => ({ key: String(index), kind, title: title.title, year: title.year, tmdbId: title.tmdbId, imdbId: title.imdbId })))
          .then(preview => {
            if (preview.enabled === false) setPreviewsOff(true);
            setTitles(previous => previous && mergeTitlePosters(previous, preview.results || [], current, searchRun.current));
          }).catch(() => {});
      }
    } catch (e) { if (current === searchRun.current) setError(failure(e, 'Download request failed.')); }
    finally { if (current === searchRun.current) setBusy(false); }
  };
  const reset = () => { submitted.current = ''; searchRun.current++; discoverRun.current++; setTitles(null); setFound(null); setBusy(false); setError(''); };
  const changeKind = (next: DiscoveryKind) => { if (next !== kind) { reset(); setKind(next); } };
  const browse = () => { reset(); void discover(''); };
  const searchAlternates = async () => {
    const value = found?.value, id = ++discoverRun.current;
    if (!value) return;
    setFound(previous => previous && { ...previous, pending: true, error: '' });
    let aliases: string[] = [], unavailable = false;
    try {
      const preview = await previewTitles(base, [{ key: 'alternate-titles', kind: 'anime', title: value }], true);
      unavailable = preview.enabled === false;
      aliases = alternateTitles(preview.results?.[0]?.metadata, value);
    } catch { /* The query can still be edited and sent again. */ }
    if (id !== discoverRun.current) return;
    if (aliases.length) return discover(value, aliases);
    if (unavailable) setPreviewsOff(true);
    setFound(previous => previous && { ...previous, pending: false, error: unavailable ? 'TMDB title previews are unavailable.' : 'No alternate titles found. Try another spelling.' });
  };
  /** From an anime sheet: back to the page, searching every name TMDB knows. */
  const searchNames = (value: string, aliases: string[]) => { setQuery(value); void discover(value, aliases); };
  useEffect(() => {
    if (initialRequest) void search();
    return () => { searchRun.current++; discoverRun.current++; };
  }, [base]);
  const groups = useMemo(() => {
    const known = found?.mode === 'search' && kind === 'movie' ? (titles || []).flatMap(title => (title.torrents || []).map(release => release.hash || '')) : [];
    return groupReleases(found?.response?.results || [], known.filter(Boolean));
  }, [found?.response, found?.mode, kind, titles]);
  const showMore = () => {
    const response = found?.response;
    setFound(previous => previous && { ...previous, limit: previous.limit + 24 });
    if (response) void hydrate(response.results.slice(found.limit), kind, discoverRun.current);
  };
  return { kind, query, setQuery, titles, page, total, catalogTotal, busy, error, found, groups, posters, previewsOff, changeKind, browse, search, discover, searchAlternates, searchNames, showMore };
}
