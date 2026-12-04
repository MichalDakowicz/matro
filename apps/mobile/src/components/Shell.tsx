import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Image, Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FocusPressable as Pressable } from './TvFocus';
import { scanMessage } from '../../../../packages/core/client/scan-status.js';
import { ThemeRow } from './ThemeRow';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { LANGUAGES, trackDefaults } from '../../../../packages/core/client/track-preferences.js';
import { languageName } from '../../../../packages/core/client/library';
import type { Library, TrackDefaults } from '../lib/server';
import { activeScheme, colors, dock as dockSize, dockBottom, fonts, radius, themed } from '../theme';
import { Brand, Icon, IconButton, Pill, Row, SectionLabel, Sheet, styles as t, type Glyph } from './Matro';
import { useReduceMotion } from './Motion';
import { Glass } from './Glass';

/** Top of every screen: a fade from the ground colour so headings scrolling up never collide with the corner buttons. */
export const TopFade = ({ extra = 0 }: { extra?: number }) => {
  const insets = useSafeAreaInsets();
  return <LinearGradient pointerEvents="none" colors={[colors.fade, colors.clear]} style={[s.fade, { top: 0, height: insets.top + 76 + extra }]} />;
};
export const BottomFade = () => {
  const insets = useSafeAreaInsets();
  return <LinearGradient pointerEvents="none" colors={[colors.clear, colors.fade]} style={[s.fade, { bottom: 0, height: dockBottom(insets.bottom) + dockSize.height + 42, zIndex: 25 }]} />;
};

/** A faint static film grain over the whole screen (the web's body::after). Static, so reduce-motion needs nothing. */
export const Grain = () => <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={s.grain}><Image source={require('../../assets/grain.png')} resizeMode="repeat" style={StyleSheet.absoluteFill} /></View>;

/** True while the soft keyboard is up, so the dock can get out of the way. */
export function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const subs = [Keyboard.addListener('keyboardDidShow', () => setOpen(true)), Keyboard.addListener('keyboardDidHide', () => setOpen(false))];
    return () => subs.forEach(sub => sub.remove());
  }, []);
  return open;
}

export function Corner({ username, canBack, onBack, onHome, onProfile }: { username?: string; canBack: boolean; onBack: () => void; onHome: () => void; onProfile: () => void }) {
  const insets = useSafeAreaInsets();
  // The top fade is drawn inside the screen's Backdrop (ViewerScreen), so the glass blurs it with the content.
  return <View pointerEvents="box-none" style={[s.corner, { top: insets.top + 12 }]}>
    {canBack
      ? <Glass style={s.glassButton}><Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" hitSlop={1} style={s.glassHit}><Icon name="back" /></Pressable></Glass>
      : <Pressable onPress={onHome} accessibilityRole="button" accessibilityLabel="Matro, back to the library" style={s.brand}><Brand /></Pressable>}
    <Glass style={s.glassButton}><Pressable onPress={onProfile} accessibilityRole="button" accessibilityLabel="Your profile" hitSlop={1} style={s.glassHit}><Text style={[t.text, { fontSize: 15, fontFamily: fonts.medium }]}>{(username || 'M').slice(0, 1).toUpperCase()}</Text></Pressable></Glass>
  </View>;
}

/** "Offline — showing saved titles · Reconnect", under the corner buttons while the server is unreachable. */
export function OfflinePill({ onReconnect }: { onReconnect: () => void }) {
  const insets = useSafeAreaInsets();
  return <View pointerEvents="box-none" style={[s.offline, { top: insets.top + 12 + 44 + 8 }]}>
    <Glass fill={colors.glassStrong} style={s.offlinePill} accessibilityLiveRegion="polite"><View style={s.offlineDot} /><Text style={[t.text, { fontSize: 13 }]} numberOfLines={1}>Offline · showing saved titles</Text>
      <Pressable onPress={onReconnect} accessibilityRole="button" accessibilityLabel="Reconnect to your server" hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }} style={s.reconnect}><Text style={[t.text, { fontSize: 13, fontFamily: fonts.semibold, color: colors.onChipSelected }]}>Reconnect</Text></Pressable></Glass>
  </View>;
}

export type DockTab = 'home' | 'search' | 'offline' | 'server';
const dockItems: { id: DockTab; label: string; icon: Glyph }[] = [{ id: 'home', label: 'Library', icon: 'movies' }, { id: 'search', label: 'Search', icon: 'search' }, { id: 'offline', label: 'Saved', icon: 'download' }, { id: 'server', label: 'Server', icon: 'network' }];
/** The four-item dock: Library, Search, Saved, Server. The active item shows its label; Saved carries a dot while downloads run or fail. Its bottom fade is drawn in the Backdrop. */
export function Dock({ active, onChange, saving, hidden }: { active: DockTab; onChange: (tab: DockTab) => void; saving: number; hidden?: boolean }) {
  const insets = useSafeAreaInsets();
  if (hidden) return null;
  return <View pointerEvents="box-none" style={[s.dockWrap, { bottom: dockBottom(insets.bottom) }]}>
    <Glass style={s.dock} fill={colors.dockFill} blurDp={20} accessibilityRole="tablist">{dockItems.map(item => {
      const on = active === item.id, count = item.id === 'offline' && saving ? `, ${saving} downloading or failed` : '';
      return <Pressable key={item.id} onPress={() => onChange(item.id)} accessibilityRole="tab" accessibilityLabel={item.label + count} accessibilityState={{ selected: on }} style={({ pressed }) => [s.dockItem, on && s.dockOn, pressed && { opacity: .65 }]}>
        <Icon name={item.icon} size={22} color={on ? colors.onPrimary : colors.soft} />
        {on && <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.7} style={s.dockLabel}>{item.label}</Text>}
        {!on && !!count && <View style={s.dockBadge} />}
      </Pressable>;
    })}</Glass>
  </View>;
}

export type Notice = { id: number; text: string; action?: { label: string; run: () => void } };
/** A toast that clears itself (about 4 s, 7 s when it carries an action). Newer notices replace older ones. */
export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null), timer = useRef<ReturnType<typeof setTimeout>>(undefined), next = useRef(0);
  const dismiss = useCallback(() => { clearTimeout(timer.current); setNotice(null); }, []);
  const show = useCallback((text: string, action?: Notice['action']) => {
    clearTimeout(timer.current); setNotice({ id: ++next.current, text, action });
    timer.current = setTimeout(() => setNotice(null), action ? 7000 : 4000);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { notice, show, dismiss };
}
export function Toast({ notice, bottom, onDismiss }: { notice: Notice | null; bottom: number; onDismiss: () => void }) {
  const reduce = useReduceMotion();
  if (!notice) return null;
  return <View pointerEvents="box-none" style={[s.toastWrap, { bottom }]}>
    <View key={notice.id} style={s.toast}><Pressable onPress={onDismiss} accessibilityLiveRegion="polite" accessibilityLabel={notice.text} style={({ pressed }) => [s.toastBody, pressed && !reduce && { opacity: .85 }]}>
      <Text style={s.toastText}>{notice.text}</Text>
      {notice.action && <Pressable onPress={() => { onDismiss(); notice.action!.run(); }} accessibilityRole="button" hitSlop={8} style={s.toastAction}><Text style={[s.toastText, { flex: 0, fontFamily: fonts.semibold }]}>{notice.action.label}</Text></Pressable>}
    </Pressable></View>
  </View>;
}

const modes = [['off', 'Off'], ['forced', 'Forced only'], ['always', 'Always']] as const;
// Where a title nothing was chosen for starts. Choices made for a show in the player still win.
function TrackDefaultsRows({ value, onChange }: { value: ReturnType<typeof trackDefaults>; onChange: (value: TrackDefaults) => void }) {
  const languages = (selected: string, pick: (code: string) => void, blank: string) => <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
    {[['', blank], ...LANGUAGES.map(code => [code, languageName(code)])].map(([code, label]) => <Pill key={code} compact primary={selected === code} selected={selected === code} label={label} onPress={() => pick(code)} />)}
  </ScrollView>;
  return <View style={{ gap: 8, marginBottom: 18 }}>
    <Text style={t.dim}>Dub and subtitles for new titles</Text>
    {languages(value.audio, audio => onChange({ ...value, audio }), 'Original audio')}
    <View style={[t.row, { gap: 8 }]}>{modes.map(([mode, label]) => <Pill key={mode} compact primary={value.subtitles === mode} selected={value.subtitles === mode} label={label} onPress={() => onChange({ ...value, subtitles: mode })} />)}</View>
    {value.subtitles === 'always' && languages(value.subtitleLanguage, subtitleLanguage => onChange({ ...value, subtitleLanguage }), 'Choose…')}
  </View>;
}
type AccountProps = { visible: boolean; onClose: () => void; data: Library | null; base: string; offline: boolean; requests?: string; onGo: (tab: string) => void; onRefresh: () => void; onAbout: () => void; onServer: () => void; onSignOut: () => void; onTrackDefaults: (value: TrackDefaults) => void; onDevices?: () => void };
/** Profile sheet in three groups: Library (where things are), Server (connection) and Account (about, sign out last). */
export function AccountSheet({ visible, onClose, data, base, offline, requests, onGo, onRefresh, onAbout, onServer, onSignOut, onTrackDefaults, onDevices }: AccountProps) {
  const go = (tab: string) => { onClose(); onGo(tab); };
  const confirm = (title: string, message: string, action: string, run: () => void) => Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: () => { onClose(); run(); } }], { cancelable: true });
  const admin = !offline && data?.user.role === 'admin';
  // Same count as the queue screen: titles still in the library and not yet watched.
  const upNext = data ? data.queue.filter(id => !data.progress[id]?.completed && data.items.some(item => item.id === id)).length : 0;
  return <Sheet visible={visible} onClose={onClose} title="Your profile">
    <Text style={[t.text, { fontSize: 20 }]}>{data?.user.username}</Text>
    <Text style={t.muted}>{offline ? 'Offline' : admin ? 'Head account' : 'Viewer'} · {base.replace(/^https?:\/\//, '')}</Text>
    <View style={[t.row, { marginTop: 18, gap: 36 }]}>
      <View><Text style={s.stat}>{data?.items.length || 0}</Text><Text style={t.dim}>{data?.items.length === 1 ? 'File' : 'Files'}</Text></View>
      <View><Text style={s.stat}>{Object.values(data?.progress || {}).filter(p => p.completed).length}</Text><Text style={t.dim}>Watched</Text></View>
    </View>
    {!offline && data?.scanStatus && <Text accessibilityLiveRegion="polite" style={[t.muted, { marginTop: 8 }]}>{scanMessage(data.scanStatus)}</Text>}
    {data && !offline && <TrackDefaultsRows value={trackDefaults(data.preferences)} onChange={onTrackDefaults} />}
    <SectionLabel>Library</SectionLabel>
    {data && <Row icon="queue" label="Queue" detail={upNext ? `${upNext} up next` : undefined} chevron onPress={() => go('queue')} />}
    {admin && <Row icon="folder" label="Folders" chevron onPress={() => go('folders')} />}
    {admin && <Row icon="arrows" label="Downloads" detail="Find releases and add them to the server" chevron onPress={() => go('downloads')} />}
    {!offline && !!requests && <Row icon="requests" label={requests} chevron onPress={() => go('movie-requests')} />}
    <SectionLabel>Server</SectionLabel>
    {onDevices && <Row icon="network" label="Connected devices" chevron onPress={() => { onClose(); onDevices(); }} />}
    <Row icon="refresh" label={offline ? 'Reconnect' : 'Refresh library'} onPress={() => { onClose(); onRefresh(); }} />
    <Row icon="network" label="Change server" detail={base.replace(/^https?:\/\//, '')} onPress={() => confirm('Change server?', 'Matro forgets this server address and asks for a new one. Titles saved on this device stay here.', 'Change server', onServer)} />
    <SectionLabel>Account</SectionLabel>
    <View style={{ marginVertical: 10 }}><ThemeRow /></View>
    {!offline && <Row icon="check" label={admin ? 'Password, people and invites' : 'Change password'} chevron onPress={() => go('account')} />}
    <Row icon="file" label="About Matro" onPress={() => { onClose(); onAbout(); }} />
    <Row icon="close" label="Sign out" destructive last onPress={() => confirm('Sign out?', 'You will need your password to sign back in. Titles saved on this device stay here.', 'Sign out', onSignOut)} />
  </Sheet>;
}

/** What the old Help dialog said, as a normal sheet. */
export const AboutSheet = ({ visible, onClose, files }: { visible: boolean; onClose: () => void; files: number }) =>
  <Sheet visible={visible} onClose={onClose} title="About Matro">
    <Text style={[t.text, { lineHeight: 22 }]}>{files} {files === 1 ? 'file' : 'files'} in your library.</Text>
    <Text style={[t.muted, { marginTop: 12 }]}>Movies are prepared on your Matro server and played natively on this device.</Text>
    <Text style={[t.muted, { marginTop: 12 }]}>Metadata and artwork come from TMDB.</Text>
  </Sheet>;

const s = themed(() => StyleSheet.create({
  fade: { position: 'absolute', left: 0, right: 0, zIndex: 15 },
  // The web's body::after strength per theme.
  grain: { ...StyleSheet.absoluteFill, opacity: activeScheme() === 'light' ? .05 : .09, mixBlendMode: activeScheme() === 'light' ? 'multiply' : 'normal', zIndex: 55, elevation: 26 },
  corner: { position: 'absolute', left: 14, right: 14, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 20 },
  glassButton: { width: 44, height: 44, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.hairlineStrong, backgroundColor: colors.glass, alignItems: 'center', justifyContent: 'center' },
  glassHit: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  brand: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  offline: { position: 'absolute', left: 14, right: 14, alignItems: 'center', zIndex: 20 },
  offlinePill: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 5, height: 40, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.hairlineStrong, backgroundColor: colors.glassStrong, maxWidth: '100%' },
  offlineDot: { width: 7, height: 7, borderRadius: radius.pill, backgroundColor: colors.warn },
  reconnect: { height: 30, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: colors.chipSelected, justifyContent: 'center' },
  dockWrap: { position: 'absolute', left: dockSize.side, right: dockSize.side, alignItems: 'center', zIndex: 30 },
  dock: { width: '100%', maxWidth: 420, height: dockSize.height, padding: 6, borderRadius: radius.pill, borderWidth: activeScheme() === 'light' ? 1 : 0, borderColor: colors.dockLine, backgroundColor: colors.dockSolid, flexDirection: 'row', gap: 4, elevation: 12, boxShadow: colors.dockShadow },
  dockItem: { flex: 1, height: dockSize.item, paddingHorizontal: 2, borderRadius: radius.pill, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 5 },
  dockOn: { backgroundColor: colors.primary },
  dockLabel: { flexShrink: 1, color: colors.onPrimary, fontFamily: fonts.semibold, fontSize: 13 },
  dockBadge: { position: 'absolute', top: 11, right: '28%', width: 7, height: 7, borderRadius: radius.pill, backgroundColor: colors.text },
  toastWrap: { position: 'absolute', left: 18, right: 18, alignItems: 'center', zIndex: 60, elevation: 30 },
  toast: { width: '100%', maxWidth: 420, borderRadius: radius.panel, backgroundColor: colors.primary, boxShadow: colors.toastShadow },
  toastBody: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, paddingHorizontal: 20, minHeight: 44 },
  toastText: { flex: 1, color: colors.onPrimary, fontFamily: fonts.regular, fontSize: 13, lineHeight: 18 },
  toastAction: { minHeight: 36, paddingHorizontal: 10, marginVertical: -9, marginRight: -10, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.onPrimaryWash },
  stat: { color: colors.text, fontFamily: fonts.medium, fontSize: 28, letterSpacing: -1 },
}));
