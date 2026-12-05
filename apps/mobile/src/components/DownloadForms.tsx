// Download settings, the magnet form and the seeding question, each shown in a bottom sheet.
import { useState } from 'react';
import { StyleSheet, Switch, Text, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { MAGNET_ADDED, SEED_COPY, SEED_OPTIONS, seedValue } from '../../../../packages/core/client/download-rules.js';
import type { DiscoveryKind } from '../lib/admin';
import type { Downloads, SeedAnswer } from '../lib/useDownloads';
import { colors, fonts, themed } from '../theme';
import { Chip, Pill, Sheet, styles as t } from './Matro';
import { FocusInput as TextInput } from './TvFocus';
import { failure } from '../lib/network-errors';

export function Field({ label, style, ...input }: TextInputProps & { label: string; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ gap: 6 }, style]}><Text style={t.dim}>{label}</Text><TextInput accessibilityLabel={label} placeholderTextColor={colors.dim} style={s.field} {...input} /></View>;
}
function Choices({ label, options, value, onChange }: { label: string; options: string[][]; value: string; onChange: (value: string) => void }) {
  return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 6 }}><Text style={t.dim}>{label}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{options.map(([id, text]) => <Chip small key={id} label={text} selected={value === id} onPress={() => onChange(id)} />)}</View></View>;
}

export function SeedChoice({ answer }: { answer: (value: SeedAnswer) => void }) {
  const [remember, setRemember] = useState(true);
  return <View style={{ gap: 14 }}>
    <Text accessibilityRole="header" style={t.sectionTitle}>{SEED_COPY.title}</Text>
    <Text style={t.muted}>{SEED_COPY.shares}</Text><Text style={t.muted}>{SEED_COPY.stops}</Text>
    <View style={s.switchRow}><Text style={[t.text, { flex: 1 }]}>{SEED_COPY.remember}</Text><Switch accessibilityLabel={SEED_COPY.remember} value={remember} onValueChange={setRemember} trackColor={{ false: colors.hairline, true: colors.primary }} thumbColor={colors.text} /></View>
    <Pill label={SEED_COPY.yes} primary onPress={() => answer({ seed: true, rememberSeed: remember })} />
    <Pill label={SEED_COPY.no} onPress={() => answer({ seed: false, rememberSeed: remember })} />
    <Pill label={SEED_COPY.cancel} onPress={() => answer(null)} />
  </View>;
}

export function SettingsSheet({ downloads, onClose, onSaved }: { downloads: Downloads; onClose: () => void; onSaved: (message: string) => void }) {
  const server = downloads.config?.server;
  const [username, setUsername] = useState(server?.username || ''), [password, setPassword] = useState('');
  const [seeding, setSeeding] = useState(() => seedValue(downloads.config?.seeding)), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const connect = async () => {
    setBusy(true); setError('');
    try {
      await downloads.configure({ username, password, seeding });
      onSaved('Connected to qBittorrent. Downloads use this server.'); onClose();
    } catch (e) { setError(failure(e, 'Download request failed.')); setBusy(false); }
  };
  return <Sheet visible keyboard onClose={onClose} title="Download settings"><View style={{ gap: 14 }}>
    <Text style={t.muted}>Downloads go straight to this server’s movie and series library. Sign in to qBittorrent to connect.</Text>
    <Field label="Username" value={username} onChangeText={setUsername} autoCapitalize="none" />
    <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry placeholder={server?.passwordSaved ? 'Saved. Leave blank to keep' : 'qBittorrent password'} />
    <Choices label={SEED_COPY.title} options={SEED_OPTIONS} value={seeding} onChange={setSeeding} />
    <Text style={t.dim}>{SEED_COPY.shares}</Text>
    {error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text> : null}
    {busy ? <Text accessibilityLiveRegion="polite" style={t.muted}>Connecting to qBittorrent…</Text> : null}
    <Pill label="Connect" primary disabled={busy} onPress={() => void connect()} />
    <Text style={[t.dim, { lineHeight: 20 }]}>Movies: {server?.storage?.movieRoot || 'Server library'}{'\n'}Shows: {server?.storage?.showRoot || 'Server library'}</Text>
  </View></Sheet>;
}

export const MAGNET_TITLES: Record<DiscoveryKind, string> = { movie: 'Add a movie magnet', show: 'Add a series magnet', anime: 'Add an anime magnet' };
export function MagnetSheet({ kind, downloads, onClose, onSaved }: { kind: DiscoveryKind; downloads: Downloads; onClose: () => void; onSaved: (message: string) => void }) {
  const [saveAs, setSaveAs] = useState('show'), [title, setTitle] = useState(''), [year, setYear] = useState(''), [season, setSeason] = useState('1'), [magnet, setMagnet] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const ready = !!downloads.config?.server && !!title.trim() && !!magnet.trim() && /^(\d{4})?$/.test(year) && !busy;
  const add = async () => {
    setBusy(true); setError('');
    try {
      const result = await downloads.send({ kind: kind === 'anime' ? saveAs : kind, title: title.trim(), year, ...(kind === 'movie' ? {} : { season }), magnet: magnet.trim() });
      if (result) { onSaved(MAGNET_ADDED); onClose(); return; }
    } catch (e) { setError(failure(e, 'Download request failed.')); }
    setBusy(false);
  };
  return <Sheet visible keyboard onClose={() => { downloads.asking?.answer(null); onClose(); }} title={MAGNET_TITLES[kind]}>
    {downloads.asking ? <SeedChoice answer={downloads.asking.answer} /> : <View style={{ gap: 14 }}>
      {kind === 'anime' && <Choices label="Save as" options={[['show', 'Series'], ['movie', 'Movie']]} value={saveAs} onChange={setSaveAs} />}
      <Field label="Title" value={title} onChangeText={setTitle} maxLength={200} />
      <Field label="Year (optional)" value={year} onChangeText={setYear} keyboardType="number-pad" maxLength={4} />
      {kind !== 'movie' && <Field label="Fallback season" value={season} onChangeText={setSeason} keyboardType="number-pad" maxLength={2} />}
      <Field label="Magnet link" value={magnet} onChangeText={setMagnet} placeholder="magnet:?xt=urn:btih:…" autoCapitalize="none" maxLength={20000} />
      {error ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text> : null}
      <Pill label={busy ? 'Sending…' : 'Add selected download'} primary disabled={!ready} onPress={() => void add()} />
      {!downloads.config?.server ? <Text style={t.dim}>Connect this destination in Download settings first.</Text> : null}
    </View>}
  </Sheet>;
}
const s = themed(() => StyleSheet.create({
  field: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: colors.track, borderRadius: 8, color: colors.text, fontFamily: fonts.regular, fontSize: 14, backgroundColor: colors.fill },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 44 },
}));
