import { StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable } from './TvFocus';
import { LinearGradient } from 'expo-linear-gradient';
import type { Item, Library } from '../lib/server';
import { episodeCode, episodeMeta, episodeWatched, formatTime, nameFor, playedLength, titleKey } from '../../../../packages/core/client/library';
import { runtimeText } from '../../../../packages/core/client/media-text.js';
import { episodeState } from '../../../../packages/core/client/title-text.js';
import { episodeTitle, hidesSpoilers } from '../lib/episodes';
import { Icon, MediaArt, ProgressBar, styles as t } from './Matro';
import type { ArtProps } from './LibraryParts';
import { colors, fonts, overArt, radius, themed } from '../theme';

type Props = ArtProps & { data: Library; ep: Item; save?: string; /** The episode Play would start now: a soft tint instead of a hard border. */ current?: boolean; onPlay: () => void; /** Present when the episode has other editions: the one it plays, and a way to change it. */ edition?: { label: string; onPress: () => void }; onFind?: () => void };

/** One episode on a title page: still, number and name, then `{runtime} · {state}` and the save state. */
export function EpisodeRow({ data, ep, save, current, onPlay, edition, onFind, ...art }: Props) {
  const e = episodeMeta(data, ep), progress = data.progress[ep.id], watched = episodeWatched(data, ep), label = episodeTitle(data, ep), hidden = hidesSpoilers(data, ep), length = playedLength(ep, progress);
  const line = [hidden ? '' : runtimeText(e?.runtime), episodeState(progress, formatTime, watched), save].filter(Boolean).join(' · ');
  // The code sits on the cover only, so the heading drops the "1." prefix; each episode is its own hairline-bordered row.
  return <View style={[s.entry, current && s.current]}>
    <Pressable onPress={onPlay} accessibilityLabel={`Play ${label}${watched ? ', watched' : ''}`} style={s.row}>
      <MediaArt {...art} quiet path={hidden ? undefined : e?.still} artKey={titleKey(ep)} title={nameFor(data, ep)} style={s.still}><LinearGradient colors={[colors.clear, overArt.shade]} style={StyleSheet.absoluteFill} /><Text style={s.code}>{episodeCode(ep)}</Text>{length > 0 && !watched && !hidden && <View style={s.progress}><ProgressBar onArt value={progress.position / length} /></View>}</MediaArt>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={[t.text, { fontFamily: fonts.medium, lineHeight: 20 }, watched && { color: colors.dim }]} numberOfLines={2}>{label}</Text>
        <Text style={[t.dim, { fontSize: 11 }]}>{line}</Text>
        {!hidden && e?.overview ? <Text numberOfLines={2} style={[t.dim, { fontSize: 11, lineHeight: 17 }]}>{e.overview}</Text> : null}
      </View>
    </Pressable>
    {(edition || onFind) && <View style={s.actions}>
      {onFind && <Pressable accessibilityRole="button" accessibilityLabel={`Find subtitles for ${label}`} onPress={onFind} hitSlop={6} style={s.edition}><Text style={[t.dim, { fontSize: 11 }]}>Find subtitles</Text></Pressable>}
      {edition && <Pressable accessibilityRole="button" accessibilityLabel={`Edition: ${edition.label}. Change`} onPress={edition.onPress} hitSlop={6} style={s.edition}><Text style={[t.dim, { fontSize: 11 }]}>{edition.label}</Text><Icon name="chevron" size={12} color={colors.dim} /></Pressable>}
    </View>}
  </View>;
}
const s = themed(() => StyleSheet.create({
  entry: { flexDirection: 'column', alignItems: 'stretch', gap: 0, marginBottom: 10, padding: 8, borderWidth: 1, borderColor: colors.hairline, borderRadius: radius.panel }, row: { flex: 1, flexDirection: 'row', gap: 14, alignItems: 'center' }, still: { width: 128, height: 76, borderRadius: radius.poster },
  current: { backgroundColor: colors.chip, borderColor: colors.clear }, actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: 12 }, edition: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: 6 },
  code: { position: 'absolute', bottom: 8, left: 8, color: overArt.text, fontSize: 10, fontFamily: fonts.mono }, progress: { position: 'absolute', bottom: 0, left: 0, right: 0 },
}));
