import { useState, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { changePassword } from '../lib/admin';
import { colors } from '../theme';
import { Field } from '../ui';
import { Pill, styles as t } from '../components/Matro';
import { BackRow } from '../components/BackRow';
import { AccountHost } from './AccountHost';
import { AccountPeople } from './AccountPeople';
import { AccountSubtitles } from './AccountSubtitles';
import { failure } from '../lib/network-errors';

type Layout = { top: number; bottom: number };
/** A page pushed from Profile: the back pill, the heading, then its content, all in one scroll. */
export function ProfilePage({ layout, title, sub, children }: { layout: Layout; title: string; sub?: string; children: ReactNode }) {
  return <ScrollView contentContainerStyle={{ paddingTop: layout.top + 16, paddingBottom: layout.bottom + 120, paddingHorizontal: 18 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
    <BackRow />
    <Text accessibilityRole="header" style={t.heading}>{title}</Text>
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
  return <ProfilePage layout={layout} title="Password" sub="Other devices are signed out when you change it.">
    <View style={{ gap: 10, maxWidth: 460, marginTop: 24 }}>
      <Field accessibilityLabel="Current password" placeholder="Current password" secureTextEntry autoCapitalize="none" autoComplete="current-password" value={current} onChangeText={setCurrent} />
      <Field accessibilityLabel="New password" placeholder="New password (8 or more characters)" secureTextEntry autoCapitalize="none" autoComplete="new-password" value={fresh} onChangeText={setFresh} />
      {error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text> : null}
      <Pill label={busy ? 'Changing…' : 'Change password'} disabled={busy || !current || fresh.length < 8} onPress={() => void save()} style={{ alignSelf: 'flex-start' }} />
    </View>
  </ProfilePage>;
}

export const SubtitlesPage = ({ base, layout, admin, notify }: { base: string; layout: Layout; admin: boolean; notify: (text: string) => void }) =>
  <ProfilePage layout={layout} title="Subtitles you added" sub="Rename or remove the subtitle files you added from the player."><AccountSubtitles bare base={base} admin={admin} notify={notify} /></ProfilePage>;

export const PeoplePage = ({ base, layout, accountId, host, notify }: { base: string; layout: Layout; accountId: number; host: boolean; notify: (text: string) => void }) =>
  <ProfilePage layout={layout} title="People and host">{host && <AccountHost base={base} accountId={accountId} />}<AccountPeople base={base} notify={notify} /></ProfilePage>;
