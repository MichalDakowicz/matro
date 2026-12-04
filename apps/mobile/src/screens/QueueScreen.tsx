import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Item, Library } from '../lib/server';
import { episodeCode, episodeMeta, formatTime, metadataFor, nameFor, playedLength, titleKey } from '../../../../packages/core/client/library';
import { autoplayHint, queueCounts, queueItems, queueKicker, queueMeta, splitQueue } from '../../../../packages/core/client/queue.js';
import { markLabel } from '../../../../packages/core/client/title-text.js';
import { runtimeText } from '../../../../packages/core/client/media-text.js';
import { episodeArt, episodeTitle, hidesSpoilers, progressText } from '../lib/episodes';
import { colors, fonts, radius, themed } from '../theme';
import { IconButton, MediaArt, Pill, ProgressBar, styles as t } from '../components/Matro';
import type { ArtProps } from '../components/LibraryParts';

type Props = ArtProps & { data: Library; layout: { top: number; bottom: number }; onPlay: (item: Item) => void; onMark: (item: Item, done: boolean) => void; onQueue: (ids: string[]) => void; onAutoplay: (on: boolean) => void; onBrowse: () => void };

/** MobileQueue artboard: what plays next, in order, with autoplay. The player itself stays a full-screen takeover. */
export default function QueueScreen({ data, layout, onPlay, onMark, onQueue, onAutoplay, onBrowse, ...art }: Props) {
  const done = (item: Item) => !!data.progress[item.id]?.completed, items = queueItems(data.queue, data.items), { hero, rest } = splitQueue(items, done), autoplay = data.preferences.autoplay !== false;
  const kicker = (item: Item) => queueKicker(item, { name: nameFor(data, item), code: episodeCode(item), year: metadataFor(data, item).year, watched: done(item) });
  const length = (item: Item) => {
    const progress = data.progress[item.id], m = metadataFor(data, item), minutes = hidesSpoilers(data, item) ? undefined : item.kind === 'show' ? episodeMeta(data, item)?.runtime : m.runtime;
    return playedLength(item, progress) && progress.position > 0 && !progress.completed ? progressText(data, item, formatTime(Math.max(0, playedLength(item, progress) - progress.position)), formatTime(progress.position)) : runtimeText(minutes) || item.format;
  };
  const clearAll = () => Alert.alert('Clear the queue?', 'Everything waiting in the queue is removed. Your library and watch progress are not touched.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Clear all', style: 'destructive', onPress: () => onQueue([]) }], { cancelable: true });
  const progress = hero && data.progress[hero.id], resume = !!progress && progress.position > 0 && !progress.completed;
  const actions = (item: Item) => <>
    <IconButton name="check" label={`${markLabel(done(item))}: ${episodeTitle(data, item)}`} active={done(item)} onPress={() => onMark(item, !done(item))} />
    <IconButton name="close" label={`Remove ${episodeTitle(data, item)} from the queue`} onPress={() => onQueue(data.queue.filter(id => id !== item.id))} />
  </>;
  return <ScrollView contentContainerStyle={{ paddingTop: layout.top + 76, paddingBottom: layout.bottom + 120, paddingHorizontal: 18 }} showsVerticalScrollIndicator={false}>
    <View style={[t.row, { justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 20 }]}>
      <View><Text accessibilityRole="header" style={t.heading}>Queue</Text><Text style={[t.muted, { marginTop: 2 }]}>{queueMeta(queueCounts(items, done))}</Text></View>
      <View style={t.row}>
        {items.some(done) && <Pressable onPress={() => onQueue(data.queue.filter(id => !data.progress[id]?.completed))} accessibilityRole="button" style={s.textButton}><Text style={[t.text, { fontFamily: fonts.medium }]}>Clear watched</Text></Pressable>}
        {items.length > 0 && <Pressable onPress={clearAll} accessibilityRole="button" style={s.textButton}><Text style={[t.text, { fontFamily: fonts.medium }]}>Clear all</Text></Pressable>}
      </View>
    </View>
    {hero && <View style={s.hero}>
      <MediaArt {...art} path={episodeArt(data, hero)} artKey={titleKey(hero)} title={nameFor(data, hero)} style={{ height: 170 }} />
      <View style={{ padding: 18, gap: 12 }}>
        <View style={{ gap: 2 }}><Text style={t.muted} numberOfLines={1}>{kicker(hero)}</Text><Text style={[t.sectionTitle, { fontSize: 20 }]} numberOfLines={2}>{episodeTitle(data, hero)}</Text></View>
        {resume && !hidesSpoilers(data, hero) && playedLength(hero, progress) > 0 && <ProgressBar value={progress!.position / playedLength(hero, progress)} />}
        <View style={t.row}><Pill label={resume ? 'Resume' : 'Play'} icon="play" primary onPress={() => onPlay(hero)} style={{ flex: 1 }} />{actions(hero)}</View>
      </View>
    </View>}
    {rest.length > 0 && <View style={{ marginTop: 24 }}>
      {hero && <Text accessibilityRole="header" style={[t.subTitle, { marginBottom: 8 }]}>Up next</Text>}
      {rest.map(item => <View key={item.id} style={[s.row, done(item) && { opacity: .55 }]}>
        <Pressable onPress={() => onPlay(item)} accessibilityRole="button" accessibilityLabel={`Play ${episodeTitle(data, item)}`} style={({ pressed }) => [s.play, pressed && { opacity: .7 }]}>
          <MediaArt {...art} path={episodeArt(data, item)} artKey={titleKey(item)} title={nameFor(data, item)} quiet style={{ width: 96, height: 54, borderRadius: radius.poster }} />
          <View style={{ flex: 1, gap: 2 }}><Text style={[t.dim, { fontFamily: fonts.medium }]} numberOfLines={1}>{kicker(item)}</Text><Text style={[t.text, { fontSize: 15, fontFamily: fonts.semibold }]} numberOfLines={1}>{episodeTitle(data, item)}</Text><Text style={t.dim}>{length(item)}</Text></View>
        </Pressable>
        {actions(item)}
      </View>)}
    </View>}
    {!items.length && <View style={s.empty}>
      <Text style={[t.text, { fontFamily: fonts.semibold, fontSize: 15 }]}>Nothing up next</Text>
      <Text style={[t.muted, { textAlign: 'center' }]}>Add episodes or movies from their title page.</Text>
      <Pill label="Browse library" primary onPress={onBrowse} style={{ alignSelf: 'stretch' }} />
    </View>}
    <Pressable onPress={() => onAutoplay(!autoplay)} accessibilityRole="switch" accessibilityState={{ checked: autoplay }} accessibilityLabel="Autoplay next" style={s.autoplay}>
      <View style={{ flex: 1, gap: 2 }}><Text style={[t.text, { fontFamily: fonts.medium, fontSize: 15 }]}>Autoplay next</Text><Text style={t.dim}>{autoplayHint(hero ?? items[0])}</Text></View>
      <View style={[s.toggle, autoplay && { backgroundColor: colors.primary }]}><View style={[s.knob, autoplay ? { left: 23, backgroundColor: colors.onPrimary } : { left: 3, backgroundColor: colors.text }]} /></View>
    </Pressable>
  </ScrollView>;
}
const s = themed(() => StyleSheet.create({
  textButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  hero: { borderRadius: radius.card, overflow: 'hidden', backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.hairline },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6 }, play: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56 },
  empty: { padding: 24, gap: 12, alignItems: 'center', borderRadius: radius.card, backgroundColor: colors.fill },
  autoplay: { marginTop: 28, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, borderRadius: radius.panel, backgroundColor: colors.fill },
  toggle: { width: 48, height: 28, borderRadius: radius.pill, backgroundColor: colors.track }, knob: { position: 'absolute', top: 3, width: 22, height: 22, borderRadius: radius.pill },
}));
