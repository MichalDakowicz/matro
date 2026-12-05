import { useEffect, useRef, useState } from 'react';
import { BackHandler, Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Camera, CameraView, type BarcodeScanningResult } from 'expo-camera';
import { connect, logout, ServerError, type Status } from '../lib/server';
import { loadServerHistory, removeServerFromHistory } from '../lib/storage';
import { serverHost } from '../lib/server-history';
import { parseServerCode, serverTarget } from '../lib/server-code';
import { exclusive } from '../lib/exclusive';
import { IconButton } from '../components/Matro';
import { useReduceMotion } from '../components/Motion';
import { isAndroidTv } from '../components/TvFocus';
import { ACCOUNT_COPY } from '../../../../packages/core/client/offline-copy.js';
import { ErrorLine, Field, Page, PrimaryPill, SecondaryPill, TextButton } from '../ui';
import { colors, fonts, overArt, radius, themed } from '../theme';
import { failure } from '../lib/network-errors';

type Props = { initial?: string; notice?: string; current?: string; onBack?: () => void; onConnected: (base: string, status: Status, invite?: string) => void };

/** First screen: where is your Matro server. */
export default function ServerScreen({ initial = '', notice = '', current, onBack, onConnected }: Props) {
  const reduce = useReduceMotion();
  const [address, setAddress] = useState(initial);
  const [error, setError] = useState(notice);
  const [hint, setHint] = useState(notice ? 'Check the address below, or pick a server you used before.' : '');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [invite, setInvite] = useState(''); // from a scanned code; kept while the field still holds that code's address
  const [settings, setSettings] = useState(false);
  const scanned = useRef(true), mounted = useRef(true); // scanned is true whenever the scanner must ignore codes: closed, or one already taken
  const [once] = useState(exclusive); // Connect, Scan and recent servers share one in-flight slot
  useEffect(() => {
    mounted.current = true;
    void loadServerHistory().then(list => { if (mounted.current) setHistory(list); });
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!onBack) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (scanning) return false;
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack, scanning]);

  const go = (target: string, code?: string) => once(async () => {
    setError(''); setHint(''); setSettings(false);
    const parsed = serverTarget(target);
    if (!parsed) {
      setError('That link could not be read.');
      setHint('Type the server address on its own, then enter the invite code on the next screen.');
      return;
    }
    setBusy(true);
    try {
      const { base, status } = await connect(parsed.address);
      if (mounted.current) onConnected(base, status, parsed.invite ?? code);
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ServerError && (e.status || /^Enter your server/.test(e.message))) {
        setError(failure(e));
        if (/^Server answered \d+\.$/.test(e.message)) setHint('This does not look like a Matro server. Check the address.');
      } else {
        setError(ACCOUNT_COPY.noServer);
        setHint(ACCOUNT_COPY.noServerHint);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  });

  const scan = () => once(async () => {
    setError(''); setHint(''); setSettings(false);
    let permission = await Camera.getCameraPermissionsAsync().catch(() => null);
    if (permission && !permission.granted && permission.canAskAgain) permission = await Camera.requestCameraPermissionsAsync().catch(() => null);
    if (!mounted.current) return;
    if (!permission?.granted) {
      setError("Matro can't use the camera.");
      const blocked = !!permission && !permission.canAskAgain; // Android won't ask again: only settings can allow it now
      setSettings(blocked);
      setHint(blocked ? 'Allow camera access for Matro in settings, or type the address.' : 'Allow camera access to scan, or type the address.');
      return;
    }
    scanned.current = false;
    setScanning(true);
  });

  const stopScan = () => { scanned.current = true; setScanning(false); };

  function read({ data }: BarcodeScanningResult) {
    if (scanned.current) return; // the camera reports the same code many times a second, and queued events can land after closing
    stopScan();
    const code = parseServerCode(data);
    if (!code) {
      setError("That code doesn't hold a server address.");
      setHint('Scan the code your Matro server shows, or type its address.');
      return;
    }
    setAddress(code.address);
    setInvite(code.invite ?? '');
    void go(code.address, code.invite);
  }

  const forget = (base: string) => {
    setHistory(list => list.filter(entry => entry !== base));
    void removeServerFromHistory(base);
    void logout(base).catch(() => {});
  };

  return (
    <Page kicker="Matro · receiver" title="Connect to your server." lede="Enter the address of your Matro server, like matro.example.com or 192.168.1.5:8484.">
      <Field
        value={address}
        onChangeText={text => { setAddress(text); setInvite(''); }}
        placeholder="matro.example.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        textContentType="URL"
        returnKeyType="go"
        onSubmitEditing={() => void go(address, invite || undefined)}
        accessibilityLabel="Server address"
      />
      <ErrorLine text={error} hint={hint} />
      {settings && <TextButton label="Open settings" onPress={() => void Linking.openSettings().catch(() => {})} />}
      <PrimaryPill label="Connect" onPress={() => void go(address, invite || undefined)} busy={busy} />
      {!isAndroidTv && <SecondaryPill label="Scan code" onPress={() => void scan()} disabled={busy} />}
      {onBack && <TextButton label="Back" onPress={onBack} />}
      {history.length > 0 && <View style={s.history}>
        <Text style={s.label}>{ACCOUNT_COPY.savedServers}</Text>
        {history.map(base => <View key={base} style={s.row}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Connect to ${serverHost(base)}`} disabled={busy} onPress={() => { setAddress(serverHost(base)); setInvite(''); void go(base); }} style={({ pressed }) => [s.entry, pressed && { opacity: .68 }]}>
            <Text style={s.host} numberOfLines={1}>{serverHost(base)}</Text>
          </Pressable>
          {base !== current && <IconButton name="close" size={44} label={`Forget ${serverHost(base)}`} disabled={busy} onPress={() => forget(base)} />}
        </View>)}
      </View>}
      <Modal visible={scanning} animationType={reduce ? 'none' : 'fade'} statusBarTranslucent onRequestClose={stopScan}>
        <View style={s.scanner}>
          {scanning && <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={read} />}
          <View style={s.scanBar}>
            <Text style={s.scanText}>Point the camera at your server's code.</Text>
            <IconButton name="close" size={44} color={overArt.text} label="Stop scanning" onPress={stopScan} />
          </View>
        </View>
      </Modal>
    </Page>
  );
}

const s = themed(() => StyleSheet.create({
  history: { marginTop: 20, gap: 4 },
  label: { fontFamily: fonts.mono, fontSize: 12, color: colors.dim, letterSpacing: 0.4, marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: colors.hairline },
  entry: { flex: 1, minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  host: { fontFamily: fonts.regular, fontSize: 15, color: colors.text },
  scanner: { flex: 1, backgroundColor: overArt.black },
  scanBar: { position: 'absolute', left: 16, right: 16, bottom: 48, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 8, paddingLeft: 18, borderRadius: radius.pill, backgroundColor: overArt.chrome },
  scanText: { flex: 1, fontFamily: fonts.medium, fontSize: 14, color: overArt.text },
}));
