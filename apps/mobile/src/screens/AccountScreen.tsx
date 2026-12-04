import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { legacyServer, type Library, type MnemoStatus } from '../lib/server';
import { MnemoLinkPanel } from '../components/MnemoLinkPanel';
import { changePassword } from '../lib/admin';
import { colors } from '../theme';
import { Field } from '../ui';
import { Pill, SectionLabel, styles as t } from '../components/Matro';

import { AccountHost } from './AccountHost';
import { AccountPeople } from './AccountPeople';
import { AccountSubtitles } from './AccountSubtitles';

type Props = { base: string; data: Library; layout: { top: number; bottom: number }; admin: boolean; onPasswordChanged: () => Promise<void>; onMnemo?: (status: MnemoStatus) => void; /** False while something (a title page) covers this screen. */ focused?: boolean; notify: (text: string) => void };
const failure = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

/** Mirrors the web profile: everyone can change their password; the head account also sees the people on the server and their invite codes. */
export default function AccountScreen({ base, data, layout, admin, onPasswordChanged, onMnemo, focused = true, notify }: Props) {
  const [current, setCurrent] = useState(''), [fresh, setFresh] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const savePassword = async () => {
    setBusy(true); setError('');
    try { await changePassword(base, current, fresh); await onPasswordChanged(); setCurrent(''); setFresh(''); notify('Password changed. Other devices were signed out.'); }
    catch (e) { setError(failure(e, 'Couldn’t change the password.')); }
    finally { setBusy(false); }
  };
  return <ScrollView contentContainerStyle={{ paddingTop: layout.top + 76, paddingBottom: layout.bottom + 120, paddingHorizontal: 18 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
    <Text accessibilityRole="header" style={t.heading}>Account</Text>
    <Text style={[t.muted, { marginTop: 8 }]}>{data.user.username} · {admin ? 'Head account' : 'Viewer'}</Text>

    <SectionLabel>Password</SectionLabel>
    <View style={{ gap: 10, maxWidth: 460 }}>
      <Field accessibilityLabel="Current password" placeholder="Current password" secureTextEntry autoCapitalize="none" autoComplete="current-password" value={current} onChangeText={setCurrent} />
      <Field accessibilityLabel="New password" placeholder="New password (8 or more characters)" secureTextEntry autoCapitalize="none" autoComplete="new-password" value={fresh} onChangeText={setFresh} />
      {error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text> : null}
      <Pill label={busy ? 'Changing…' : 'Change password'} disabled={busy || !current || fresh.length < 8} onPress={() => void savePassword()} style={{ alignSelf: 'flex-start' }} />
    </View>

    {data.mnemo?.enabled && onMnemo && <>
      <SectionLabel>Mnemo</SectionLabel>
      <MnemoLinkPanel focused={focused} base={base} accountId={data.user.id} status={data.mnemo} onStatus={onMnemo} notify={notify} />
    </>}

    {!legacyServer(data) && <AccountSubtitles base={base} admin={admin} notify={notify} />}
    {admin && !legacyServer(data) && <AccountHost base={base} accountId={data.user.id} />}
    {admin && <AccountPeople base={base} notify={notify} />}
  </ScrollView>;
}
