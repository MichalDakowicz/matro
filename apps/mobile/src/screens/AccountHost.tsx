import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { loadActivity, setSubtitleKey, subtitleSearch } from '../lib/account-host';
import { activitySummary, streamMeta, streamName, type Activity } from '../lib/account-text';
import { Pill, SectionLabel, styles as t } from '../components/Matro';
import { colors, fonts } from '../theme';
import { Field } from '../ui';
import { hairlineRow } from './accountStyles';

const failure = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

/** Head-account sections: what the server is streaming right now, and the OpenSubtitles key. Loads on open and on the button, never polls. */
export function AccountHost({ base, accountId }: { base: string; accountId: number }) {
  const [activity, setActivity] = useState<Activity | null>(null), [activityError, setActivityError] = useState('');
  const [enabled, setEnabled] = useState<boolean | null>(null), [key, setKey] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    try { setActivity(await loadActivity(base)); setActivityError(''); } catch (e) { setActivityError(failure(e, 'Couldn’t load server activity.')); }
  }, [base]);
  useEffect(() => { void refresh(); subtitleSearch(base).then(({ enabled: on }) => setEnabled(on), e => setNote(failure(e, 'Couldn’t read the subtitle search setting.'))); }, [base, refresh]);
  const save = async (value: string) => {
    setBusy(true); setNote('');
    try { setEnabled((await setSubtitleKey(base, accountId, value)).enabled); setKey(''); } catch (e) { setNote(failure(e, 'Couldn’t save the API key.')); } finally { setBusy(false); }
  };
  return <>
    <SectionLabel>Now playing</SectionLabel>
    <Pill label="Refresh activity" compact onPress={() => void refresh()} style={{ alignSelf: 'flex-start', marginBottom: 8 }} />
    <View accessibilityLiveRegion="polite">
      {activityError ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn }]}>{activityError}</Text>
        : !activity ? <Text style={t.dim}>Loading activity…</Text>
        : <>
          <Text style={t.muted}>{activitySummary(activity.preparation)}</Text>
          {activity.playing.length ? activity.playing.map((entry, index) => <View key={index} style={hairlineRow}>
            <View style={{ flex: 1 }}><Text numberOfLines={2} style={[t.text, { fontFamily: fonts.medium }]}>{streamName(entry)}</Text><Text style={t.dim}>{streamMeta(entry)}</Text></View>
          </View>) : <Text style={[t.dim, { marginTop: 8 }]}>No active server streams.</Text>}
        </>}
    </View>
    <SectionLabel>OpenSubtitles</SectionLabel>
    {enabled !== null && <Text accessibilityLiveRegion="polite" style={t.muted}>Search is {enabled ? 'on' : 'off'}. A search sends the title and language to OpenSubtitles.</Text>}
    {note ? <Text accessibilityRole="alert" style={[t.muted, { color: colors.warn, marginTop: 8 }]}>{note}</Text> : null}
    <View style={{ gap: 10, maxWidth: 460, marginTop: 10 }}>
      <Field accessibilityLabel="OpenSubtitles API key" placeholder="OpenSubtitles API key" secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={200} value={key} onChangeText={setKey} />
      <View style={[t.row, { flexWrap: 'wrap' }]}>
        <Pill label="Save API key" primary disabled={busy || !key.trim()} onPress={() => void save(key.trim())} />
        {enabled && <Pill label="Turn off" disabled={busy} onPress={() => void save('')} />}
      </View>
    </View>
  </>;
}
