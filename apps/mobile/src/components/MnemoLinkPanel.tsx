import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, StyleSheet, Text, View } from 'react-native';
import { pollMnemoLink, ServerError, startMnemoLink, unlinkMnemo, type MnemoStatus } from '../lib/server';
import { POLL_MS, stepLink, type LinkEvent, type LinkState } from '../lib/mnemo';
import { colors, fonts, themed } from '../theme';
import { Pill, styles as t } from './Matro';

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null;
const failure = (error: unknown, fallback: string) => error instanceof ServerError && error.status === 429 ? 'Too many codes just now. Wait a few minutes and try again.' : error instanceof Error ? error.message : fallback;

/** Account → Mnemo. The code is shown here and approved in Mnemo; this polls every two seconds while the screen is up and Matro is in front. Shown only when the server has Mnemo on. */
export function MnemoLinkPanel({ base, accountId, status, onStatus, notify }: { base: string; accountId: number; status: MnemoStatus; onStatus: (status: MnemoStatus) => void; notify: (text: string) => void }) {
  const [state, setState] = useState<LinkState>({ phase: 'idle' }), [busy, setBusy] = useState(false);
  const stateRef = useRef(state), run = useRef(0), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => { run.current++; clearTimeout(timer.current); };
  useEffect(() => stop, []);
  const show = (next: LinkState) => { stateRef.current = next; setState(next); };

  const apply = (mine: number, event: LinkEvent) => {
    const step = stepLink(stateRef.current, event);
    show(step.state);
    if (event.type === 'poll' && event.result.status === 'linked') { const { status: _done, ...next } = event.result; onStatus(next); }
    if (step.next === 'poll') timer.current = setTimeout(() => void poll(mine), POLL_MS);
    else if (step.next === 'restart') void start(step.state.phase === 'idle' ? step.state.note : undefined);
  };
  async function poll(mine: number) {
    if (mine !== run.current) return;
    // Waiting in the background cannot succeed: the approval happens in Mnemo, and the next tick after coming back asks.
    if (AppState.currentState !== 'active') { timer.current = setTimeout(() => void poll(mine), POLL_MS); return; }
    try {
      const result = await pollMnemoLink(base, accountId);
      if (mine === run.current) apply(mine, { type: 'poll', result });
    } catch (error) {
      if (mine === run.current) apply(mine, { type: 'pollError', status: error instanceof ServerError ? error.status : undefined, code: error instanceof ServerError ? error.code : undefined, message: failure(error, 'Linking stopped.') });
    }
  }
  async function start(note?: string) {
    stop();
    const mine = ++run.current;
    setBusy(true); show({ phase: 'idle', note });
    try {
      const link = await startMnemoLink(base, accountId);
      if (mine === run.current) apply(mine, { type: 'started', link, note });
    } catch (error) { if (mine === run.current) show({ phase: 'error', message: failure(error, 'Could not start linking.') }); }
    finally { if (mine === run.current) setBusy(false); }
  }
  const cancel = () => { stop(); show({ phase: 'idle' }); void unlinkMnemo(base, accountId).catch(() => {}); };
  const unlink = () => Alert.alert('Unlink Mnemo?', 'Matro stops sending what you watch and rate to Mnemo. Nothing is deleted on either side, and you can link again later.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Unlink', style: 'destructive', onPress: () => {
      setBusy(true);
      unlinkMnemo(base, accountId).then(({ remoteRevoked, ...next }) => {
        onStatus(next); show({ phase: 'idle' });
        if (remoteRevoked === false) notify('Unlinked here. Mnemo could not be reached, so also remove Matro under Linked apps in Mnemo.');
      }).catch(error => notify(failure(error, 'Could not unlink.'))).finally(() => setBusy(false));
    } },
  ], { cancelable: true });
  const openMnemo = (url: string) => void Linking.openURL(url).catch(() => notify('Couldn’t open Mnemo. Enter the code at the Mnemo link page.'));

  if (status.linked) return <View style={s.box}>
    <Text style={t.text}>Linked to <Text style={{ fontFamily: fonts.semibold }}>{status.name || 'your Mnemo account'}</Text>.</Text>
    <Text style={t.muted}>{status.lastSync ? `Last synced ${when(status.lastSync)}.` : 'Not synced yet.'}</Text>
    <Pill label="Unlink" disabled={busy} onPress={unlink} style={s.pill} />
  </View>;
  if (state.phase === 'waiting') return <View style={s.box}>
    <Text style={t.muted}>Open Mnemo, sign in and approve this code to link.</Text>
    <Text selectable accessibilityRole="text" accessibilityLabel={`Link code ${state.link.code.split('').join(' ')}`} style={s.code}>{state.link.code}</Text>
    <Text style={t.dim}>Valid until {new Date(state.link.expiresAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. Waiting for approval…</Text>
    {state.note ? <Text accessibilityLiveRegion="polite" style={t.muted}>{state.note}</Text> : null}
    <View style={s.actions}><Pill label="Open Mnemo" primary onPress={() => openMnemo(state.link.approveUrl)} /><Pill label="Cancel" onPress={cancel} /></View>
  </View>;
  return <View style={s.box}>
    <Text style={t.muted}>{state.phase === 'expired' ? 'That code expired.' : 'Link a Mnemo account to send what you watch to it and see your Mnemo rating on each title. Linking stays with this Matro account.'}</Text>
    {state.phase === 'error' ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{state.message}</Text> : null}
    {state.phase === 'idle' && state.note ? <Text accessibilityLiveRegion="polite" style={t.muted}>{state.note}</Text> : null}
    <Pill label={busy ? 'Getting a code…' : state.phase === 'expired' ? 'Get a new code' : 'Link Mnemo'} primary disabled={busy} onPress={() => void start()} style={s.pill} />
  </View>;
}
const s = themed(() => StyleSheet.create({
  box: { gap: 10, marginTop: 8, maxWidth: 460 }, pill: { alignSelf: 'flex-start' }, actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  code: { color: colors.text, fontFamily: fonts.mono, fontSize: 28, letterSpacing: 2, marginVertical: 8 },
}));
