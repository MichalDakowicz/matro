import { Text, View } from 'react-native';
import { FocusPressable as Pressable } from '../components/TvFocus';
import { Icon, styles as t } from '../components/Matro';
import { languageName } from '../../../../packages/core/client/library';
import type { Track } from '../lib/server';
import { colors, fonts } from '../theme';
import { chrome } from './playerTheme';
import { trackName } from './playerView';

export function TrackRow({ track, position, selected, subtitle = false, onPress }: { track: Track; position: number; selected: boolean; subtitle?: boolean; onPress: () => void }) {
  const name = trackName(track.language, position, languageName);
  const disabled = subtitle && track.text === false && !track.bitmap;
  const type = track.sidecar ? 'File next to video' : track.bitmap ? 'Bitmap' : disabled ? 'Unsupported format' : 'Text';
  const channels = track.channels ? `${track.channels} ${track.channels === 1 ? 'channel' : 'channels'}` : '';
  const detail = [track.codec?.toUpperCase(), subtitle ? type : channels].filter(Boolean).join(' · ');
  return <Pressable disabled={disabled} onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled }}
    style={{ minHeight: 52, borderRadius: 9, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 4, backgroundColor: selected ? chrome.fill : 'transparent' }}>
    <View style={{ flex: 1 }}>
      <Text style={[t.text, { fontFamily: fonts.medium }]}>{name}</Text>
      {track.title && track.title.trim().toLowerCase() !== name.toLowerCase() ? <Text style={[t.dim, { marginTop: 3 }]}>{track.title}</Text> : null}
      {detail || track.default ? <Text style={[t.dim, { fontSize: 11, marginTop: 4 }]}>{detail}{track.default && <>
        {detail ? ' · ' : ''}<Text style={{ color: colors.text, fontFamily: fonts.medium }}>Default</Text>
      </>}</Text> : null}
    </View>
    {selected && <Icon name="check" size={18} />}
  </Pressable>;
}
