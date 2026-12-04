import { Alert, ScrollView, Text, View } from 'react-native';
import { LANGUAGES, trackDefaults } from '../../../../packages/core/client/track-preferences.js';
import { languageName } from '../../../../packages/core/client/library';
import { scanMessage } from '../../../../packages/core/client/scan-status.js';
import type { Library, TrackDefaults } from '../lib/server';
import { scanErrors } from '../lib/rescan';
import { profileStats } from '../lib/profile-stats';
import { useUpdatePreference } from '../lib/useUpdateCheck';
import app from '../../app.json';
import { fonts } from '../theme';
import { ACCOUNT_COPY } from '../../../../packages/core/client/offline-copy.js';

import { SwitchRow } from '../player/sheetParts';
import { Pill, Row, SectionLabel, Sheet, styles as t } from './Matro';
import { ThemeRow } from './ThemeRow';

const modes = [['off', 'Off'], ['forced', 'Forced only'], ['always', 'Always']] as const;
// Where a title nothing was chosen for starts. Choices made for a show in the player still win.
function TrackDefaultsRows({ value, onChange, disabled }: { disabled: boolean; value: ReturnType<typeof trackDefaults>; onChange: (value: TrackDefaults) => void }) {
  const languages = (selected: string, pick: (code: string) => void, blank: string) => <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
    {[['', blank], ...LANGUAGES.map(code => [code, languageName(code)])].map(([code, label]) => <Pill key={code} compact disabled={disabled} primary={selected === code} selected={selected === code} label={label} onPress={() => pick(code)} />)}
  </ScrollView>;
  return <View style={{ gap: 8, marginBottom: 18 }}>
    <Text style={t.dim}>Dub and subtitles for new titles</Text>
    <Text style={t.muted}>Audio</Text>
    {languages(value.audio, audio => onChange({ ...value, audio }), 'Original audio')}
    <Text style={t.muted}>Subtitles</Text>
    <View style={[t.row, { gap: 8 }]}>{modes.map(([mode, label]) => <Pill key={mode} compact disabled={disabled} primary={value.subtitles === mode} selected={value.subtitles === mode} label={label} onPress={() => onChange({ ...value, subtitles: mode })} />)}</View>
    {value.subtitles === 'always' && languages(value.subtitleLanguage, subtitleLanguage => onChange({ ...value, subtitleLanguage }), 'Choose…')}
  </View>;
}
type AccountProps = { visible: boolean; onClose: () => void; data: Library | null; base: string; offline: boolean; requests?: string; onGo: (tab: string) => void; onRefresh: () => void; onAbout: () => void; onServer: () => void; onSignOut: () => void; onTrackDefaults: (value: TrackDefaults) => void; onDevices?: () => void; busy: boolean; onForget: () => void; onSpoilers: (value: boolean) => void };
/** Profile sheet in three groups: Library (where things are), Server (connection) and Account (about, sign out last). */
export function AccountSheet({ visible, onClose, data, base, offline, requests, onGo, onRefresh, onAbout, onServer, onSignOut, onTrackDefaults, onDevices, busy, onForget, onSpoilers }: AccountProps) {
  const go = (tab: string) => { onClose(); onGo(tab); };
  const confirm = (title: string, message: string, action: string, run: () => void) => Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: action, style: 'destructive', onPress: () => { onClose(); run(); } }], { cancelable: true });
  const admin = !offline && data?.user.role === 'admin';
  // Same count as the queue screen: titles still in the library and not yet watched.
  const upNext = data ? data.queue.filter(id => !data.progress[id]?.completed && data.items.some(item => item.id === id)).length : 0;
  const { watched, inProgress, library, remembered } = profileStats(data);
  const stats = [['Watched', watched], ['In progress', inProgress], ['In the library', library], ['Remembered dub / subtitle choices', remembered]] as const;
  return <Sheet visible={visible} onClose={onClose} title="Your profile">
    <Text style={[t.text, { fontSize: 20 }]} numberOfLines={2}>{data?.user.username}</Text>
    <Text style={t.muted}>{offline ? 'Offline' : admin ? 'Head account' : 'Viewer'} · {base.replace(/^https?:\/\//, '')}</Text>
    <View style={{ marginVertical: 18, flexDirection: 'row', flexWrap: 'wrap', rowGap: 12 }}>
      {stats.map(([label, count]) => <View key={label} style={{ width: '50%', paddingRight: 12 }}>
        <Text style={[t.text, { fontSize: 28, letterSpacing: -1 }]}>{count}</Text>
        <Text style={t.dim}>{label}</Text>
      </View>)}
    </View>
    <Pill label="Forget them" compact disabled={offline || busy || !remembered} style={{ alignSelf: 'flex-start' }}
      onPress={() => Alert.alert('Forget remembered choices?', 'Forget the dub and subtitle choices Matro remembered for each show and film?', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Forget them', style: 'destructive', onPress: onForget },
      ], { cancelable: true })} />
    {!offline && data?.scanStatus && <>
      <SectionLabel>Library scan</SectionLabel>
      <Text accessibilityLiveRegion="polite" style={t.muted}>{scanMessage(data.scanStatus)}</Text>
      {scanErrors(data.scanStatus).map(line => <Text key={line} style={t.dim}>{line}</Text>)}
    </>}
    {data && !offline && <View style={{ marginTop: 18 }}><TrackDefaultsRows disabled={busy} value={trackDefaults(data.preferences)} onChange={onTrackDefaults} /></View>}
    <SwitchRow label="Hide episode spoilers" value={data?.preferences.spoilerSafe === true} disabled={offline || busy || !data} onChange={onSpoilers} />
    <SectionLabel>Library</SectionLabel>
    {data && <Row icon="queue" label="Queue" detail={upNext ? `${upNext} to go` : undefined} chevron onPress={() => go('queue')} />}
    {admin && <Row icon="folder" label="Folders" chevron onPress={() => go('folders')} />}
    {admin && <Row icon="arrows" label="Downloads" detail="Find releases and add them to the server" chevron onPress={() => go('downloads')} />}
    {!offline && !!requests && <Row icon="requests" label={requests} chevron onPress={() => go('movie-requests')} />}
    <SectionLabel>Server</SectionLabel>
    {onDevices && <Row icon="network" label="Connected devices" chevron onPress={() => { onClose(); onDevices(); }} />}
    <Row icon="refresh" label={offline ? 'Reconnect' : 'Refresh library'} onPress={() => { onClose(); onRefresh(); }} />
    <Row icon="network" label="Change server" detail={base.replace(/^https?:\/\//, '')} onPress={() => confirm('Change server?', 'Matro forgets this server address and asks for a new one. Titles saved on this device stay here.', 'Change server', onServer)} />
    <SectionLabel>Account</SectionLabel>
    <View style={{ marginVertical: 10 }}><ThemeRow /></View>
    {!offline && <Row icon="check" label="Account" detail={admin ? "Password, subtitles, people and activity" : "Password and subtitles you added"} chevron onPress={() => go('account')} />}
    <Row icon="file" label="About Matro" onPress={() => { onClose(); onAbout(); }} />
    <Row icon="close" label={ACCOUNT_COPY.signOut} destructive last onPress={() => confirm(ACCOUNT_COPY.signOutTitle, ACCOUNT_COPY.signOutBody, ACCOUNT_COPY.signOut, onSignOut)} />
  </Sheet>;
}

/** What the old Help dialog said, as a normal sheet. */
export const AboutSheet = ({ visible, onClose, files, metadata }: { visible: boolean; onClose: () => void; files: number; metadata?: boolean }) => {
  const updates = useUpdatePreference();
  return <Sheet visible={visible} onClose={onClose} title="About Matro">
    <Text style={[t.text, { lineHeight: 22 }]}>{files} {files === 1 ? 'file' : 'files'} in your library.</Text>
    <Text style={[t.muted, { marginTop: 12 }]}>Movies are prepared on your Matro server and played natively on this device.</Text>
    <Text style={[t.muted, { marginVertical: 12, fontFamily: fonts.mono }]}>Matro {app.expo.version}</Text>
    {metadata && <Text style={[t.muted, { marginBottom: 12 }]}>Metadata and artwork from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</Text>}
    <SwitchRow label="Check for updates" value={updates.enabled} disabled={updates.busy} onChange={updates.setEnabled} />
  </Sheet>;
};

