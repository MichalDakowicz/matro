import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, StyleSheet, Text, View } from 'react-native';
import { pollMnemoLink, ServerError, startMnemoLink, unlinkMnemo, type MnemoStatus } from '../lib/server';
import { POLL_MS, safeWebUrl, stepLink, type LinkState } from '../lib/mnemo';
import { colors, fonts, themed, useSceneActive } from '../theme';
import { Pill, styles as t } from './Matro';
import { failure } from '../lib/network-errors';

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null;
const linkFailure = (error: unknown, fallback: string) => error instanceof ServerError && error.status === 429 ? 'Too many codes just now. Wait a few minutes and try again.' : failure(error, fallback);

/** Account → Mnemo. The code is shown here and approved in Mnemo. It polls every two seconds only while this screen is in front, Matro is in the foreground and the code is still valid. Shown only when the server has Mnemo on. */
export function MnemoLinkPanel({ base, accountId, status, onStatus, notify, focused = true }: { base: string; accountId: number; status: MnemoStatus; onStatus: (status: MnemoStatus) => void; notify: (text: string) => void; /** False while another page (a title) covers this one. */ focused?: boolean }) {
  const [state, setState] = useState<LinkState>({ phase: 'idle' }), [busy, setBusy] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active'), covered = useSceneActive();
  const stateRef = useRef(state), starts = useRef(0), polls = useRef(0);
  const cb = useRef(onStatus); cb.current = onStatus;
  const show = (next: LinkState) => { stateRef.current = next; setState(next); };
  useEffect(() => { const subscription = AppState.addEventListener('change', next => setForeground(next === 'active')); return () => subscription.remove(); }, []);
  useEffect(() => () => { starts.current++; }, []);

  // The wait runs only while it can succeed: approval happens in Mnemo, so a hidden screen, a backgrounded app, a finished link or a dead code polls nothing.
  // Pausing (or a new code) invalidates whatever poll is still out, so its late answer cannot touch the screen.
  const code = state.phase === 'waiting' ? state.link.code : null, polling = code !== null && focused && foreground && !covered && !status.linked;
  useEffect(() => {
    if (!polling) return;
    const mine = ++polls.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (mine !== polls.current) return;
      const gate = stepLink(stateRef.current, { type: 'check' });
      if (gate.next === 'stop') { show(gate.state); return; } // the code ran out: no more polls, whatever the network says
      let step;
      try {
        const result = await pollMnemoLink(base, accountId);
        if (mine !== polls.current) return;
        step = stepLink(stateRef.current, { type: 'poll', result });
        if (result.status === 'linked') { const { status: _done, ...next } = result; cb.current(next); }
      } catch (error) {
        if (mine !== polls.current) return;
        step = stepLink(stateRef.current, { type: 'pollError', status: error instanceof ServerError ? error.status : undefined, code: error instanceof ServerError ? error.code : undefined, message: linkFailure(error, 'Linking stopped.') });
      }
      show(step.state);
      if (step.next === 'poll') timer = setTimeout(() => void tick(), POLL_MS);
      else if (step.next === 'restart') void start(step.state.phase === 'idle' ? step.state.note : undefined);
    };
    void tick();
    return () => { polls.current++; clearTimeout(timer); };
  }, [polling, code, base, accountId]);

  async function start(note?: string) {
    const mine = ++starts.current;
    setBusy(true); show({ phase: 'idle', note });
    try {
      const link = await startMnemoLink(base, accountId);
      if (mine === starts.current) show(stepLink(stateRef.current, { type: 'started', link, note }).state);
    } catch (error) { if (mine === starts.current) show({ phase: 'error', message: linkFailure(error, 'Could not start linking.') }); }
    finally { if (mine === starts.current) setBusy(false); }
  }
  const cancel = () => { starts.current++; show({ phase: 'idle' }); void unlinkMnemo(base, accountId).catch(() => {}); };
  const unlink = () => Alert.alert('Unlink Mnemo?', 'Matro stops sending what you watch and rate to Mnemo. Nothing is deleted on either side, and you can link again later.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Unlink', style: 'destructive', onPress: () => {
      setBusy(true);
      unlinkMnemo(base, accountId).then(({ remoteRevoked, ...next }) => {
        onStatus(next); show({ phase: 'idle' });
        if (remoteRevoked === false) notify('Unlinked here. Mnemo could not be reached, so also remove Matro under Linked apps in Mnemo.');
      }).catch(error => notify(linkFailure(error, 'Could not unlink.'))).finally(() => setBusy(false));
    } },
  ], { cancelable: true });
  const openMnemo = (url: string) => {
    const safe = safeWebUrl(url), fail = () => notify('Couldn’t open Mnemo. Enter the code at the Mnemo link page.');
    if (safe) void Promise.resolve().then(() => Linking.openURL(safe)).catch(fail); else fail();
  };

  if (status.linked) return <View style={s.box}>
    <Text style={t.text}>Linked to <Text style={{ fontFamily: fonts.semibold }}>{status.name || 'your Mnemo account'}</Text>.</Text>
    <Text style={t.muted}>{status.lastSync ? `Last synced ${when(status.lastSync)}.` : 'Not synced yet.'}</Text>
    <Pill compact label="Unlink" disabled={busy} onPress={unlink} style={s.pill} />
  </View>;
  if (state.phase === 'waiting') return <View style={s.box}>
    <Text style={t.muted}>Open Mnemo, sign in and approve this code to link.</Text>
    <Text selectable accessibilityRole="text" accessibilityLabel={`Link code ${state.link.code.split('').join(' ')}`} style={s.code}>{state.link.code}</Text>
    <Text style={t.dim}>Valid until {new Date(state.link.expiresAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}. Waiting for approval…</Text>
    {state.note ? <Text accessibilityLiveRegion="polite" style={t.muted}>{state.note}</Text> : null}
    <View style={s.actions}><Pill compact label="Open Mnemo" primary onPress={() => openMnemo(state.link.approveUrl)} /><Pill compact label="Cancel" onPress={cancel} /></View>
  </View>;
  return <View style={s.box}>
    <Text style={t.muted}>{state.phase === 'expired' ? 'That code expired.' : 'Link a Mnemo account to send what you watch to it and see your Mnemo rating on each title. Linking stays with this Matro account.'}</Text>
    {state.phase === 'error' ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{state.message}</Text> : null}
    {state.phase === 'idle' && state.note ? <Text accessibilityLiveRegion="polite" style={t.muted}>{state.note}</Text> : null}
    <Pill compact label={busy ? 'Getting a code…' : state.phase === 'expired' ? 'Get a new code' : 'Link Mnemo'} primary disabled={busy} onPress={() => void start()} style={s.pill} />
  </View>;
}
const s = themed(() => StyleSheet.create({
  box: { gap: 6, maxWidth: 460 }, pill: { alignSelf: 'flex-start', marginTop: 4 }, actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  code: { color: colors.text, fontFamily: fonts.mono, fontSize: 28, letterSpacing: 2, marginVertical: 8 },
}));
