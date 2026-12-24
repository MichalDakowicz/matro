import { useState, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { changePassword } from '../lib/admin';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, dock as dockSize, dockBottom } from '../theme';
import { Field } from '../ui';
import { Pill, styles as t } from '../components/Matro';
import { PageTitle } from '../components/SettingsParts';
import { BackRow } from '../components/BackRow';
import { AccountHost } from './AccountHost';
import { AccountPeople } from './AccountPeople';
import { AccountSubtitles } from './AccountSubtitles';
import type { MatroUser } from '../lib/server';
import { failure } from '../lib/network-errors';

type Layout = { top: number; bottom: number };
/** A page pushed from Settings: the back pill, the heading, then its content, all in one scroll. */
export function SettingsPage({ layout, title, sub, children }: { layout: Layout; title: string; sub?: string; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <ScrollView contentContainerStyle={{ paddingTop: layout.top + 16, paddingBottom: dockBottom(insets.bottom) + dockSize.height + 32, paddingHorizontal: 16 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
    <BackRow />
    <PageTitle>{title}</PageTitle>
    {sub ? <Text style={[t.muted, { marginTop: 8 }]}>{sub}</Text> : null}
    {children}
  </ScrollView>;
}

export function PasswordPage({ base, layout, onPasswordChanged, notify }: { base: string; layout: Layout; onPasswordChanged: () => Promise<void>; notify: (text: string) => void }) {
  const [current, setCurrent] = useState(''), [fresh, setFresh] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try { await changePassword(base, current, fresh); await onPasswordChanged(); setCurrent(''); setFresh(''); notify('Password changed. Other devices were signed out.'); }
    catch (e) { setError(failure(e, 'Couldn’t change the password.')); }
    finally { setBusy(false); }
  };
  return <SettingsPage layout={layout} title="Password" sub="Other devices are signed out when you change it.">
    <View style={{ gap: 10, maxWidth: 460, marginTop: 24 }}>
      <Field accessibilityLabel="Current password" placeholder="Current password" secureTextEntry autoCapitalize="none" autoComplete="current-password" value={current} onChangeText={setCurrent} />
      <Field accessibilityLabel="New password" placeholder="New password (8 or more characters)" secureTextEntry autoCapitalize="none" autoComplete="new-password" value={fresh} onChangeText={setFresh} />
      {error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text> : null}
      <Pill label={busy ? 'Changing…' : 'Change password'} disabled={busy || !current || fresh.length < 8} onPress={() => void save()} style={{ alignSelf: 'flex-start' }} />
    </View>
  </SettingsPage>;
}

export const SubtitlesPage = ({ base, user, layout, admin, notify }: { base: string; user: MatroUser; layout: Layout; admin: boolean; notify: (text: string) => void }) =>
  <SettingsPage layout={layout} title="Subtitles you added" sub="Rename or remove the subtitle files you added from the player."><AccountSubtitles bare base={base} user={user} admin={admin} notify={notify} /></SettingsPage>;

export const PeoplePage = ({ base, layout, accountId, host, findSubtitles, notify }: { base: string; layout: Layout; accountId: number; host: boolean; findSubtitles: boolean; notify: (text: string) => void }) =>
  <SettingsPage layout={layout} title="People and host">{host && <AccountHost base={base} accountId={accountId} findSubtitles={findSubtitles} />}<AccountPeople base={base} notify={notify} /></SettingsPage>;
