import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { OpenSubtitlesAccount } from '../components/OpenSubtitlesAccount';
import { loadActivity } from '../lib/account-host';
import { activitySummary, streamMeta, streamName, type Activity } from '../lib/account-text';
import { Pill, SectionLabel, styles as t } from '../components/Matro';
import { colors, fonts } from '../theme';
import { hairlineRow } from './accountStyles';
import { failure } from '../lib/network-errors';


/** Head-account sections: what the server is streaming right now, and the optional OpenSubtitles account. Loads on open and on the button, never polls. */
export function AccountHost({ base, accountId, findSubtitles }: { base: string; accountId: number; findSubtitles: boolean }) {
  const [activity, setActivity] = useState<Activity | null>(null), [activityError, setActivityError] = useState('');
  const refresh = useCallback(async () => {
    try { setActivity(await loadActivity(base)); setActivityError(''); } catch (e) { setActivityError(failure(e, 'Couldn’t load server activity.')); }
  }, [base]);
  useEffect(() => { void refresh(); }, [refresh]);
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
    {findSubtitles && <>
      <SectionLabel>OpenSubtitles</SectionLabel>
      <OpenSubtitlesAccount base={base} accountId={accountId} />
    </>}
  </>;
}
