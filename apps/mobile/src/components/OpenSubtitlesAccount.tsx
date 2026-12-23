import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { signInSubtitleAccount, signOutSubtitleAccount, subtitleAccount } from '../lib/account-host';
import { SEARCH_OFF, type SubtitleAccount } from '../lib/find-subtitles';
import { failure } from '../lib/network-errors';
import { colors } from '../theme';
import { Field } from '../ui';
import { Pill, styles as t } from './Matro';

/** The head account's optional OpenSubtitles login, in settings and in the search when the server's downloads run out. */
export function OpenSubtitlesAccount({ base, accountId, onSignedIn }: { base: string; accountId: number; onSignedIn?: () => void }) {
  const [status, setStatus] = useState<SubtitleAccount | null>(null), [username, setUsername] = useState(''), [password, setPassword] = useState('');
  const [note, setNote] = useState(''), [busy, setBusy] = useState(''), [loaded, setLoaded] = useState(false);
  const sending = useRef(false);
  useEffect(() => { subtitleAccount(base, accountId).then(setStatus, e => setNote(failure(e, 'Couldn’t read the OpenSubtitles settings.'))).finally(() => setLoaded(true)); }, [base, accountId]);
  const send = async (label: string, run: () => Promise<SubtitleAccount>, done?: () => void) => {
    if (sending.current) return;
    sending.current = true; setBusy(label); setNote('');
    try { setStatus(await run()); done?.(); } catch (e) { setNote(failure(e, 'Couldn’t reach OpenSubtitles.')); }
    finally { sending.current = false; setBusy(''); setPassword(''); }
  };
  const signIn = () => { if (username.trim() && password) void send('Signing in…', () => signInSubtitleAccount(base, accountId, username.trim(), password), onSignedIn); };
  const account = status?.account, left = status?.quota?.remaining;
  return <View style={{ gap: 10, maxWidth: 460 }}>
    {status && !status.enabled ? <Text style={t.muted}>{SEARCH_OFF}</Text>
      : <Text style={t.muted}>Works without setup, 5 downloads a day for the whole server. Sign in with a free OpenSubtitles account for 20 a day of your own.</Text>}
    {!loaded || busy === 'Signing in…' ? <Text accessibilityLiveRegion="polite" style={t.muted}>{loaded ? busy : 'Loading…'}</Text> : null}
    {account && !account.refused ? <Text accessibilityLiveRegion="polite" style={t.text}>Signed in as {account.name}.{left == null ? '' : ` ${left} ${left === 1 ? 'download' : 'downloads'} left today.`}</Text> : null}
    {account?.refused ? <Text style={[t.muted, { color: colors.warn }]}>OpenSubtitles no longer accepts the login for {account.name}. Sign in again.</Text> : null}
    {note ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{note}</Text> : null}
    {status?.enabled && (!account || account.refused) ? <>
      <Field accessibilityLabel="OpenSubtitles user name" placeholder="OpenSubtitles user name" autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" textContentType="none" maxLength={200} value={username} onChangeText={setUsername} />
      <Field accessibilityLabel="OpenSubtitles password" placeholder="OpenSubtitles password" secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" importantForAutofill="no" textContentType="none" maxLength={200} value={password} onChangeText={setPassword} onSubmitEditing={signIn} returnKeyType="done" />
      <Pill label="Sign in" primary disabled={!!busy || !username.trim() || !password} onPress={signIn} style={{ alignSelf: 'flex-start' }} />
    </> : null}
    {status?.enabled && account ? <Pill label="Sign out" disabled={!!busy} onPress={() => void send('', () => signOutSubtitleAccount(base, accountId))} style={{ alignSelf: 'flex-start' }} /> : null}
  </View>;
}
