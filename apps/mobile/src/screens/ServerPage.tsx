import { useEffect, useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Paths } from 'expo-file-system';
import { logout, request, type Item, type Library } from '../lib/server';
import { groupLibrary } from '../../../../packages/core/client/library';
import { savedBytes, savedTitles, watchOffline } from '../lib/offline';
import { loadMkvDirect, loadMobileQuality, loadServerHistory, removeServerFromHistory, saveMkvDirect, saveMobileQuality } from '../lib/storage';
import { mobileQualityPreference, type MobileQuality } from '../lib/stream-choice';
import { totalSavedBytes } from '../lib/storage-meter';
import { savedServers, type SavedServer } from '../lib/server-history';
import { exclusive } from '../lib/exclusive';
import { plural } from '../lib/text';
import { colors, fonts, radius, themed } from '../theme';
import { Chip, Icon, Pill, Row, SectionLabel, styles as t } from '../components/Matro';
import { QualityPicker, SavedServers, StorageMeter } from '../components/ServerParts';
import { SwitchRow } from '../player/sheetParts';

type Props = { base: string; data: Library; offline: boolean; layout: { top: number; bottom: number }; requests?: string; onGo: (tab: string) => void; onBrowseFolder: (path: string) => void; onRefresh: () => Promise<void> | void; onChangeServer: () => void; onSwitchServer: (base: string) => Promise<void>; notify: (text: string) => void };
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;

/** MobileServer artboard, built from what the app actually knows: the connection and its storage meter, the libraries, quality on mobile data, Play MKV directly, the saved servers, and the places admin and offline tools live.
 *  Not built: a QR link. */
export default function ServerPage({ base, data, offline, layout, requests, onGo, onBrowseFolder, onRefresh, onChangeServer, onSwitchServer, notify }: Props) {
  const [scanning, setScanning] = useState(false), [switching, setSwitching] = useState<string | null>(null), [once] = useState(exclusive);
  const [storage, setStorage] = useState({ saved: 0, free: 0 }), [quality, setQuality] = useState<MobileQuality>('auto'), [history, setHistory] = useState<string[]>([]), [mkv, setMkv] = useState(true);
  const { user } = data, admin = !offline && user.role === 'admin', host = base.replace(/^https?:\/\//, '');
  useEffect(() => {
    let run = 0;
    const refresh = () => {
      const current = ++run;
      void savedTitles(base, user).then(records => {
        const free = (() => { try { return Paths.availableDiskSpace; } catch { return 0; } })();
        if (current === run) setStorage({ saved: totalSavedBytes(records, savedBytes), free });
      }).catch(() => {});
    };
    refresh();
    const unsubscribe = watchOffline(refresh);
    return () => { run++; unsubscribe(); };
  }, [base, user.accountKey, user.id, user.username]);
  useEffect(() => { void loadMobileQuality().then(id => setQuality(mobileQualityPreference(id))); if (Platform.OS === 'android') void loadMkvDirect().then(setMkv); void loadServerHistory().then(setHistory); }, []);
  const pickQuality = (id: MobileQuality) => { setQuality(id); void saveMobileQuality(id); };
  const pickMkv = (on: boolean) => { setMkv(on); void saveMkvDirect(on); };
  const servers = savedServers(history, base);
  const count = (items: Item[]) => plural(groupLibrary(items).length, 'title');
  const libraries = admin && data.folders?.length ? data.folders.map(path => ({ key: path, name: folderName(path), path, count: count(data.items.filter(item => item.root === path)), open: () => onBrowseFolder(path) }))
    : (['show', 'movie'] as const).map(kind => ({ key: kind, name: { show: 'Shows', movie: 'Movies' }[kind], path: '', count: count(data.items.filter(item => item.kind === kind)), open: () => onGo(kind), total: data.items.filter(item => item.kind === kind).length })).filter(row => row.total);
  const scan = async () => {
    setScanning(true);
    try { await request(base, '/api/admin/rescan', { method: 'POST', body: {} }); await onRefresh(); notify('Scan finished.'); }
    catch { notify('Couldn’t scan the folders. Check the server and try again.'); }
    finally { setScanning(false); }
  };
  const switchTo = (server: SavedServer) => void once(async () => {
    setSwitching(server.base);
    try { await onSwitchServer(server.base); }
    catch { notify(`Couldn’t reach ${server.name}. Check that it is running and this phone can reach it.`); }
    finally { setSwitching(null); }
  });
  // Removes the saved address and signs out its bearer session. Titles saved on this phone belong to their server and account, not to this list.
  const forgetServer = (address: string) => {
    setHistory(list => list.filter(entry => entry !== address));
    void removeServerFromHistory(address);
    void logout(address).catch(() => {});
  };
  const forget = (server: SavedServer) => Alert.alert(`Forget ${server.name}?`, 'Matro removes it from your saved servers and signs out on this phone. Titles saved on this device stay here.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Forget', style: 'destructive', onPress: () => forgetServer(server.base) }], { cancelable: true });
  return <ScrollView contentContainerStyle={{ paddingTop: layout.top + 76, paddingBottom: layout.bottom + 120, paddingHorizontal: 18 }} showsVerticalScrollIndicator={false}>
    <Text accessibilityRole="header" style={t.heading}>Server</Text>
    <View style={s.card}>
      <View style={[t.row, { gap: 14 }]}>
        <View style={s.icon}><Icon name="network" size={24} /></View>
        <View style={{ flex: 1 }}><Text style={[t.text, { fontFamily: fonts.semibold, fontSize: 17 }]} numberOfLines={1}>{host}</Text><Text style={t.muted} numberOfLines={1}>{count(data.items)} · {data.user.username}</Text></View>
        <View style={s.status} accessible accessibilityLabel={offline ? 'Offline' : 'Online'}><View style={[s.dot, offline && { backgroundColor: colors.warn }]} /><Text style={[t.text, { fontFamily: fonts.semibold, fontSize: 12 }]}>{offline ? 'Offline' : 'Online'}</Text></View>
      </View>
      {storage.free > 0 && <StorageMeter saved={storage.saved} free={storage.free} />}
    </View>
    {offline && <Pill label="Reconnect" icon="refresh" onPress={() => void onRefresh()} style={{ marginTop: 12 }} />}
    <View style={[t.row, { justifyContent: 'space-between', marginTop: 24 }]}><Text accessibilityRole="header" style={t.sectionTitle}>Libraries</Text>{admin && <Chip small label={scanning ? 'Scanning…' : 'Scan now'} onPress={() => { if (!scanning) void scan(); }} />}</View>
    <View style={{ marginTop: 6 }}>{libraries.length ? libraries.map(row => <Row key={row.key} label={row.name} detail={row.path || undefined} onPress={row.open} chevron />) : <Text style={[t.muted, { marginTop: 8 }]}>Nothing in the library yet.</Text>}</View>
    <SectionLabel>On this server</SectionLabel>
    <Row icon="restart" label="Watch history" detail="What you played, and when" chevron onPress={() => onGo('history')} />
    {admin && <Row icon="folder" label="Folders" detail="Add or remove media folders" chevron onPress={() => onGo('folders')} />}
    {admin && <Row icon="arrows" label="Host downloads" detail="Find releases and add them to the server" chevron onPress={() => onGo('downloads')} />}
    {!offline && !!requests && <Row icon="requests" label={requests} chevron last onPress={() => onGo('movie-requests')} />}
    <Text accessibilityRole="header" style={[t.sectionTitle, { marginTop: 24 }]}>Streaming</Text>
    <Text style={[t.muted, { marginTop: 10, marginBottom: 8 }]}>Quality on mobile data</Text>
    <QualityPicker value={quality} onPick={pickQuality} />
    <Text style={[t.dim, { marginTop: 8, lineHeight: 18 }]}>Used when this phone is on mobile data or a metered network. On Wi-Fi, quality stays as you set it in the player.</Text>
    {Platform.OS === 'android' && <View style={{ marginTop: 16 }}><SwitchRow label="Play MKV directly" hint="Plays an MKV as stored when this phone can decode it, with no re-encoding. Otherwise, or if it fails, the server converts it. Mobile-data quality still applies." value={mkv} onChange={pickMkv} /></View>}
    <Text accessibilityRole="header" style={[t.sectionTitle, { marginTop: 24, marginBottom: 8 }]}>Your servers</Text>
    <SavedServers servers={servers} switching={switching} onSwitch={switchTo} onForget={forget} />
    <Pill label="Link a server" icon="plus" disabled={!!switching} onPress={onChangeServer} style={{ marginTop: 10 }} />
    <Text style={[t.dim, { marginTop: 20, lineHeight: 19 }]}>Matro is open source. Run the Matro server next to your media folders, then link this app to it.</Text>
  </ScrollView>;
}
const s = themed(() => StyleSheet.create({
  card: { marginTop: 18, padding: 18, gap: 16, borderRadius: radius.sheet, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.hairline },
  icon: { width: 52, height: 52, borderRadius: 18, backgroundColor: colors.chip, alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, height: 28, borderRadius: radius.pill, backgroundColor: colors.chip }, dot: { width: 7, height: 7, borderRadius: radius.pill, backgroundColor: colors.good },
}));
