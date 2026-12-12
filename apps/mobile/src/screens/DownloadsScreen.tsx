import { BackRow } from '../components/BackRow';
import { useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import DownloadActivity from '../components/DownloadActivity';
import DownloadDetail, { openSeriesSource, type Picked } from '../components/DownloadDetail';
import { MAGNET_TITLES, MagnetSheet, SettingsSheet } from '../components/DownloadForms';
import { useGridAnchor, type ArtProps } from '../components/LibraryParts';
import { Icon, IconButton, MediaArt, Pill, styles as t } from '../components/Matro';
import ReleaseCards from '../components/ReleaseCards';
import { FocusInput as TextInput, FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import type { DiscoveryKind } from '../lib/admin';
import type { Title } from '../lib/download-state';
import type { MovieRequest } from '../lib/server';
import { plural } from '../lib/text';
import { useCatalog } from '../lib/useCatalog';
import { useDownloads } from '../lib/useDownloads';
import { colors, fonts, overArt, radius, themed, useSceneActive } from '../theme';
import { failure, plainNotice } from '../lib/network-errors';

const KINDS: [DiscoveryKind, string, string][] = [['movie', 'Movies', 'Search a movie title'], ['show', 'Series', 'Search a series title'], ['anime', 'Anime', 'Search an anime title']];
const SOURCES: Record<DiscoveryKind, string> = { movie: 'Movies from YTS and configured sources.', show: 'Titles from TVmaze · season packs from The RarBg · episodes from EZTV.', anime: 'Season packs from The RarBg · releases from Nyaa and configured sources.' };

export default function DownloadsScreen({ base, headers, initialRequest }: ArtProps & { initialRequest?: MovieRequest | null }) {
  const insets = useSafeAreaInsets(), { width } = useWindowDimensions(), columns = Math.max(3, Math.floor((width - 24) / 108)), cardWidth = (width - 36 - (columns - 1) * 12) / columns;
  const downloads = useDownloads(base, useSceneActive()), catalog = useCatalog(base, downloads.call, initialRequest);
  const { kind, titles, found, busy, query } = catalog;
  const [picked, setPicked] = useState<Picked | null>(null), [sheet, setSheet] = useState<'settings' | 'magnet' | null>(null);
  const [notice, setNotice] = useState(''), [error, setError] = useState('');
  const anchor = useGridAnchor(titles || [], columns, title => title.id);
  const [, , placeholder] = KINDS.find(([value]) => value === kind)!;
  const attempt = (work: () => Promise<void>) => { setError(''); void work().catch(e => setError(failure(e, 'Download request failed.'))); };
  const remove = (hash: string, title: string) => Alert.alert('Remove download?', `${title}\n\nThe transfer will stop and disappear from Downloads. Downloaded files stay on disk.`, [
    { text: 'Keep download', style: 'cancel' },
    { text: 'Remove download', style: 'destructive', onPress: () => attempt(async () => { await downloads.remove(hash); setNotice('Download removed. Files kept on disk.'); }) }
  ]);
  const browseLabel = 'Browse titles';
  const heading = found?.mode === 'browse' ? browseLabel : kind === 'anime' ? 'Anime releases' : 'Additional releases';
  const showReleases = kind === 'anime' || !!found && (found.mode === 'browse' || found.pending || !!catalog.groups.length || !!found.error || !!found.response?.warnings?.length || !!found.response?.prowlarrEnabled);
  const empty = kind === 'anime' || found?.mode === 'browse' ? null
    : busy && !titles ? [kind === 'movie' ? 'Searching the movie catalog…' : 'Searching series titles…', '']
    : !titles ? kind === 'movie' ? ['Find your next movie.', 'Search the catalog, choose a release, and send it to the server.'] : ['Find your next series.', 'Search for a show and choose a season to download.']
    : !titles.length ? kind === 'movie' ? ['No movies found.', 'Try another title or spelling.'] : ['No series found.', 'Try another title or spelling, or add a series magnet.'] : null;
  const movieCount = catalog.catalogTotal ? `${catalog.total} of ${catalog.catalogTotal} movies` : plural(catalog.total, 'movie');
  const count = !titles?.length ? '' : kind === 'movie' ? `${movieCount} · page ${catalog.page} · catalog: YTS` : `${titles.length} series · metadata: TVmaze`;

  const header = <>
    <BackRow />
    <View style={[t.sectionHeading, { alignItems: 'flex-start' }]}><View style={{ flex: 1 }}><Text accessibilityRole="header" style={t.heading}>Download to the server</Text><Text style={[t.dim, { marginTop: 8 }]}>Find movies, series, and anime.</Text></View>
      <View style={t.row}><IconButton name="plus" label={MAGNET_TITLES[kind]} onPress={() => setSheet('magnet')} /><IconButton name="wrench" label="Download settings" onPress={() => setSheet('settings')} /></View></View>
    {error || catalog.error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn, marginBottom: 12 }]}>{error || catalog.error}</Text> : null}
    {notice ? <Pressable accessibilityHint="Dismiss" accessibilityLiveRegion="polite" onPress={() => setNotice('')} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={t.muted}>{notice}</Text></Pressable> : null}
    {downloads.config && !downloads.config.server ? <View style={s.connect}><Text accessibilityRole="header" style={t.sectionTitle}>Connect a download client</Text>
      <Text style={t.muted}>Downloads go through qBittorrent on the server. Connect it to add downloads; you can browse and search the catalog first.</Text>
      <Pill label="Connect download client" compact primary onPress={() => setSheet('settings')} style={{ alignSelf: 'flex-start' }} /></View> : null}
    <DownloadActivity base={base} headers={headers} downloads={downloads} onRemove={remove} onRetry={id => attempt(() => downloads.retry(id))} />
    <View style={[t.row, { marginTop: 22, marginBottom: 18, flexWrap: 'wrap' }]}>{KINDS.map(([value, label]) => <Pill key={value} compact label={label} selected={kind === value} onPress={() => { setPicked(null); catalog.changeKind(value); }} />)}<Pill compact label={browseLabel} icon="arrows" selected={found?.mode === 'browse'} onPress={catalog.browse} /></View>
    <View style={s.search}><Icon name="search" /><TextInput accessibilityLabel={placeholder} placeholder={placeholder} placeholderTextColor={colors.dim} value={query} onChangeText={catalog.setQuery} onSubmitEditing={() => void catalog.search()} returnKeyType="search" style={s.input} /><Pill label="Search" compact primary disabled={busy || !query.trim()} onPress={() => void catalog.search()} /></View>
    {kind === 'movie' && initialRequest?.year ? <Text style={[t.dim, { marginTop: 12 }]}>Requested movie · {initialRequest.title} ({initialRequest.year})</Text> : null}
    <Text style={[t.dim, { marginTop: 12, lineHeight: 19 }]}>{SOURCES[kind]}</Text>
    <View style={{ marginTop: 28, marginBottom: 14 }}><Text accessibilityRole="header" style={t.sectionTitle}>Results</Text>{count ? <Text style={[t.dim, { marginTop: 4 }]}>{count}</Text> : null}</View>
    {empty ? <View accessibilityLiveRegion="polite" style={s.empty}><Text style={[t.sectionTitle, { textAlign: 'center' }]}>{empty[0]}</Text>{empty[1] ? <Text style={[t.muted, { textAlign: 'center', marginTop: 10 }]}>{empty[1]}</Text> : null}</View> : null}
  </>;
  const footer = <View>
    {titles?.length && kind === 'movie' ? <View style={[t.row, { marginVertical: 18 }]}><Pill label="Previous page" compact disabled={catalog.page <= 1 || busy} onPress={() => void catalog.search(catalog.page - 1, false)} /><Pill label="Next page" compact disabled={catalog.page * 20 >= catalog.total || busy} onPress={() => void catalog.search(catalog.page + 1, false)} /></View> : null}
    {kind === 'show' && titles?.length ? <Text accessibilityRole="link" style={[t.dim, { marginBottom: 12 }]} onPress={() => openSeriesSource('license')}>Metadata from TVmaze · summaries shortened · CC BY-SA 4.0</Text> : null}
    {showReleases ? <ReleaseCards base={base} headers={headers} cardWidth={cardWidth} onOpen={group => setPicked({ type: 'group', group, kind: (group.kind || kind) as DiscoveryKind })} onRetry={() => void catalog.discover(found?.value || '', found?.aliases)} onMore={catalog.showMore}
      view={{ heading, groups: catalog.groups, pending: !!found?.pending, searched: !!found?.response, warnings: found?.response?.warnings || [], error: plainNotice(found?.error || ''), limit: found?.limit || 24, posters: catalog.posters }} /> : null}
    {kind === 'anime' && found?.mode === 'search' && !catalog.previewsOff ? <Pill label="Try alternate titles" compact disabled={found.pending} onPress={() => void catalog.searchAlternates()} style={{ alignSelf: 'flex-start', marginBottom: 18 }} /> : null}
  </View>;
  const card = ({ item: title }: { item: Title }) => {
    const added = title.torrents?.some(release => release.hash && downloads.sent.has(release.hash)), best = title.torrents?.[0]?.quality;
    const badge = kind === 'movie' ? best?.toUpperCase() : title.indexed === false ? 'NO INDEX' : '';
    const meta = (kind === 'movie' ? [title.year, plural(title.torrents?.length || 0, 'release')] : [title.year, title.status, title.indexed === false && 'No release index']).filter(Boolean).join(' · ');
    return <Pressable accessibilityRole="button" accessibilityLabel={[`Open ${title.title}`, meta, badge, added && 'Added'].filter(Boolean).join(', ')} onPress={() => setPicked({ type: kind === 'movie' ? 'movie' : 'show', title })} style={{ width: cardWidth, marginBottom: 22 }}>
      <MediaArt base={base} headers={headers} path={title.poster} title={title.poster ? undefined : title.title} style={{ width: cardWidth, height: cardWidth * 1.5, borderRadius: 8 }}>
        {badge ? <Text style={s.badge}>{badge}</Text> : null}{added ? <View style={s.added}><Icon name="check" size={12} color={overArt.text} /></View> : null}
      </MediaArt>
      {title.poster ? <Text numberOfLines={1} style={s.cardTitle}>{title.title}</Text> : null}<Text numberOfLines={2} style={[t.dim, { fontSize: 11, marginTop: title.poster ? 3 : 8 }]}>{meta}</Text>
    </Pressable>;
  };
  return <View style={{ flex: 1 }}>
    <FlatList {...anchor} removeClippedSubviews={isAndroidTv ? false : undefined} key={`${kind}:${columns}`} data={titles || []} numColumns={columns} keyExtractor={title => title.id} extraData={downloads.sent} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: insets.bottom + 104 }} columnWrapperStyle={{ gap: 12 }} ListHeaderComponent={header} ListFooterComponent={footer} renderItem={card} />
    {picked ? <DownloadDetail base={base} headers={headers} picked={picked} downloads={downloads} initialSeason={String(initialRequest?.season ?? '')} onClose={() => setPicked(null)} onSent={setNotice} onSearchNames={catalog.searchNames} /> : null}
    {sheet === 'settings' ? <SettingsSheet downloads={downloads} onClose={() => setSheet(null)} onSaved={setNotice} /> : null}
    {sheet === 'magnet' ? <MagnetSheet kind={kind} downloads={downloads} onClose={() => setSheet(null)} onSaved={setNotice} /> : null}
  </View>;
}
const s = themed(() => StyleSheet.create({
  search: { height: 52, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 18, paddingRight: 5, backgroundColor: colors.chip },
  input: { flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 0 },
  connect: { gap: 10, padding: 18, borderRadius: radius.panel, borderWidth: 1, borderColor: colors.hairline, backgroundColor: colors.panel, marginTop: 6 },
  cardTitle: { color: colors.text, fontFamily: fonts.medium, fontSize: 12.5, marginTop: 8 },
  empty: { alignItems: 'center', justifyContent: 'center', paddingVertical: 32, paddingHorizontal: 12 },
  badge: { position: 'absolute', top: 8, left: 8, color: overArt.text, backgroundColor: overArt.badge, fontFamily: fonts.semibold, fontSize: 9, letterSpacing: .8, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 5, overflow: 'hidden' },
  added: { position: 'absolute', top: 6, right: 6, width: 22, height: 22, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: overArt.badge },
}));
