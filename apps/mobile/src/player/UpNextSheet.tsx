import { useEffect, useRef } from 'react';
import { Alert, FlatList, Text, View } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import { episodeCode, episodeHeading, isPrelude, metadataFor, nameFor, titleKey } from '../../../../packages/core/client/library';
import { autoplayHint, CLEAR_QUEUE_BODY, CLEAR_QUEUE_TITLE, queueCounts, queueKicker, queueMeta } from '../../../../packages/core/client/queue.js';
import { markLabel } from '../../../../packages/core/client/title-text.js';
import { episodeArt, episodeTitle } from '../lib/episodes';
import { seasonKey, seasonLabel } from '../../../../packages/core/client/watch-progress.js';
import { Icon, IconButton, MediaArt, styles as t } from '../components/Matro';
import type { Item, Library } from '../lib/server';
import type { ArtProps } from '../components/LibraryParts';
import { colors, fonts } from '../theme';
import { Chip, SwitchRow } from './sheetParts';
import { confirmUnwatched } from '../lib/confirm';

type Props = ArtProps & { data: Library; item: Item; queue: Item[]; autoplay: boolean; canEdit: boolean; onAutoplay: (value: boolean) => void; onPlay: (item: Item) => void; onRemove: (item: Item) => void; onComplete: (item: Item) => void; onClearWatched: () => void; onClearAll: () => void };

/** The queue sheet: play an entry, mark it watched, take it out, clear what is watched, and the autoplay switch. */
export function UpNextSheet({ base, headers, data, item, queue, autoplay, canEdit, onAutoplay, onPlay, onRemove, onComplete, onClearWatched, onClearAll }: Props) {
  const watched = (entry: Item) => !!data.progress[entry.id]?.completed;
  // What the confirmation answers to: the sheet as it is by then, or null once it is closed.
  const latest = useRef<Pick<Props, 'data' | 'onComplete'> | null>(null);
  useEffect(() => { latest.current = { data, onComplete }; });
  useEffect(() => () => { latest.current = null; }, []);
  const toggle = (entry: Item) => {
    if (!watched(entry)) return onComplete(entry);
    void confirmUnwatched().then(yes => { if (yes && latest.current?.data.progress[entry.id]?.completed) latest.current.onComplete(entry); });
  };
  const clearAll = () => Alert.alert(CLEAR_QUEUE_TITLE, CLEAR_QUEUE_BODY, [{ text: 'Cancel', style: 'cancel' }, { text: 'Clear all', style: 'destructive', onPress: onClearAll }], { cancelable: true });
  return <View style={{ flexShrink: 1 }}>
    <Text style={[t.muted, { marginBottom: 8 }]}>{queueMeta(queueCounts(queue, watched, item.id))}</Text>
    <SwitchRow label="Autoplay next" hint={autoplayHint(item)} value={autoplay} onChange={onAutoplay} />
    {canEdit && <View style={{ flexDirection: 'row', gap: 8 }}>
      {queue.some(entry => watched(entry) && entry.id !== item.id) ? <Chip label="Clear watched" onPress={onClearWatched} /> : null}
      {queue.some(entry => entry.id !== item.id) ? <Chip label="Clear all" onPress={clearAll} /> : null}
    </View>}
    <FlatList removeClippedSubviews={isAndroidTv ? false : undefined} data={queue} keyExtractor={entry => entry.id} showsVerticalScrollIndicator={false} renderItem={({ item: entry, index }) => {
      const label = episodeTitle(data, entry), now = entry.id === item.id;
      return <View>
        {entry.kind === 'show' && (index === 0 || seasonKey(queue[index - 1]) !== seasonKey(entry)) ? <Text style={{ fontSize: 14, color: colors.text, fontFamily: fonts.semibold, marginTop: 14, marginBottom: 10 }}>{seasonLabel(seasonKey(entry))}</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, marginBottom: 5, backgroundColor: now ? colors.tint : 'transparent', opacity: watched(entry) && !now ? .55 : 1 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Play ${label}`} onPress={() => onPlay(entry)} style={{ flex: 1, flexDirection: 'row', gap: 12, alignItems: 'center', padding: 8, minHeight: 58 }}>
            <MediaArt base={base} headers={headers} path={episodeArt(data, entry)} artKey={titleKey(entry)} title={nameFor(data, entry)} style={{ width: 88, height: 50, borderRadius: 6 }} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[t.dim, { fontSize: 11 }]} numberOfLines={1}>{queueKicker(entry, { name: nameFor(data, entry), code: episodeCode(entry), year: metadataFor(data, entry).year, watched: watched(entry) })}</Text>
              <Text style={[t.text, { fontSize: 13 }]} numberOfLines={2}>{entry.kind === 'show' ? episodeHeading(entry, label) : label}</Text>
              <Text style={[t.dim, { fontSize: 11 }]}>{now ? 'Now playing' : isPrelude(entry) ? 'Prelude' : entry.format}</Text>
            </View>
            {now && <Icon name="play" size={16} />}
          </Pressable>
          {canEdit && !now ? <>
            <IconButton name="check" label={`${markLabel(watched(entry))}: ${label}`} active={watched(entry)} onPress={() => toggle(entry)} />
            <IconButton name="close" label={`Remove ${label} from the queue`} onPress={() => onRemove(entry)} />
          </> : null}
        </View>
      </View>;
    }} />
  </View>;
}
