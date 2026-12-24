import { useCallback, useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { deleteSubtitle, mySubtitles, relabelSubtitle } from '../lib/account-host';
import { subtitleMeta, type AddedSubtitle } from '../lib/account-text';
import type { SubtitleKind } from '../lib/admin';
import type { MatroUser } from '../lib/server';
import { forgetOnPhone } from '../lib/subtitle-uploads';
import { SubtitleFields } from '../components/SubtitleFields';
import { Pill, SectionLabel, Sheet, styles as t } from '../components/Matro';
import { colors, fonts } from '../theme';
import { hairlineRow } from './accountStyles';
import { failure } from '../lib/network-errors';


/** The subtitles this account added (all of them for the head account), renamed or removed in place. */
export function AccountSubtitles({ base, user, admin, notify, offline, bare }: { base: string; user: MatroUser; admin: boolean; notify: (text: string) => void; offline?: boolean; /** The page already names it. */ bare?: boolean }) {
  const [rows, setRows] = useState<AddedSubtitle[] | null>(null), [error, setError] = useState('');
  const [edit, setEdit] = useState<AddedSubtitle | null>(null), [name, setName] = useState(''), [language, setLanguage] = useState('en'), [kind, setKind] = useState<SubtitleKind>('full');
  const load = useCallback(async () => {
    try { setRows(await mySubtitles(base)); setError(''); } catch (e) { setError(failure(e, 'Couldn’t load your subtitles.')); }
  }, [base]);
  useEffect(() => { void load(); }, [load]);
  const open = (row: AddedSubtitle) => { setName(row.name); setLanguage(row.language); setKind(row.kind); setEdit(row); };
  const act = async (run: () => Promise<unknown>, fallback: string) => { try { await run(); await load(); } catch (e) { notify(failure(e, fallback)); } };
  const remove = (row: AddedSubtitle) => Alert.alert(`Delete the subtitles “${row.name}”${row.found ? '' : ' for everyone'}?`, undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void act(async () => {
    await deleteSubtitle(base, row.id);
    // The server has deleted it by now, so a failure here is only about this phone's copy, and the list still reloads.
    await forgetOnPhone(base, user, row.id).catch(() => notify('Deleted, but the copy saved on this phone still has it.'));
  }, 'Couldn’t delete these subtitles.') }], { cancelable: true });
  return <>
    {!bare && <SectionLabel>Subtitles you added</SectionLabel>}
    {error ? <><Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{error}</Text><Pill label="Try again" compact onPress={() => void load()} style={{ alignSelf: 'flex-start', marginTop: 8 }} /></>
      : !rows ? <Text style={t.dim}>Loading subtitles…</Text>
      : !rows.length ? <Text style={t.dim}>Subtitles you add show up here, where you can rename or remove them.</Text>
      : rows.map(row => <View key={row.id} style={hairlineRow}>
        <View style={{ flex: 1, minWidth: 160 }}>
          <Text numberOfLines={2} style={[t.text, { fontFamily: fonts.medium }]}>{row.name}</Text>
          <Text style={t.dim}>{subtitleMeta(row, admin)}</Text>
        </View>
        <Pill label="Edit" accessibilityLabel={`Edit ${row.name}`} compact disabled={offline} onPress={() => open(row)} />
        <Pill label="Delete" accessibilityLabel={`Delete ${row.name}`} compact disabled={offline} onPress={() => remove(row)} />
      </View>)}
    <Sheet visible={!!edit} onClose={() => setEdit(null)} title="Edit subtitle label">
      <SubtitleFields {...{ name, setName, language, setLanguage, kind, setKind }} />
      <Pill label="Save" primary disabled={!name.trim()} style={{ marginTop: 18 }} onPress={() => { const row = edit; if (!row) return; void act(async () => { await relabelSubtitle(base, row.id, { name: name.trim(), language, kind }); setEdit(null); }, 'Couldn’t save the label.'); }} />
    </Sheet>
  </>;
}
