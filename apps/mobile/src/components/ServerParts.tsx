import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable } from './TvFocus';
import { colors, fonts, radius, themed } from '../theme';
import { MOBILE_QUALITIES, type MobileQuality } from '../lib/stream-choice';
import { meterFill } from '../lib/storage-meter';
import { formatBytes } from '../../../../packages/core/client/media-text.js';
import { canForget, type SavedServer } from '../lib/server-history';
import { Icon, IconButton, styles as t } from './Matro';

/** MobileServer artboard: how much of this phone's space saved titles take. Read-only. */
export function StorageMeter({ saved, free }: { saved: number; free: number }) {
  const savedSize = formatBytes(saved) || '0 B', freeSize = formatBytes(free);
  return <View accessible accessibilityLabel={`Saved titles use ${savedSize}. ${freeSize} free on this phone.`} style={{ gap: 6 }}>
    <View style={s.track}><View style={[s.fill, { width: `${Math.round(meterFill(saved, free) * 100)}%` }]} /></View>
    <View style={[t.row, { justifyContent: 'space-between', flexWrap: 'wrap' }]}><Text style={t.dim}>{savedSize} saved on this phone</Text><Text style={t.dim}>{freeSize} free</Text></View>
  </View>;
}

/** Four pill segments, one selected. */
export function QualityPicker({ value, onPick }: { value: MobileQuality; onPick: (id: MobileQuality) => void }) {
  return <View accessibilityRole="radiogroup" accessibilityLabel="Quality on mobile data" style={s.seg}>
    {MOBILE_QUALITIES.map(q => <Pressable key={q.id} accessibilityRole="radio" accessibilityState={{ checked: q.id === value }} hitSlop={{ top: 3, bottom: 3 }} onPress={() => onPick(q.id)} style={[s.segItem, q.id === value && { backgroundColor: colors.chipSelected }]}>
      <Text style={[s.segLabel, q.id === value && { color: colors.onChipSelected }]}>{q.label}</Text>
    </Pressable>)}
  </View>;
}

/** The saved servers: tap one to switch to it, the close button forgets it. The open server stays until another is linked. */
export function SavedServers({ servers, switching, onSwitch, onForget }: { servers: SavedServer[]; switching: string | null; onSwitch: (server: SavedServer) => void; onForget: (server: SavedServer) => void }) {
  const busy = switching !== null;
  return <View accessibilityRole="radiogroup" accessibilityLabel="Your servers" style={{ gap: 6 }}>
    {servers.map(server => {
      const connecting = switching === server.base;
      return <View key={server.base} style={[s.server, server.active && { backgroundColor: colors.fill }, connecting && { opacity: .6 }]}>
        <Pressable accessibilityRole="radio" accessibilityState={{ checked: server.active, disabled: busy, busy: connecting }} accessibilityLabel={`${server.name}, ${server.address}`} disabled={busy || server.active} onPress={() => onSwitch(server)} style={s.serverMain}>
          {connecting ? <ActivityIndicator size="small" color={colors.dim} style={s.spinner} />
            : <View style={[s.radio, server.active && { backgroundColor: colors.primary, borderColor: colors.primary }]}>{server.active && <Icon name="check" size={12} color={colors.onPrimary} />}</View>}
          <View style={{ flex: 1 }}><Text style={[t.text, { fontFamily: fonts.semibold, fontSize: 15 }]} numberOfLines={1}>{server.name}</Text><Text style={t.dim} numberOfLines={1}>{connecting ? 'Connecting…' : server.address}</Text></View>
        </Pressable>
        {canForget(server) && <IconButton name="close" size={44} label={`Forget ${server.name}`} disabled={busy} onPress={() => onForget(server)} />}
      </View>;
    })}
  </View>;
}

const s = themed(() => StyleSheet.create({
  track: { height: 6, borderRadius: radius.pill, backgroundColor: colors.track, overflow: 'hidden' }, fill: { height: '100%', borderRadius: radius.pill, backgroundColor: colors.primary },
  seg: { flexDirection: 'row', gap: 2, padding: 3, borderRadius: radius.pill, backgroundColor: colors.fill },
  segItem: { flex: 1, height: 38, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' }, segLabel: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
  server: { flexDirection: 'row', alignItems: 'center', borderRadius: 20, paddingRight: 4 },
  serverMain: { flex: 1, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14 },
  radio: { width: 18, height: 18, borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.dim, alignItems: 'center', justifyContent: 'center' },
  spinner: { width: 18, height: 18 },
}));
