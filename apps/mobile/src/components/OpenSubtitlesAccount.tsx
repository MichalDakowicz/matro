import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { signInSubtitleAccount, signOutSubtitleAccount, subtitleAccount } from '../lib/account-host';
import type { SubtitleAccount } from '../lib/find-subtitles';
import { failure } from '../lib/network-errors';
import { colors } from '../theme';
import { Field } from '../ui';
import { Pill, styles as t } from './Matro';

/** The head account's optional OpenSubtitles login, in settings and in the search when the server's downloads run out. */
export function OpenSubtitlesAccount({ base, accountId, onSignedIn }: { base: string; accountId: number; onSignedIn?: () => void }) {
  const [status, setStatus] = useState<SubtitleAccount | null>(null), [username, setUsername] = useState(''), [password, setPassword] = useState('');
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const sending = useRef(false);
  useEffect(() => { subtitleAccount(base, accountId).then(setStatus, e => setNote(failure(e, 'Couldn’t read the OpenSubtitles settings.'))); }, [base, accountId]);
  const send = async (run: () => Promise<SubtitleAccount>, done?: () => void) => {
    if (sending.current) return;
    sending.current = true; setBusy(true); setNote('');
    try { setStatus(await run()); done?.(); } catch (e) { setNote(failure(e, 'Couldn’t reach OpenSubtitles.')); }
    finally { sending.current = false; setBusy(false); setPassword(''); }
  };
  const signIn = () => { if (username.trim() && password) void send(() => signInSubtitleAccount(base, accountId, username.trim(), password), onSignedIn); };
  const account = status?.account, left = status?.quota?.remaining;
  return <View style={{ gap: 10, maxWidth: 460 }}>
    <Text style={t.muted}>Works without setup, 5 downloads a day for the whole server.</Text>
    {status && !status.enabled ? <Text style={t.muted}>Search is off. Set MATRO_OPENSUBTITLES_KEY on the server and restart it.</Text> : null}
    {account ? <Text accessibilityLiveRegion="polite" style={t.text}>{account.name}{!account.refused && left != null ? ` · ${left} downloads left today` : ''}</Text> : null}
    {account?.refused ? <Text style={[t.muted, { color: colors.warn }]}>OpenSubtitles did not accept that user name and password.</Text> : null}
    {note ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{note}</Text> : null}
    {status?.enabled && (!account || account.refused) ? <>
      <Field accessibilityLabel="OpenSubtitles user name" placeholder="User name" autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" textContentType="none" maxLength={200} value={username} onChangeText={setUsername} />
      <Field accessibilityLabel="OpenSubtitles password" placeholder="Password" secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" textContentType="none" maxLength={200} value={password} onChangeText={setPassword} onSubmitEditing={signIn} returnKeyType="done" />
      <Pill label="Sign in" primary disabled={busy || !username.trim() || !password} onPress={signIn} style={{ alignSelf: 'flex-start' }} />
    </> : null}
    {account ? <Pill label="Sign out" disabled={busy} onPress={() => void send(() => signOutSubtitleAccount(base, accountId))} style={{ alignSelf: 'flex-start' }} /> : null}
  </View>;
}
