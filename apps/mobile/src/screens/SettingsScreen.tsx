import { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { trackDefaults } from '../../../../packages/core/client/track-preferences.js';
import { NEAR_END_CHOICES, nearEndMinutes } from '../../../../packages/core/client/watch-progress.js';
import { scanMessage } from '../../../../packages/core/client/scan-status.js';
import { ACCOUNT_COPY } from '../../../../packages/core/client/offline-copy.js';
import { legacyServer, type Library, type MnemoStatus, type TrackDefaults } from '../lib/server';
import { profileStats } from '../lib/profile-stats';
import { filterSettings } from '../lib/settings-search';
import { plural } from '../lib/text';
import { useUpdatePreference } from '../lib/useUpdateCheck';
import app from '../../../../package.json';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, dock as dockSize, dockBottom, fonts, radius, themed } from '../theme';
import { Pill, styles as t } from '../components/Matro';
import { scanErrors } from '../lib/rescan';
import { MnemoLinkPanel } from '../components/MnemoLinkPanel';
import { MotionChoiceControl, Segmented, ThemeChoiceControl } from '../components/ThemeRow';
import { TrackDefaultsRows } from '../components/TrackDefaults';
import { Avatar, Empty, PageTitle, SearchField, SettingsSection, Toggle, type Row, type Section } from '../components/SettingsParts';

type Props = { base: string; data: Library; offline: boolean; admin: boolean; layout: { top: number; bottom: number }; requests?: string; busy: boolean; focused: boolean;
  onGo: (tab: string) => void; onRefresh: () => void; onSignOut: () => void; onDevices?: () => void; onMnemo: (status: MnemoStatus) => void; notify: (text: string) => void;
  onTrackDefaults: (value: TrackDefaults) => void; onSpoilers: (value: boolean) => void; onNearEnd: (value: number) => void; onForget: () => void };

/** The settings page, laid out like the web's: who you are (with Activity, Mnemo, Password and sign out), then Playback, Appearance, Library, People and host and About. */
export default function SettingsScreen({ base, data, offline, admin, layout, requests, busy, focused, onGo, onRefresh, onSignOut, onDevices, onMnemo, notify, onTrackDefaults, onSpoilers, onNearEnd, onForget }: Props) {
  const [query, setQuery] = useState('');
  const insets = useSafeAreaInsets();
  const updates = useUpdatePreference();
  const { user } = data, host = base.replace(/^https?:\/\//, ''), legacy = legacyServer(data);
  const { watched, inProgress, library, remembered } = profileStats(data);
  const link = (id: string, label: string, hint: string, tab: string, terms?: string[]): Row => ({ id, label, hint, terms, kind: 'link', onPress: () => onGo(tab) });
  const confirmForget = () => Alert.alert('Forget remembered choices?', 'Forget the dub and subtitle choices Matro remembered for each show and film?', [{ text: 'Cancel', style: 'cancel' }, { text: 'Forget them', style: 'destructive', onPress: onForget }], { cancelable: true });
  const confirmSignOut = () => Alert.alert(ACCOUNT_COPY.signOutTitle, ACCOUNT_COPY.signOutBody, [{ text: 'Cancel', style: 'cancel' }, { text: ACCOUNT_COPY.signOut, style: 'destructive', onPress: onSignOut }], { cancelable: true });

  const sections = useMemo<Section[]>(() => {
    const stats = [[watched, 'Watched'], [inProgress, 'In progress'], [library, 'In the library'], [remembered, 'Remembered dub / subtitle choices']] as const;
    const who = user.role === 'admin' ? 'Head account · looks after the library and everyone on it' : offline ? 'Offline · showing titles saved on this device' : 'Viewer · watches and adds subtitles';
    const you: Row[] = [
      { id: 'who', label: user.username, hint: who, kind: 'own', node: <View style={s.who}>
        <Avatar name={user.username} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text numberOfLines={2} style={s.name}>{user.username}</Text>
          <Text style={s.whoHint}>{who}</Text>
        </View>
      </View> },
      offline ? { id: 'reconnect', label: 'Reconnect', hint: 'Go back online to see the whole library and keep your progress in step.', control: <Pill compact label="Reconnect" icon="refresh" onPress={onRefresh} /> }
        : { id: 'activity', label: 'Activity', kind: 'block', control: <View style={s.stats}>{stats.map(([count, label]) => <View key={label} style={s.stat}><Text style={s.count}>{count}</Text><Text style={s.statLabel}>{label}</Text></View>)}</View> },
      ...(!offline && data.mnemo?.enabled ? [{ id: 'mnemo', label: 'Mnemo', kind: 'block' as const, control: <MnemoLinkPanel focused={focused} base={base} accountId={user.id} status={data.mnemo} onStatus={onMnemo} notify={notify} /> }] : []),
      ...(!offline ? [link('password', 'Password', 'Other devices are signed out when you change it.', 'password', ['Current password', 'New password', 'Change password'])] : []),
      link('server', 'Server', host, 'server', ['Connection', 'Storage', 'Libraries', 'Scan now', 'Your servers', 'Link a server', 'Change server', 'Quality on mobile data', 'Play MKV directly']),
      { id: 'signout', label: ACCOUNT_COPY.signOut, hint: 'Titles saved on this device stay here.', kind: 'own', warn: true, control: <Pill compact label={ACCOUNT_COPY.signOut} onPress={confirmSignOut} /> },
    ];
    const playback: Row[] = [
      { id: 'motion', label: 'Poster motion', hint: 'Posters lift and tilt as you press them. System follows Android’s animation setting.', kind: 'block', terms: ['System', 'On', 'Off', 'Reduce motion'], control: <MotionChoiceControl /> },
      ...(offline ? [] : [
        { id: 'defaults', label: 'Dub and subtitles for new titles', hint: 'Where a show or film you have not chosen for starts. Choices made per title still win.', kind: 'block' as const, terms: ['Audio', 'Subtitles', 'Original audio', 'Forced only', 'Always'],
          control: <TrackDefaultsRows disabled={busy} value={trackDefaults(data.preferences)} onChange={onTrackDefaults} /> },
        { id: 'spoilers', label: 'Hide episode spoilers', hint: 'Keeps the names and stills of episodes you have not watched out of sight.', control: <Toggle label="Hide episode spoilers" value={data.preferences.spoilerSafe === true} disabled={busy} onChange={onSpoilers} /> },
        { id: 'near-end', label: 'Count as watched near the end', hint: 'Stopping in the last few minutes marks it watched.', kind: 'block' as const, terms: ['Off', 'Last 2 min', 'Last 5 min', 'Last 10 min'],
          control: <Segmented scroll label="Count as watched near the end" disabled={busy} value={String(nearEndMinutes(data.preferences))} onChange={value => onNearEnd(Number(value))}
            options={NEAR_END_CHOICES.map((minutes): [string, string] => [String(minutes), minutes ? `Last ${minutes} min` : 'Off'])} /> },
        { id: 'remembered', label: 'Remembered dub and subtitles', hint: remembered ? `${plural(remembered, 'title')} remembered.` : 'Nothing remembered yet.', control: <Pill compact label="Forget them" disabled={busy || !remembered} onPress={confirmForget} /> },
        ...(!legacy ? [link('subtitles', 'Subtitles you added', 'Rename or remove the subtitle files you added from the player.', 'subtitles', ['Edit subtitle label', 'Delete'])] : []),
        ...(onDevices ? [{ id: 'devices', label: 'Connected devices', hint: 'Play on another screen, or pick up where it left off.', control: <Pill compact label="Connected devices" onPress={() => onDevices()} /> }] : []),
      ]),
    ];
    const appearance: Row[] = [{ id: 'theme', label: 'Theme', hint: 'Follows your system unless you pick one here.', kind: 'block', terms: ['System', 'Light', 'Dark'], control: <ThemeChoiceControl /> }];
    const errors = data.scanStatus ? scanErrors(data.scanStatus) : [];
    const libraryRows: Row[] = [
      ...(!offline && data.scanStatus ? [{ id: 'scan', label: 'Scan status', kind: 'block' as const, control: <View style={{ gap: 6 }}><Text style={s.status}>{scanMessage(data.scanStatus)}</Text>{errors.map(line => <Text key={line} style={s.status}>{line}</Text>)}</View>, terms: [scanMessage(data.scanStatus), ...errors] }] : []),
      ...(!offline ? [{ id: 'refresh', label: 'Refresh library', hint: 'Read the library from the server again.', control: <Pill compact label="Refresh library" icon="refresh" onPress={onRefresh} /> }] : []),
      link('history', 'Watch history', 'What you played, and when', 'history'),
      ...(admin ? [link('folders', 'Folders', `${plural(data.folders?.length || 0, 'source')} · ${plural(data.items.length, 'item')}`, 'folders', ['Add folder', 'Rescan folders'])] : []),
      ...(!offline && requests ? [link('requests', requests, admin ? 'See what viewers asked for.' : 'Ask for something that is not in the library yet.', 'movie-requests')] : []),
    ];
    const hostRows: Row[] = admin ? [
      link('downloads', 'Download to the server', 'Find films and series, add magnet links and watch transfers.', 'downloads', ['Download settings', 'qBittorrent', 'Add a magnet', 'Movies', 'Series', 'Anime']),
      ...(!offline ? [link('people', 'People and invites', 'Accounts, password resets and one-time invite codes.', 'people', ['Now playing', 'OpenSubtitles', 'Invites', 'Create invite code', 'Reset password', 'Revoke', 'Remove'])] : []),
    ] : [];
    const about: Row[] = [
      { id: 'updates', label: 'Check for updates', hint: 'Look for a newer version of Matro.', control: <Toggle label="Check for updates" value={updates.enabled} disabled={updates.busy} onChange={updates.setEnabled} /> },
      { id: 'version', label: 'Version', hint: `${plural(data.items.length, 'file')} in your library`, control: <Text style={t.mono}>Matro {app.version}</Text> },
      ...(data.metadataEnabled ? [{ id: 'tmdb', label: 'Metadata and artwork', hint: 'From TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.' }] : []),
    ];
    const all: Section[] = [{ id: 'you', label: 'You', rows: you }, { id: 'playback', label: 'Playback', rows: playback }, { id: 'appearance', label: 'Appearance', rows: appearance }, { id: 'library', label: 'Library', rows: libraryRows },
      { id: 'host', label: 'People and host', rows: hostRows }, { id: 'about', label: 'About', rows: about }];
    return all.filter(section => section.rows.length);
  }, [data, offline, admin, legacy, requests, busy, focused, updates.enabled, updates.busy, base]);
  const shown = filterSettings(sections, query);
  return <ScrollView contentContainerStyle={{ paddingTop: layout.top + 16, paddingBottom: dockBottom(insets.bottom) + dockSize.height + 32, paddingHorizontal: 16 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
    <PageTitle>Settings</PageTitle>
    <SearchField value={query} onChange={setQuery} />
    {query.trim() && !shown.length ? <Empty query={query} /> : shown.map((section, index) => <SettingsSection key={section.id} section={section} query={query} first={index === 0} />)}
  </ScrollView>;
}

const s = themed(() => StyleSheet.create({
  who: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingTop: 8 },
  name: { color: colors.text, fontFamily: fonts.regular, fontSize: 30, lineHeight: 34, letterSpacing: -1.35 },
  whoHint: { color: colors.dim, fontFamily: fonts.regular, fontSize: 13, lineHeight: 19.5 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 12 }, stat: { width: '50%', paddingRight: 12 },
  count: { color: colors.text, fontFamily: fonts.regular, fontSize: 30, lineHeight: 32, letterSpacing: -1.35 },
  statLabel: { color: colors.dim, fontFamily: fonts.regular, fontSize: 13, lineHeight: 18 },
  status: { color: colors.muted, fontFamily: fonts.regular, fontSize: 13, lineHeight: 19.5 },
}));