import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { episodeLabel, releaseName, transferLabel, transferRate } from '../../../../packages/core/client/download-text.js';
import { splitActivity, type Job, type Transfer } from '../lib/download-state';
import type { Downloads } from '../lib/useDownloads';
import { colors, fonts, overArt, themed } from '../theme';
import { Icon, IconButton, MediaArt, ProgressBar, styles as t } from './Matro';
import type { ArtProps } from './LibraryParts';
import { FocusPressable as Pressable } from './TvFocus';

type Props = ArtProps & { downloads: Downloads; onRemove: (hash: string, title: string) => void; onRetry: (id: string) => void };

const paths = (item: Transfer | undefined, job?: Job) => {
  const final = job?.finalRoot || item?.savePath;
  return [final && `Final: ${final}`, item?.temporaryPath && item.temporaryPath !== item.savePath ? `Temporary: ${item.temporaryPath}` : ''].filter(Boolean) as string[];
};
const outcome = (job?: Job) => !job ? '' : (job.seed ? 'Seed after completion' : 'Stop after completion')
  + (['ready', 'complete'].includes(job.phase) ? ` · ${job.selected} media/subtitle files · ${job.skipped} extras skipped` : '');
const STATES: Record<string, string> = { error: 'Error', reconnecting: 'Reconnecting', queued: 'Queued' };
const note = (job: Job) => job.phase === 'reconnecting' ? 'Connection interrupted. Preparation will continue automatically when the server is available.'
  : job.error || (job.phase === 'queued' ? 'Waiting for a season download slot.' : 'Fetching metadata, selecting media and arranging files…');

/** What the host is working on. Finished downloads fold under Done. */
export default function DownloadActivity({ base, headers, downloads, onRemove, onRetry }: Props) {
  const [showDone, setShowDone] = useState(false);
  const { jobs, transfers, listError, reconnecting } = downloads;
  const { pending, active, done } = splitActivity(jobs, transfers);
  if (!pending.length && !active.length && !done.length && !listError) return null;
  const card = (key: string, artKey: string, banner: string | undefined, state: string, rate: string, title: string, hash: string, body: React.ReactNode) => <MediaArt key={key} base={base} headers={headers} path={banner} artKey={artKey} variant={0} quiet style={s.card}>
    <LinearGradient colors={[overArt.card, overArt.cardDeep]} style={StyleSheet.absoluteFill} />
    <View style={s.top}><Text style={[s.art, { flex: 1 }]}>{state}</Text>{rate ? <Text style={[s.art, s.mono]}>{rate}</Text> : null}<IconButton name="close" color={overArt.text} label={`Remove ${title} from downloads`} onPress={() => onRemove(hash, title)} /></View>
    <View style={s.body}>{body}</View>
  </MediaArt>;
  return <View style={{ marginTop: 22 }}>
    <View style={[t.sectionHeading, { marginBottom: 10 }]}><Text accessibilityRole="header" style={t.sectionTitle}>On the server</Text>
      <Pressable accessibilityRole="button" onPress={() => void downloads.refresh(true)} style={s.refresh}><Text style={t.muted}>Refresh downloads</Text></Pressable></View>
    {pending.map(job => {
      const title = job.kind !== 'movie' && job.episode ? `${job.title} · ${episodeLabel(job)}` : job.title;
      return card(job.id, job.title, job.banner, STATES[job.phase] || 'Preparing', '', title, job.hash, <>
        <Text style={s.title}>{title}</Text>
        <Text style={[s.dim, { marginTop: 8 }, job.phase === 'error' && { color: overArt.warn }]}>{note(job)}</Text>
        {job.phase === 'error' && <Pressable accessibilityRole="button" onPress={() => onRetry(job.id)} style={s.retry}><Text style={s.art}>Retry preparation</Text></Pressable>}
      </>);
    })}
    {active.map(item => {
      const name = releaseName(item.name), job = jobs.find(row => row.hash === item.hash), percent = Math.round(item.progress * 100);
      return card(item.hash, item.name, item.banner, transferLabel(item.state, item.progress), transferRate(item.speed), name.title, item.hash, <>
        <View style={[t.row, { justifyContent: 'space-between', marginBottom: 10 }]}><Text style={[s.title, { flex: 1 }]}>{name.title}</Text><Text style={[s.art, s.mono]}>{percent}%</Text></View>
        <View accessibilityRole="progressbar" accessibilityLabel={`${name.title} download progress`} accessibilityValue={{ min: 0, max: 100, now: percent }}><ProgressBar value={item.progress} onArt /></View>
        {[name.detail, ...paths(item, job), outcome(job)].filter(Boolean).map(line => <Text key={line} style={[s.dim, { marginTop: 6 }]}>{line}</Text>)}
      </>);
    })}
    {listError ? <Text accessibilityLiveRegion="polite" style={[t.muted, { marginBottom: 10 }, !reconnecting && { color: colors.warn }]}>{listError}</Text> : null}
    {done.length ? <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: showDone }} accessibilityLabel={`Done, ${done.length}`} onPress={() => setShowDone(!showDone)} style={s.doneHeader}>
        <Text style={t.sectionTitle}>Done</Text><View style={t.row}><Text style={t.dim}>{done.length}</Text><View style={{ transform: [{ rotate: showDone ? '-90deg' : '90deg' }] }}><Icon name="chevron" size={16} /></View></View>
      </Pressable>
      {showDone && done.map(item => {
        const name = releaseName(item.name), job = jobs.find(row => row.hash === item.hash);
        return <View key={item.hash} style={s.doneRow}>
          <View style={{ flex: 1, gap: 3 }}><Text style={t.text}>{name.title}</Text>
            {[[transferLabel(item.state, item.progress), name.detail].filter(Boolean).join(' · '), ...paths(item, job), outcome(job)].filter(Boolean).map(line => <Text key={line} style={t.dim}>{line}</Text>)}</View>
          <IconButton name="trash" label={`Remove ${name.title} from downloads`} onPress={() => onRemove(item.hash, name.title)} />
        </View>;
      })}
    </View> : null}
  </View>;
}
const s = themed(() => StyleSheet.create({
  card: { borderRadius: 16, marginBottom: 14, minHeight: 150 },
  top: { paddingLeft: 16, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 10 },
  body: { padding: 16, paddingTop: 10 },
  art: { color: overArt.text, fontFamily: fonts.medium, fontSize: 12 }, mono: { fontFamily: fonts.mono },
  title: { color: overArt.text, fontFamily: fonts.medium, fontSize: 14 },
  dim: { color: overArt.dim, fontFamily: fonts.regular, fontSize: 12, lineHeight: 18 },
  retry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, marginTop: 10, borderRadius: 999, borderWidth: 1, borderColor: overArt.rule },
  refresh: { minHeight: 44, justifyContent: 'center' },
  doneHeader: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  doneRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.hairline },
}));
