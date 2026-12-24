import { useState } from 'react';
import { FadeRow } from '../components/EdgeFade';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { File } from 'expo-file-system';
import type { Item, Library, Metadata, TrackPreference } from '../lib/server';
import type { SubtitleKind } from '../lib/admin';
import { episodeKey, episodeWatcher, includeEpisodeEditions, seasonKey, seasonKeys, seasonLabel, seasonOf } from '../../../../packages/core/client/watch-progress.js';
import { chosenEdition, addedPatch, editionDetail, trackKey, editionKey, editionNames, editionsOf, episodeCode, episodeEditionServer, episodeWatched, formatTime, metadataFor, nameFor, resumeItem, titleKey } from '../../../../packages/core/client/library';
import { markLabel, markSeasonLabel, markShowLabel, resumeLabel, saveLabel as saveText, seasonChip } from '../../../../packages/core/client/title-text.js';
import { plural, titleFacts } from '../lib/text';
import { confirmStartOver } from '../lib/confirm';
import { formatBytes } from '../../../../packages/core/client/media-text.js';
import { Chip, Icon, IconButton, MediaArt, Pill, Row, Sheet, styles as t } from '../components/Matro';
import { EpisodeRow } from '../components/EpisodeRow';
import { TitleFooter } from '../components/TitleFooter';
import type { ArtProps } from '../components/LibraryParts';
import { TopFade } from '../components/Shell';
import { TitleLinks, TitleRating, type RateProps } from '../components/TitleLinks';
import { Overview } from '../components/Overview';
import { Backdrop, Glass, GlassScope } from '../components/Glass';
import { MetadataSheet, SubtitleSheet } from '../components/TitleSheets';
import { SubtitleSearch } from '../player/SubtitleSearch';
import { ON_NEXT_PLAY, supportsFindSubtitles } from '../lib/find-subtitles';
import { colors, fonts, radius, themed } from '../theme';

type Props = ArtProps & {
  data: Library; items: Item[]; onBack: () => void; onPlay: (item: Item, start?: number) => void;
  /** Marks every item watched (done) or unwatched; items already in that state are skipped. */
  onMark: (items: Item[], done: boolean) => void;
  /** Present when the server can be reached: subtitle upload for everyone, TMDB fixes for the head account when the server has TMDB. */
  /** Adds a picked subtitle file: uploaded now, or queued when the server cannot be reached. Offline it only applies to saved titles. */
  subtitles?: { send: (item: Item, file: File, label: { name: string; language: string; kind: SubtitleKind }) => Promise<{ result: 'sent' | 'queued'; id?: number; track?: { id: number }; local?: number }>; notify: (text: string) => void;
    /** Makes an added subtitle the title's choice. */ remember: (key: string, patch: TrackPreference) => void };
  online?: { admin: boolean; tmdb: boolean; notify: (text: string) => void; onMetadata: (metadata: Record<string, Metadata>) => void };
  /** Ratings and the Mnemo button; present when the server can be reached. */
  rate?: RateProps; initialSeason?: number; /** The file the person opened, e.g. from history: what Play falls back to when nothing is in progress. */ opened?: string;
  /** Present on a server that reports editions: remembers the edition a title plays. */ onEdition?: (item: Item) => void;
  onSave?: (item: Item) => void; /** Opens the save dialog for a show: every episode, with `wanted` ticked. */ onSaveMany?: (items: Item[], wanted: Item[]) => void; onRemoveSaved?: (items: Item[]) => void; savedIds?: Set<string>; savingIds?: Set<string>; unavailableIds?: Set<string>;
};
type Menu = null | 'watched' | 'metadata' | 'edition';

export default function TitleScreen({ data, items, onBack, onPlay, onEdition, onMark, online, onSave, onSaveMany, onRemoveSaved, savedIds, savingIds, unavailableIds, rate, initialSeason, opened, subtitles, ...art }: Props) {
  const item = items[0], m = metadataFor(data, item), name = nameFor(data, item);
  const filmEditions = !!onEdition && item.kind === 'movie' && !!item.editionGroup && items.length > 1, choice = filmEditions ? chosenEdition(items, data.preferences, data.progress) : null;
  const target = choice?.item ?? resumeItem(data, items, items.find(i => i.id === opened)), p = data.progress[target.id];
  // The editions of one title or episode, and what picking one does: change the default, or change it and play.
  const [pick, setPick] = useState<{ editions: Item[]; start?: number; play: boolean } | null>(null);
  const editionsFor = (of: Item) => onEdition && editionKey(of) && (of.kind !== 'show' || episodeEditionServer(data)) ? editionsOf(data.items, of) : [];
  const start = (of: Item, from?: number) => {
    const editions = editionsFor(of);
    if (editions.length > 1 && chosenEdition(editions, data.preferences, data.progress).ask) { setPick({ editions, start: from, play: true }); setMenu('edition'); } else onPlay(of, from);
  };
  const choose = (edition: Item) => { const { play, start: from } = pick!; setMenu(null); setPick(null); onEdition?.(edition); if (play) onPlay(edition, from); };
  const insets = useSafeAreaInsets(), seasons = seasonKeys(items);
  const [season, setSeason] = useState(() => seasons.find(value => initialSeason !== undefined && String(value) === String(initialSeason)) ?? seasonKey(target)), [menu, setMenu] = useState<Menu>(null), [scrolled, setScrolled] = useState(false), [picked, setPicked] = useState<{ item: Item; file: File } | null>(null);
  const resume = p?.position > 0 && !p.completed, show = item.kind === 'show';
  // The watched lookup is built once per call, not once per episode.
  const done = (list: Item[]) => { const watched = episodeWatcher(data.items ?? [], data.progress); return list.length > 0 && list.every(i => watched(i)); };
  const inSeason = items.filter(i => seasonKey(i) === season);
  const facts = titleFacts(item, m, new Set(items.map(seasonOf)).size, items.length);
  const state = (id: string) => savedIds?.has(id) ? 'saved' : savingIds?.has(id) ? 'saving' : unavailableIds?.has(id) ? 'unavailable' : 'idle';
  const saveLabel = (id: string, episode = false) => saveText(state(id), episode);
  const close = (run: () => void) => { setMenu(null); run(); };
  const canSubtitle = (target: Item) => !!subtitles && (!!online || savedIds?.has(target.id) === true);
  // A server without the feature keeps the plain upload.
  const findable = supportsFindSubtitles(data);
  const [finding, setFinding] = useState<Item | null>(null);
  // Whatever was just added from this page is on when that film or episode is next played.
  const remember = (of: Item, uploadId: number) => subtitles!.remember(trackKey(of), addedPatch(of.id, { uploadId }));
  const pickSubtitles = async (target: Item) => {
    try {
      const result = await File.pickFileAsync({ mimeTypes: ['*/*'] });
      if (!result.canceled) setPicked({ item: target, file: result.result });
    } catch { subtitles?.notify('Couldn’t open the file picker.'); }
  };

  const header = <View>
    <MediaArt {...art} quiet path={m.backdrop || m.poster} artKey={titleKey(item)} title={name} style={{ position: 'absolute', top: 0, left: -18, right: -18, height: 420 + insets.top }}><LinearGradient colors={[colors.veil, colors.clear, colors.heroFade, colors.ground]} locations={[0, .24, .58, .96]} style={StyleSheet.absoluteFill} /></MediaArt>
    <View style={{ paddingTop: 260 + insets.top }}>
      <Text accessibilityRole="header" style={[t.display, { fontFamily: fonts.bold }]}>{name}</Text>
      {online?.admin && online.tmdb && <Pressable accessibilityRole="button" accessibilityLabel="Fix metadata" onPress={() => setMenu('metadata')} hitSlop={8} style={s.fix}><Text style={s.fixLabel}>Fix metadata</Text><Icon name="wrench" size={15} color={colors.dim} /></Pressable>}
      {m.tagline ? <Text style={[t.dim, { fontStyle: 'italic', marginTop: 12 }]}>{m.tagline}</Text> : null}
      {m.people?.length ? <Text style={[t.muted, { marginTop: 12 }]}>{m.peopleLabel} <Text style={t.text}>{m.people.slice(0, 3).join(', ')}</Text></Text> : null}
      <Text style={[t.dim, { marginTop: 12, lineHeight: 20 }]}>{facts}</Text>
      {m.overview ? <Overview text={m.overview} /> : null}
      <View style={[t.row, { marginTop: 20 }]}>
        {/* A film with editions folds the choice into Play: "Play · Director's Cut" and a chevron that opens the edition list. */}
        {filmEditions ? <View style={{ flex: 1, flexDirection: 'row', gap: 2 }}>
          <Pill preferredFocus={isAndroidTv} label={resume ? resumeLabel('', formatTime(p.position)) : choice!.ask ? 'Play' : 'Play · ' + editionNames(items).get(target.id)} icon="play" primary onPress={() => start(target)} style={{ flex: 1, borderTopRightRadius: 0, borderBottomRightRadius: 0 }} />
          <Pill label="" accessibilityLabel={`Edition: ${choice!.ask ? 'not chosen' : editionNames(items).get(target.id)}. Change`} icon="chevron" primary onPress={() => { setPick({ editions: items, play: false }); setMenu('edition'); }} style={{ width: 56, paddingHorizontal: 0, borderTopLeftRadius: 0, borderBottomLeftRadius: 0 }} />
        </View>
          : <Pill preferredFocus={isAndroidTv} label={resume ? resumeLabel(show ? episodeCode(target) : '', formatTime(p.position)) : 'Play now'} icon="play" primary onPress={() => start(target)} style={{ flex: 1 }} />}
      </View>
      <View style={[t.row, { marginTop: 10, flexWrap: 'wrap' }]}>
        {resume && <Pill label="Play from start" icon="restart" style={s.action} onPress={() => void confirmStartOver().then(yes => { if (yes) start(target, 0); })} />}
        {show && <Pill label="Mark watched" icon="check" style={s.action} onPress={() => setMenu('watched')} />}
        {onSave && (show ? onSaveMany && <Pill label="Save offline" icon="download" style={s.action} onPress={() => onSaveMany(items, inSeason)} />
          : <Pill label={saveLabel(target.id)} icon={state(target.id) === 'saved' ? 'check' : 'download'} style={s.action} disabled={state(target.id) !== 'idle'} onPress={() => onSave(target)} />)}
        {canSubtitle(target) && !show && <Pill label={findable ? 'Find subtitles' : 'Add subtitles'} icon={findable ? 'search' : 'plus'} style={s.action} onPress={() => findable ? setFinding(target) : void pickSubtitles(target)} />}
        {onRemoveSaved && <Pill label="Remove from this device" icon="trash" style={s.action} onPress={() => onRemoveSaved(includeEpisodeEditions(items, data.items))} />}
        {/* A film's watched state is a quiet text action, not a pill. */}
        {!show && <Pressable accessibilityRole="button" onPress={() => onMark([target], !done([target]))} hitSlop={8} style={s.quiet}><Text style={s.quietLabel}>{markLabel(done([target]))}</Text></Pressable>}
      </View>
      <TitleRating base={art.base} meta={m} show={show} seasons={[...new Set(items.map(seasonOf))].sort((a, b) => a - b)} initialSeason={initialSeason} rate={rate} notify={rate?.notify ?? online?.notify ?? (() => {})} />
      {show && <View style={{ marginTop: 28 }}><View style={t.sectionHeading}><Text accessibilityRole="header" style={[t.sectionTitle, { flex: 1 }]}>Episodes</Text><Text style={t.dim}>{items.filter(i => episodeWatched(data, i)).length} / {items.length} watched</Text></View><FadeRow style={{ marginHorizontal: -18 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 18, paddingBottom: 14 }}>{seasons.map(value => { const list = items.filter(i => seasonKey(i) === value); return <Chip key={value} small label={seasonChip(seasonLabel(value), list.filter(i => episodeWatched(data, i)).length, list.length)} selected={season === value} onPress={() => setSeason(value)} />; })}</FadeRow></View>}
    </View>
    {!onEdition && item.editionGroup && item.kind !== 'show' && items.length > 1 && <View style={{ marginTop: 24, gap: 8 }}>
      <Text accessibilityRole="header" style={t.sectionTitle}>Editions</Text>
      {items.map(edition => {
        const progress = data.progress[edition.id], size = formatBytes(edition.size || undefined);
        const position = progress?.position > 0 && !progress.completed ? 'Resume at ' + formatTime(progress.position) : null;
        const label = [edition.editionLabel || edition.title, edition.format, size, position].filter(Boolean).join(' · ');
        return <Pill key={edition.id} label={label} icon="play" onPress={() => onPlay(edition)} />;
      })}
    </View>}
  </View>;
  const footer = <TitleFooter {...art} item={item} meta={m} show={show} />;
  return <GlassScope><View style={s.fill}>
    <Backdrop style={s.fill}><FlatList removeClippedSubviews={isAndroidTv ? false : undefined} data={show ? inSeason : []} keyExtractor={i => i.id} contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: insets.bottom + 40 }} ListHeaderComponent={header} ListFooterComponent={footer} showsVerticalScrollIndicator={false}
      scrollEventThrottle={64} onScroll={e => { const far = e.nativeEvent.contentOffset.y > 160; if (far !== scrolled) setScrolled(far); }}
      renderItem={({ item: ep }) => <EpisodeRow {...art} data={data} ep={ep} save={state(ep.id) !== 'idle' ? saveLabel(ep.id, true) : undefined} current={episodeKey(ep) === episodeKey(target)} onPlay={() => start(ep)} onFind={findable && canSubtitle(ep) ? () => setFinding(ep) : undefined} edition={editionsFor(ep).length > 1 ? { label: (() => { const all = editionsFor(ep), now = chosenEdition(all, data.preferences, data.progress); return now.ask ? `${all.length} editions` : editionNames(all).get(now.item.id)!; })(), onPress: () => { setPick({ editions: editionsFor(ep), play: false }); setMenu('edition'); } } : undefined} />} />
    {scrolled && <TopFade extra={56} hold={52} />}</Backdrop>
    <Glass style={[s.back, { top: insets.top + 12 }]}><IconButton name="back" label="Close details" onPress={onBack} /></Glass>
    <TitleLinks meta={m} show={show} rate={rate} notify={rate?.notify ?? online?.notify ?? (() => {})} style={{ top: insets.top + 12 + 4 }} />
    <Sheet visible={menu === 'watched'} onClose={() => setMenu(null)} title="Mark watched">
      <Row icon="check" label={markSeasonLabel(done(inSeason))} detail={`${seasonLabel(season)} · ${plural(inSeason.length, 'episode')}`} onPress={() => close(() => onMark(inSeason, !done(inSeason)))} />
      <Row icon="check" label={markShowLabel(done(items))} detail={plural(items.length, 'episode')} last onPress={() => close(() => onMark(items, !done(items)))} />
    </Sheet>
    <Sheet visible={menu === 'edition'} onClose={() => { setMenu(null); setPick(null); }} title="Which edition?">
      {pick && (() => { const names = editionNames(pick.editions), now = chosenEdition(pick.editions, data.preferences, data.progress); return pick.editions.map((edition, index) => <Row key={edition.id} icon={pick.play ? 'play' : undefined} label={names.get(edition.id)!} detail={editionDetail(edition)} selected={!now.ask && now.item.id === edition.id} last={index === pick.editions.length - 1} onPress={() => choose(edition)} />); })()}
    </Sheet>
    <Sheet visible={!!finding} onClose={() => setFinding(null)} title="Find subtitles" keyboard>
      {finding && <SubtitleSearch key={finding.id} base={art.base} item={finding} name={name} user={data.user} preferences={data.preferences} offline={art.offline}
        toast={subtitles!.notify}
        onAdded={(track, open) => { remember(finding, track.id); if (!open) subtitles!.notify(ON_NEXT_PLAY); return ON_NEXT_PLAY; }} onAddFile={() => { setFinding(null); void pickSubtitles(finding); }} />}
    </Sheet>
    {subtitles && <SubtitleSheet send={async (target, file, label) => {
      const sent = await subtitles.send(target, file, label);
      // A queued file is chosen by its temporary id until the server has it.
      const added = sent.track?.id ?? sent.local;
      if (added !== undefined) remember(target, added);
      return { ...sent, message: sent.track ? ON_NEXT_PLAY : undefined };
    }} picked={picked} onClose={() => setPicked(null)} onDone={subtitles.notify} />}
    {online?.admin && online.tmdb && <MetadataSheet {...art} visible={menu === 'metadata'} items={items} name={name} onClose={() => setMenu(null)} onChanged={(metadata, message) => { online.onMetadata(metadata); online.notify(message); }} />}
  </View></GlassScope>;
}
const s = themed(() => StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.ground }, action: { height: 44, paddingHorizontal: 16 },
  back: { position: 'absolute', left: 14, borderRadius: radius.pill, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.hairlineStrong, zIndex: 20 },
  quiet: { minHeight: 44, paddingHorizontal: 8, justifyContent: 'center' }, quietLabel: { color: colors.muted, fontSize: 14 },
  fix: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, marginTop: 4 }, fixLabel: { color: colors.dim, fontSize: 14 },
}));
