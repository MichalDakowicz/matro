import { useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, radius, themed } from '../theme';
import { addMessage, previewFacts } from '../../../../packages/core/client/download-rules.js';
import { matchesEpisode } from '../../../../packages/core/client/download-text.js';
import { previewTitles, type DiscoveryKind, type TitlePreview } from '../lib/admin';
import { filterReleases, filterValues, RELEASE_FILTERS, type Release, type ReleaseFilter, type SeasonDownload, type SendBody, type Title } from '../lib/download-state';
import { alternateTitles } from '../lib/names';
import type { ReleaseGroup } from '../lib/release-groups';
import { plural } from '../lib/text';
import type { Downloads } from '../lib/useDownloads';
import { ReleaseRows, SeasonBlock } from './DownloadReleases';
import { Field, SeedChoice } from './DownloadForms';
import { Chip, MediaArt, Pill, Sheet, styles as t } from './Matro';
import type { ArtProps } from './LibraryParts';
import { failure } from '../lib/network-errors';

export type Picked = { type: 'movie' | 'show'; title: Title } | { type: 'group'; group: ReleaseGroup; kind: DiscoveryKind };
type SeriesData = { releases: Release[]; page: number; lastPage: number; total: number; nextPage: number | null };
type Props = ArtProps & { picked: Picked; downloads: Downloads; initialSeason: string; onClose: () => void; onSent: (message: string) => void; onSearchNames: (title: string, aliases: string[]) => void };
export const openSeriesSource = (id: string) => void Linking.openURL(id === 'license' ? 'https://creativecommons.org/licenses/by-sa/4.0/' : `https://www.tvmaze.com/shows/${Number(id)}`);

/** The release sheet for one movie, series or release group. Mounted per opened title, so its state starts clean. */
export default function DownloadDetail({ base, headers, picked, downloads, initialSeason, onClose, onSent, onSearchNames }: Props) {
  const source = picked.type === 'group' ? picked.group : picked.title;
  const anime = picked.type === 'group' && picked.kind === 'anime';
  const groupReleases = picked.type === 'group' ? picked.group.releases as unknown as Release[] : [];
  const indexed = picked.type !== 'show' || picked.title.indexed !== false;
  const seriesTitle = picked.type === 'show' || picked.type === 'group' && picked.group.downloadKind === 'show';
  const indexedSeasons = groupReleases.flatMap(item => item.season && item.season > 0 ? [item.season] : []);
  const [metadata, setMetadata] = useState<TitlePreview['metadata']>(null);
  const [season, setSeason] = useState(initialSeason || String(indexedSeasons.length ? Math.min(...indexedSeasons) : 1)), [episode, setEpisode] = useState(''), [quality, setQuality] = useState('');
  const [series, setSeries] = useState<SeriesData | null>(null), [loading, setLoading] = useState(false), [failed, setFailed] = useState('');
  const [episodeSearch, setEpisodeSearch] = useState<{ season: string; episode: string; quality: string } | null>(null);
  const [seasonData, setSeasonData] = useState<SeasonDownload | null>(null), [seasonNotice, setSeasonNotice] = useState(''), [finding, setFinding] = useState(false);
  const [filter, setFilter] = useState<ReleaseFilter>({}), [kinds, setKinds] = useState<Record<string, string>>({}), [notes, setNotes] = useState<Record<string, string>>({});
  const run = useRef(0), batch = useRef('');

  const loadSeries = async (page = 1) => {
    const filters = page === 1 ? { season, episode, quality } : episodeSearch;
    if (!filters || !/^\d{1,2}$/.test(filters.season) || !/^\d{1,4}$/.test(filters.episode)
      || Number(filters.episode) < 1 || Number(filters.episode) > (anime ? 9999 : 999)) {
      setFailed('Enter a season and episode number to search.');
      return;
    }
    if (page === 1) {
      setEpisodeSearch(filters); setSeries(null); setFilter({});
      if (seasonData?.season !== Number(season)) setSeasonData(null);
    }
    setFailed(''); setSeasonNotice('');
    if (picked.type !== 'show') return;
    const id = ++run.current;
    setLoading(true);
    try {
      const result = await downloads.call('series-releases', { id: picked.title.id, page, ...filters });
      if (id === run.current) setSeries(result);
    } catch (error) { if (id === run.current) { setSeries(null); setFailed(failure(error, 'Download request failed.')); } }
    finally { if (id === run.current) setLoading(false); }
  };
  useEffect(() => {
    let live = true;
    const kind = picked.type === 'group' ? picked.kind : picked.type;
    const type = anime && groupReleases.every(item => !item.canChooseDownloadKind) ? (source as ReleaseGroup).downloadKind === 'movie' ? 'movie' : 'tv' : undefined;
    void previewTitles(base, [{ key: 'selected', kind, title: source.title, year: source.year, tmdbId: source.tmdbId, imdbId: source.imdbId, ...(type ? { type } : {}) }], true)
      .then(result => { if (live) setMetadata(result.results?.[0]?.metadata || null); }).catch(() => {});
    if (seriesTitle && indexed) void findSeason();
    return () => { live = false; run.current++; if (batch.current) downloads.forgetBatch(batch.current); };
  }, []);

  const episodeReleases = seriesTitle ? episodeSearch ? groupReleases.filter(item => matchesEpisode(item, episodeSearch)) : [] : groupReleases;
  const shown = picked.type === 'show' ? series?.releases || [] : picked.type === 'movie' ? picked.title.torrents || [] : filterReleases(episodeReleases, filter);
  const findSeason = async (page = 1, filters = { season, quality }, fromEpisode?: number) => {
    if (!/^\d{1,2}$/.test(filters.season)) {
      setSeasonData(null); setSeasonNotice('Enter a season to find a season download.');
      return;
    }
    const id = ++run.current;
    if (page === 1) { setSeasonData(null); setSeries(null); setEpisodeSearch(null); setFilter({}); }
    setFailed('');
    setFinding(true); setLoading(false); setSeasonNotice('Finding matching season releases…');
    try {
      const options = picked.type === 'group'
        ? { [anime ? 'animeSelections' : 'releaseSelections']: groupReleases.map(item => item.selectionId).filter(Boolean), aliases: alternateTitles(metadata, ''), season: filters.season }
        : { id: picked.title.id, ...filters, page, seasonDownload: true, ...(fromEpisode ? { fromEpisode } : {}) };
      const result: SeasonDownload = await downloads.call('series-releases', options);
      if (id !== run.current) return;
      batch.current = result.batch?.id || '';
      setSeasonData(result); setSeasonNotice('');
    } catch (error) { if (id === run.current) setSeasonNotice(failure(error, 'Download request failed.')); }
    finally { if (id === run.current) setFinding(false); }
  };
  const send = async (body: SendBody, report: (value: string) => void) => {
    report('');
    try {
      const result = await downloads.send(body);
      if (!result) return;
      const value = addMessage(result, 'the server', { batch: !!body.seasonDownloadId });
      report(value); onSent(value);
    } catch (error) { report(failure(error, 'Download request failed.')); }
  };
  const sendRelease = (item: Release) => {
    const id = item.selectionId || item.hash || '';
    const body = item.selectionId ? { selectionId: item.selectionId, ...(item.canChooseDownloadKind ? { downloadKind: kinds[id] || 'show' } : {}) } : { hash: item.hash };
    void send(body, value => setNotes(previous => ({ ...previous, [id]: value })));
  };
  const text = previewFacts(metadata, source);
  const title = metadata?.title || source.title, year = metadata?.year || source.year;
  const fallback = picked.type === 'movie' ? picked.title.language || 'Language unavailable' : picked.type === 'show' ? [picked.title.language, picked.title.status, ...(picked.title.genres || [])].filter(Boolean).join(' · ') : '';
  const facts = [year, metadata ? text.facts : fallback].filter(Boolean).join(' · ');
  const filterable = anime ? RELEASE_FILTERS.map(([field, label, any]) => ({ field, label, any, values: filterValues(episodeReleases, field) })).filter(row => row.values.length) : [];
  const close = () => { downloads.asking?.answer(null); onClose(); };
  const credit = <View style={{ marginTop: 18, gap: 2 }}><Text style={t.dim}>Metadata from TVmaze · summaries shortened · CC BY-SA 4.0</Text>
    <View style={[t.row, { flexWrap: 'wrap' }]}><Pill label="TVmaze source" compact onPress={() => openSeriesSource((source as Title).id)} /><Pill label="CC BY-SA 4.0" compact onPress={() => openSeriesSource('license')} /></View></View>;

  return <Sheet visible keyboard onClose={close} title={title}>
    {downloads.asking ? <SeedChoice answer={downloads.asking.answer} /> : <>
      <View style={[t.row, { alignItems: 'flex-start', gap: 12 }]}>
        {metadata?.poster ? <MediaArt base={base} headers={headers} path={metadata.poster} style={s.poster} /> : null}
        <View style={{ flex: 1, gap: 8 }}>{facts ? <Text style={t.dim}>{facts}</Text> : null}{(picked.type !== 'group' || metadata) ? <Text style={t.muted}>{text.overview}</Text> : null}</View>
      </View>
      {[text.aliases, text.cast, text.credit].filter(Boolean).map(line => <Text key={line} style={[t.dim, { marginTop: 8 }]}>{line}</Text>)}
      {anime && text.aliases ? <Pill label="Search with alternate titles" compact style={s.start} onPress={() => { close(); onSearchNames(source.title, alternateTitles(metadata, source.title)); }} /> : null}
      {!indexed ? <><Text style={[t.muted, { marginTop: 16 }]}>No release index is available for this series. You can add a series magnet on the Downloads page.</Text>{credit}</> : <>
        {picked.type === 'movie' && <Text style={s.heading}>{plural(shown.length, 'release')} · choose quality</Text>}
        {seriesTitle && <View style={{ gap: 12, marginTop: 16 }}>
          <View style={[t.row, { gap: 12 }]}><Field label="Season" value={season} onChangeText={setSeason} keyboardType="number-pad" style={{ flex: 1 }} /><Field label={anime ? 'Episode or absolute number' : 'Episode'} value={episode} onChangeText={setEpisode} keyboardType="number-pad" style={{ flex: 1 }} /></View>
          {picked.type === 'show' && <View accessibilityRole="radiogroup" accessibilityLabel="Resolution" style={s.chips}>{['', '480p', '576p', '720p', '1080p', '1440p', '2160p'].map(value => <Chip small key={value} label={value || 'All resolutions'} selected={quality === value} onPress={() => setQuality(value)} />)}</View>}
          <View style={s.chips}><Pill label="Find season download" compact primary disabled={loading || finding} onPress={() => void findSeason()} /><Pill label="Search episode" compact disabled={loading || finding} onPress={() => void loadSeries()} /></View>
          <SeasonBlock data={seasonData} notice={seasonNotice} downloads={downloads} busy={finding || loading} onSend={body => void send(body, setSeasonNotice)} onOlder={page => void findSeason(page, { season: String(seasonData?.season ?? season), quality }, seasonData?.from || undefined)} />
        </View>}
        {picked.type === 'group' && episodeReleases.length > 0 && <Text style={s.heading}>{seriesTitle ? 'Episode releases' : plural(episodeReleases.length, 'release')} · most seeded first</Text>}
        {filterable.map(row => <View key={row.field} accessibilityRole="radiogroup" accessibilityLabel={row.label} style={{ gap: 6, marginTop: 8 }}><Text style={t.dim}>{row.label}</Text><View style={s.chips}>{['', ...row.values].map(value => <Chip small key={value} label={value || row.any} selected={(filter[row.field] || '') === value} onPress={() => setFilter(previous => ({ ...previous, [row.field]: value }))} />)}</View></View>)}
        {Object.values(filter).some(Boolean) && <Text accessibilityLiveRegion="polite" style={[t.muted, { marginTop: 10 }]}>{shown.length ? `${plural(shown.length, 'matching release')}.` : 'No releases match these filters.'}</Text>}
        {episodeSearch && (loading || !shown.length && !failed) ? <Text accessibilityLiveRegion="polite" style={[t.muted, { marginVertical: 14 }]}>{loading ? 'Searching for episode releases…' : 'No matching releases for this episode.'}</Text> : null}
        {failed ? <Text accessibilityRole="alert" style={s.warn}>{failed}</Text> : null}
        <ReleaseRows releases={shown} type={picked.type} downloads={downloads} notes={notes} blocked={loading} kinds={kinds} onKind={(id, value) => setKinds(previous => ({ ...previous, [id]: value }))} onSend={sendRelease} />
        {picked.type === 'show' && series?.nextPage ? <Pill label="More episode releases" compact disabled={loading} style={s.start} onPress={() => void loadSeries(series.nextPage!)} /> : null}
        {picked.type === 'show' && series && episodeSearch && Number(episodeSearch.episode) > 1
          ? <Pill label={`Find season from episode ${episodeSearch.episode}`} compact disabled={loading || finding} style={s.start} onPress={() => { setSeason(episodeSearch.season); setQuality(episodeSearch.quality); void findSeason(1, episodeSearch, Number(episodeSearch.episode)); }} /> : null}
        {!downloads.config?.server ? <Text style={[t.dim, { marginTop: 12 }]}>Connect this destination in Download settings first.</Text> : null}
        {picked.type === 'show' && credit}
      </>}
    </>}
  </Sheet>;
}
const s = themed(() => StyleSheet.create({
  poster: { width: 64, height: 96, borderRadius: radius.poster },
  heading: { color: colors.dim, fontFamily: fonts.regular, fontSize: 12, marginTop: 20, marginBottom: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  start: { alignSelf: 'flex-start', marginTop: 12 },
  warn: { color: colors.warn, fontFamily: fonts.regular, fontSize: 13 },
}));
