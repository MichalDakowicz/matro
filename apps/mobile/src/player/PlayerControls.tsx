import { StyleSheet, Text, View } from 'react-native';
import { IconButton, SkipIcon } from '../components/Matro';
import { isAndroidTv } from '../components/TvFocus';
import { colors, fonts, themed } from '../theme';
import { chrome } from './playerTheme';
import { DOUBLE_TAP_SECONDS } from './playerTools';

/** Previous, back 5 s, play, forward 5 s, next, centred over the picture on a glass pill so bright video cannot wash them out. Skip matches double-tap. */
export function Transport({ playing, hasPrevious, hasNext, landscape, onPrevious, onNext, onSkip, onToggle }: { playing: boolean; hasPrevious: boolean; hasNext: boolean; landscape: boolean; onPrevious: () => void; onNext: () => void; onSkip: (seconds: number) => void; onToggle: () => void }) {
  const side = landscape ? 44 : 48;
  return <View pointerEvents="box-none" style={s.transport}>
    <IconButton name="prev" label="Previous episode" disabled={!hasPrevious} size={side} onPress={onPrevious} />
    <IconButton label={`Back ${DOUBLE_TAP_SECONDS} seconds`} size={side} onPress={() => onSkip(-DOUBLE_TAP_SECONDS)}><SkipIcon back seconds={DOUBLE_TAP_SECONDS} /></IconButton>
    <IconButton name={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} size={landscape ? 56 : 64} preferredFocus={isAndroidTv} onPress={onToggle} />
    <IconButton label={`Forward ${DOUBLE_TAP_SECONDS} seconds`} size={side} onPress={() => onSkip(DOUBLE_TAP_SECONDS)}><SkipIcon seconds={DOUBLE_TAP_SECONDS} /></IconButton>
    <IconButton name="next" label="Next episode" disabled={!hasNext} size={side} onPress={onNext} />
  </View>;
}

/** The bottom row: audio and subtitles, volume (with the boosted level beside it), Up next (shows only), picture-in-picture
 * and fullscreen, which turns into a minimise icon in landscape. Playback settings live in the top bar, as on the web player. */
export function UtilityRow({ panel, landscape, showUpNext, boost, muted, onPanel, onFullscreen, onPiP, pipDisabled }: { panel: string | null; landscape: boolean; showUpNext?: boolean; boost: string; muted: boolean; onPanel: (panel: 'tracks' | 'volume' | 'upNext') => void; onFullscreen?: () => void; onPiP?: () => void; pipDisabled?: boolean }) {
  return <View style={[s.utilities, landscape && { justifyContent: 'flex-end', gap: 12 }]}>
    <IconButton name="tracks" label="Audio and subtitles" active={panel?.startsWith('tracks')} onPress={() => onPanel('tracks')} />
    <View style={s.volume}>
      <IconButton name={muted ? 'mute' : 'volume'} label={`Volume${muted ? ', muted' : boost ? `, boosted to ${boost}` : ''}`} active={panel === 'volume'} onPress={() => onPanel('volume')} />
      {boost ? <Text style={s.boost}>{boost}</Text> : null}
    </View>
    {showUpNext && <IconButton name="queue" label="Up next" active={panel === 'upNext'} onPress={() => onPanel('upNext')} />}
    {onPiP && <IconButton name="pictureInPicture" label="Picture-in-picture" disabled={pipDisabled} onPress={onPiP} />}
    {onFullscreen && <IconButton name={landscape ? 'exitFullscreen' : 'fullscreen'} label={landscape ? 'Exit fullscreen' : 'Fullscreen'} onPress={onFullscreen} />}
  </View>;
}

const s = themed(() => StyleSheet.create({
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 6, borderRadius: 999, backgroundColor: chrome.glass, borderWidth: 1, borderColor: chrome.glassLine },
  utilities: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  volume: { flexDirection: 'row', alignItems: 'center' },
  boost: { marginLeft: -4, paddingRight: 4, fontFamily: fonts.mono, fontSize: 11.5, color: colors.text },
}));
