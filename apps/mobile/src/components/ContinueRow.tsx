import { useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable, isAndroidTv } from './TvFocus';
import { LinearGradient } from 'expo-linear-gradient';
import type { Item, Library } from '../lib/server';
import { episodeCode, formatTime, metadataFor, nameFor, playedLength, titleKey } from '../../../../packages/core/client/library';
import { colors, fonts, overArt, radius, themed } from '../theme';
import { Icon, MediaArt, ProgressBar, styles as t } from './Matro';
import { Lift } from './Motion';
import { progressText } from '../lib/episodes';
import type { ArtProps } from './LibraryParts';
import { frameFailed } from '../lib/browse-identity';
import { continueFramePath } from '../player/playerTools';

/** The moment playback stopped, over the backdrop; a frame the server cannot give leaves the backdrop showing. */
function StoppedFrame({ uri, headers }: { uri: string; headers: Record<string, string> }) {
  const [failed, setFailed] = useState<{ uri: string; headers: object } | null>(null);
  return frameFailed(failed, uri, headers) ? null : <Image source={{ uri, headers }} resizeMode="cover" onError={() => setFailed({ uri, headers })} style={StyleSheet.absoluteFill} />;
}

export function ContinueRow({ data, items, onPlay, onRemove, ...art }: ArtProps & { data: Library; items: Item[]; onPlay: (item: Item) => void; onRemove: (item: Item) => void }) {
  if (!items.length) return null;
  return <View style={t.section}><View style={t.sectionHeading}><Text accessibilityRole="header" style={t.sectionTitle}>Continue watching</Text><Text style={t.dim}>{items.length} in progress</Text></View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -18 }} contentContainerStyle={{ paddingHorizontal: 18, gap: 12 }}>
      {items.map((item, index) => { const m = metadataFor(data, item), progress = data.progress[item.id], length = playedLength(item, progress), known = length > 0, spoiler = data.preferences.spoilerSafe === true && item.kind === 'show' && !progress?.completed; return <View key={item.id} style={{ width: 240, marginBottom: isAndroidTv ? 30 : 0 }}><Lift flat hasTVPreferredFocus={isAndroidTv && index === 0} accessibilityRole="button" accessibilityLabel={`Resume ${nameFor(data, item)}`} onPress={() => onPlay(item)}><MediaArt {...art} quiet path={m.backdrop} artKey={titleKey(item)} title={nameFor(data, item)} style={{ width: 240, height: 135, borderRadius: radius.panel }}>
        {!spoiler && !art.offline && <StoppedFrame uri={art.base + continueFramePath(item.id, (progress?.position || 0) - 1, 480)} headers={art.headers} />}
        <LinearGradient colors={[colors.clear, overArt.shadeDeep]} style={StyleSheet.absoluteFill} />
        <View style={s.cwPlay}><Icon name="play" size={19} color={overArt.text} /></View><View style={s.cwText}><Text numberOfLines={1} style={[t.text, t.onArt, { fontSize: 13, fontFamily: fonts.medium }]}>{nameFor(data, item)}{item.kind === 'show' ? ` · ${episodeCode(item)}` : ''}</Text><Text style={[t.dim, t.onArtDim, { fontSize: 11 }]}>{known ? progressText(data, item, formatTime(Math.max(0, length - progress.position)), formatTime(progress.position)) : 'Up next'}</Text>{known && !spoiler && <ProgressBar onArt thick value={progress.position / length} />}</View>
      </MediaArt></Lift><Pressable accessibilityRole="button" accessibilityLabel={`Remove ${nameFor(data, item)} from Continue watching`} onPress={() => onRemove(item)} hitSlop={8} style={[s.remove, isAndroidTv && { top: undefined, bottom: -26 }]}><Icon name="close" size={14} color={overArt.text} /></Pressable></View>; })}
    </ScrollView>
  </View>;
}

const s = themed(() => StyleSheet.create({
  cwPlay: { position: 'absolute', top: 48, left: 108 }, cwText: { position: 'absolute', left: 14, right: 14, bottom: 12, gap: 5 }, remove: { position: 'absolute', top: 7, right: 7, backgroundColor: colors.veil, borderRadius: radius.pill, width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
}));
