import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { episodeLabel } from '../../../../packages/core/client/download-text.js';
import { isSent, type Release, type SeasonDownload, type SendBody } from '../lib/download-state';
import { seedText } from '../lib/release-groups';
import { plural } from '../lib/text';
import type { Downloads } from '../lib/useDownloads';
import { colors, fonts, themed } from '../theme';
import { Chip, Pill, styles as t } from './Matro';

export const DOWNLOAD_LABEL = 'Download to the server';
export type RowType = 'movie' | 'show' | 'group';

function releaseText(item: Release, type: RowType) {
  const codec = item.codec?.toUpperCase();
  const counts = [item.size, seedText(item.seeds), item.peers == null ? '' : plural(item.peers, 'peer')];
  if (type === 'movie') return { title: [item.quality, item.type, codec].filter(Boolean).join(' · '), lines: [counts.filter(Boolean).join(' · ')] };
  if (type === 'show') return { title: [episodeLabel({ ...item, downloadKind: 'show' }, { seriesIndex: true }), item.quality, codec].filter(Boolean).join(' · '), lines: [item.title, counts.filter(Boolean).join(' · ')] };
  const hints = [item.audioHint, item.subtitleHint].filter(Boolean).join(' · ');
  return { title: [episodeLabel(item), item.quality === 'Unknown' ? 'Resolution unknown' : item.quality].filter(Boolean).join(' · '), lines: [item.releaseTitle, [item.provider, ...counts].filter(Boolean).join(' · '), hints && `${hints} (release label, unverified)`] };
}

type RowProps = { title: string; lines: (string | undefined)[]; label: string; disabled: boolean; onPress: () => void; note?: string; children?: React.ReactNode };
/** On a phone the button sits under the text, so long release names get the whole width. */
function Row({ title, lines, label, disabled, onPress, note, children }: RowProps) {
  const stacked = useWindowDimensions().width <= 500;
  return <View style={[s.row, !stacked && s.wide]}>
    <View style={[{ gap: 5 }, !stacked && { flex: 1 }]}>
      <Text style={[t.text, { fontFamily: fonts.medium }]}>{title}</Text>
      {lines.filter(Boolean).map((line, index) => <Text key={index} style={t.dim}>{line}</Text>)}
      {children}
    </View>
    <View style={{ gap: 6, alignItems: 'flex-start' }}><Pill label={label} compact disabled={disabled} onPress={onPress} />{note ? <Text accessibilityLiveRegion="polite" style={t.muted}>{note}</Text> : null}</View>
  </View>;
}

type RowsProps = { releases: Release[]; type: RowType; downloads: Downloads; notes: Record<string, string>; blocked?: boolean; kinds: Record<string, string>; onKind: (id: string, kind: string) => void; onSend: (release: Release) => void };
export function ReleaseRows({ releases, type, downloads, notes, blocked, kinds, onKind, onSend }: RowsProps) {
  const storage = downloads.config?.server?.storage;
  return <>{releases.map(item => {
    const id = item.selectionId || item.hash || '', pending = downloads.sending.has(id), added = isSent(downloads.sent, item);
    const { title, lines } = releaseText(item, type);
    const folder = item.downloadKind === 'movie' ? storage?.movieRoot : storage?.showRoot;
    return <Row key={id} title={title} lines={lines} note={notes[id]} label={pending ? 'Sending…' : added ? 'Added' : DOWNLOAD_LABEL} disabled={!downloads.config?.server || !!blocked || pending || added} onPress={() => onSend(item)}>
      {type !== 'group' ? null : item.canChooseDownloadKind
        ? <View accessibilityRole="radiogroup" accessibilityLabel="Save as" style={[t.row, { flexWrap: 'wrap' }]}><Text style={t.dim}>Save as</Text>{[['show', 'Series'], ['movie', 'Movie']].map(([value, label]) => <Chip small key={value} label={label} selected={(kinds[id] || 'show') === value} onPress={() => onKind(id, value)} />)}</View>
        : <Text accessibilityHint={folder} style={t.dim}>{item.downloadKind === 'movie' ? 'Movie folder' : 'Series folder'}</Text>}
    </Row>;
  })}</>;
}

type SeasonProps = { data: SeasonDownload | null; notice: string; downloads: Downloads; busy: boolean; onSend: (body: SendBody) => void; onOlder: (page: number) => void };
export function SeasonBlock({ data, notice, downloads, busy, onSend, onOlder }: SeasonProps) {
  const packs = data?.packs ?? (data?.pack ? [data.pack] : []);
  const batch = data?.batch;
  const code = data ? `Season ${data.season}${data.from ? ` from episode ${data.from}` : ''}` : '';
  const render = (key: string, quality: string, lines: (string | undefined)[], body: SendBody, added: boolean) => {
    const pending = downloads.sending.has(key);
    return <Row key={key} title={`${code} · ${quality}`} lines={lines}
      label={pending ? 'Sending…' : added ? body.seasonDownloadId ? 'Queued' : 'Added' : data?.from ? 'Download episodes to the server' : 'Download season to the server'}
      disabled={!downloads.config?.server || busy || pending || added} onPress={() => onSend(body)} />;
  };
  return <View style={{ gap: 10 }}>
    {notice ? <Text accessibilityLiveRegion="polite" style={t.muted}>{notice}</Text> : null}
    {data && (packs.length ? packs.map(pack => render(
      pack.packId || pack.selectionId || pack.hash || '', pack.quality,
      [pack.title, [pack.provider, pack.size, seedText(pack.seeds), pack.verified && plural(data.expected, 'verified episode')].filter(Boolean).join(' · ')],
      pack.packId ? { seasonPackId: pack.packId } : pack.selectionId ? { selectionId: pack.selectionId } : { hash: pack.hash },
      isSent(downloads.sent, pack)
    )) : batch ? render(batch.id, batch.quality, [`${batch.count} episodes from ${batch.group} · up to two transfers at a time`],
      { seasonDownloadId: batch.id }, downloads.sent.has(batch.id))
      : <Text style={t.dim}>{data.expected ? `No full-season pack found. Found ${data.coverage} of ${data.expected} episodes from a matching release group for ${code}.` : `No numbered episodes are listed for ${code}.`}</Text>)}
    {data?.warning ? <Text style={t.dim}>{data.warning}</Text> : null}
    {data?.nextPage ? <Pill label="Search older releases for this season" compact disabled={busy} onPress={() => onOlder(data.nextPage!)} style={{ alignSelf: 'flex-start' }} /> : null}
  </View>;
}
const s = themed(() => StyleSheet.create({
  row: { gap: 10, paddingVertical: 14, borderTopWidth: 1, borderTopColor: colors.hairline },
  wide: { flexDirection: 'row', alignItems: 'center', gap: 14 },
}));
