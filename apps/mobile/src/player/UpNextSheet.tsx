import { useEffect, useRef } from 'react';
import { FlatList, Text, View } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from '../components/TvFocus';
import { episodeCode, episodeHeading, episodeWatched, isPrelude, nameFor, titleKey } from '../../../../packages/core/client/library';
import { itemKicker, markLabel } from '../../../../packages/core/client/title-text.js';
import { episodeArt, episodeTitle } from '../lib/episodes';
import { seasonKey, seasonLabel } from '../../../../packages/core/client/watch-progress.js';
import { IconButton, MediaArt, styles as t } from '../components/Matro';
import type { Item, Library } from '../lib/server';
import type { ArtProps } from '../components/LibraryParts';
import { colors, fonts } from '../theme';
import { SwitchRow } from './sheetParts';
import { confirmUnwatched } from '../lib/confirm';

type Props = ArtProps & { data: Library; episodes: Item[]; autoplay: boolean; canEdit: boolean; onAutoplay: (value: boolean) => void; onPlay: (item: Item) => void; onComplete: (item: Item) => void };

/** The Up next sheet for shows: remaining episodes in play order by season, mark watched, and the autoplay switch. */
export function UpNextSheet({ base, headers, data, episodes, autoplay, canEdit, onAutoplay, onPlay, onComplete }: Props) {
  const watched = (entry: Item) => episodeWatched(data, entry);
  // What the confirmation answers to: the sheet as it is by then, or null once it is closed.
  const latest = useRef<Pick<Props, 'data' | 'onComplete'> | null>(null);
  useEffect(() => { latest.current = { data, onComplete }; });
  useEffect(() => () => { latest.current = null; }, []);
  const toggle = (entry: Item) => {
    if (!watched(entry)) return onComplete(entry);
    void confirmUnwatched().then(yes => { const now = latest.current; if (yes && now && episodeWatched(now.data, entry)) now.onComplete(entry); });
  };
  const subtitle = episodes.length ? `${episodes.length} ${episodes.length === 1 ? 'episode' : 'episodes'}` : 'No more episodes';
  return <View style={{ flexShrink: 1 }}>
    <Text style={[t.muted, { marginBottom: 8 }]}>{subtitle}</Text>
    <SwitchRow label="Autoplay next" hint="Plays the next episode when one ends" value={autoplay} onChange={onAutoplay} />
    {episodes.length ? <FlatList removeClippedSubviews={isAndroidTv ? false : undefined} data={episodes} keyExtractor={entry => entry.id} showsVerticalScrollIndicator={false} renderItem={({ item: entry, index }) => {
      const label = episodeTitle(data, entry);
      return <View>
        {index === 0 || seasonKey(episodes[index - 1]) !== seasonKey(entry) ? <Text style={{ fontSize: 14, color: colors.text, fontFamily: fonts.semibold, marginTop: 14, marginBottom: 10 }}>{seasonLabel(seasonKey(entry))}</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, marginBottom: 5, opacity: watched(entry) ? .55 : 1 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Play ${label}`} onPress={() => onPlay(entry)} style={{ flex: 1, flexDirection: 'row', gap: 12, alignItems: 'center', padding: 8, minHeight: 58 }}>
            <MediaArt base={base} headers={headers} path={episodeArt(data, entry)} artKey={titleKey(entry)} title={nameFor(data, entry)} style={{ width: 88, height: 50, borderRadius: 6 }} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[t.dim, { fontSize: 11 }]} numberOfLines={1}>{itemKicker(entry, { name: nameFor(data, entry), code: episodeCode(entry), watched: watched(entry) })}</Text>
              <Text style={[t.text, { fontSize: 13 }]} numberOfLines={2}>{episodeHeading(entry, label)}</Text>
              <Text style={[t.dim, { fontSize: 11 }]}>{isPrelude(entry) ? 'Prelude' : entry.format}</Text>
            </View>
          </Pressable>
          {canEdit ? <IconButton name="check" label={`${markLabel(watched(entry))}: ${label}`} active={watched(entry)} onPress={() => toggle(entry)} /> : null}
        </View>
      </View>;
    }} /> : <Text style={[t.muted, { marginTop: 12 }]}>You’re on the last episode.</Text>}
  </View>;
}
