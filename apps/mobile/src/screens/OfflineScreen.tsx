import { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Platform, Text, View, useWindowDimensions } from 'react-native';
import { Paths } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { activeDownloads, cancelBatch, canResumeDownload, isSaved, loadWifiOnly, pauseBatch, pauseOffline, pendingInQueueOrder, removeOffline, resumeBatch, savedBytes, savedTitles, setWifiOnly, waitingForWifi, watchOffline, type OfflineRecord } from '../lib/offline';
import { WIFI_WAIT } from '../lib/offline-network';
import { saveStatus } from '../lib/save-status';
import { useSubtitleUploads } from '../lib/useSubtitleUploads';
import { SAVED_COPY, SUBTITLE_UPLOAD_COPY, capReached, removeBody, subtitleUploadsWaiting } from '../../../../packages/core/client/offline-copy.js';
import { meterFill, totalSavedBytes } from '../lib/storage-meter';
import { formatBytes as size } from '../../../../packages/core/client/media-text.js';
import type { Item, Library } from '../lib/server';
import { groupLibrary, metadataFor, nameFor, titleKey } from '../../../../packages/core/client/library';
import { BackRow } from '../components/BackRow';
import { IconButton, MediaArt, Pill, ProgressBar, styles as t } from '../components/Matro';
import { batchesOf, type SmartSettings } from '../../../../packages/core/client/smart-plan.js';
import { offlineRows } from '../../../../packages/core/client/offline-rows.js';
import { SmartSaves } from '../components/SmartSaves';
import { PosterCard, type ArtProps } from '../components/LibraryParts';
import { useSceneActive } from '../theme';
import { SwitchRow } from '../player/sheetParts';
import { failure, plainNotice } from '../lib/network-errors';

const shelvesOf = [{ kind: 'show', title: 'Shows' }, { kind: 'movie', title: 'Movies' }];
// Saved titles are browsed like the rest of the library (posters grouped into shows and movies); only
// downloads that are still running, waiting or paused are listed as rows above them.
export default function OfflineScreen({ data, offline, smart, onResume, onOpenTitle, onRemoved, ...art }: ArtProps & {
  data: Library & { catalogIds?: string[] }; offline: boolean; smart: { settings: SmartSettings; capped: number; onCap: (bytes: number | null) => void; onStop: (key: string) => void }; onResume: (id: string) => void; onOpenTitle: (items: Item[]) => void; onRemoved: () => void;
}) {
  const base = art.base, user = data.user;
  const insets = useSafeAreaInsets(), { width } = useWindowDimensions(), columns = Math.max(3, Math.floor((width - 24) / 108)), cardWidth = (width - 36 - (columns - 1) * 12) / columns;
  const [records, setRecords] = useState<OfflineRecord[]>([]);
  const [jobs, setJobs] = useState(() => activeDownloads(base, user));
  const [error, setError] = useState(''), playerUp = useSceneActive();
  const { uploads, retry: retryUpload, discard: discardUpload } = useSubtitleUploads(base, user);
  const listed = uploads.filter(upload => !upload.preparing && !upload.done), waiting = listed.filter(upload => !upload.error).length;
  const [wifiOnly, setWifiPreference] = useState<boolean | null>(null);
  useEffect(() => {
    if (playerUp) return; // download progress would re-render this hidden screen under the player; it refreshes on return
    let run = 0;
    const refresh = () => {
      const current = ++run;
      setJobs(activeDownloads(base, user).map(job => ({ ...job })));
      void savedTitles(base, user).then(list => { if (current === run) setRecords(list); }).catch(() => {});
    };
    refresh();
    const unsubscribe = watchOffline(refresh);
    return () => { run++; unsubscribe(); };
  }, [base, user.accountKey, user.id, user.username, playerUp]);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let active = true;
    void loadWifiOnly(base, user).then(enabled => { if (active) setWifiPreference(enabled); })
      .catch(error => { if (active) setError(failure(error)); });
    return () => { active = false; };
  }, [base, user.accountKey, user.id, user.username]);
  const free = (() => { try { return Paths.availableDiskSpace; } catch { return 0; } })();
  const downloads = pendingInQueueOrder(records);
  const resumableBatches = new Set(downloads.flatMap(record => record.batch && record.paused && canResumeDownload(record) ? [record.batch] : []));
  const { done, saved, unavailable, bytes } = useMemo(() => {
    const catalog = new Set(data.catalogIds ?? data.items.map(item => item.id));
    const done = new Set(records.filter(isSaved).map(record => record.id));
    return {
      done,
      saved: groupLibrary(data.items.filter(item => done.has(item.id))),
      unavailable: records.filter(record => (
        !catalog.has(record.id) || record.unreadable || (record.complete && !done.has(record.id))
      )),
      bytes: totalSavedBytes(records, savedBytes),
    };
  }, [records, data.items, data.catalogIds]);
  const unavailableIds = new Set(unavailable.map(record => record.id));
  const rows = offlineRows(downloads, jobs, job => job.id).filter(row => !unavailableIds.has(row.id));
  const names = useMemo(() => Object.fromEntries(groupLibrary(data.items).filter(group => group[0].kind === 'show').map(group => [titleKey(group[0]), nameFor(data, group[0])])), [data.items, data.metadata]);
  const fail = (e: unknown) => setError(failure(e, 'Could not change this batch.'));
  const changeWifi = (enabled: boolean) => {
    setWifiPreference(enabled);
    void setWifiOnly(base, user, enabled).catch(async error => {
      fail(error);
      setWifiPreference(await loadWifiOnly(base, user).catch(() => null));
    });
  };
  const wifiWaiting = waitingForWifi(base, user);
  const cancel = (id: string) => Alert.alert(SAVED_COPY.cancelBatchTitle, SAVED_COPY.cancelBatchBody, [
    { text: SAVED_COPY.keepGoing, style: 'cancel' }, { text: SAVED_COPY.cancelBatch, style: 'destructive', onPress: () => void cancelBatch(base, user, id).then(onRemoved).catch(fail) },
  ]);
  const remove = (id: string) => void removeOffline(base, user, id).then(onRemoved).catch(e => setError(failure(e)));
  const cancelDownload = (id: string) => void removeOffline(base, user, id, { cancel: true }).then(onRemoved).catch(fail);
  const confirmRemove = (id: string, name: string) => Alert.alert(SAVED_COPY.removeTitle, removeBody(name), [
    { text: SAVED_COPY.cancel, style: 'cancel' }, { text: SAVED_COPY.remove, style: 'destructive', onPress: () => remove(id) },
  ]);
  const shelves = shelvesOf.map(shelf => ({ ...shelf, groups: saved.filter(items => items[0].kind === shelf.kind) })).filter(shelf => shelf.groups.length);
  const savedSize = size(bytes), freeSize = size(free);
  return <FlatList data={rows} keyExtractor={row => row.id} contentContainerStyle={{ paddingTop: insets.top + 16, paddingBottom: insets.bottom + 100, paddingHorizontal: 18, gap: 14 }}
    ListHeaderComponent={<View style={{ gap: 8 }}><BackRow /><Text style={t.heading}>{SAVED_COPY.title}</Text><Text style={t.dim}>{done.size} saved · {savedSize} on this device</Text>{free > 0 ? <View accessible accessibilityLabel={`Saved titles use ${savedSize}. ${freeSize} free on this phone.`} style={{ gap: 6, marginTop: 2 }}><ProgressBar value={meterFill(bytes, free)} /><Text style={t.dim}>{freeSize} free on this phone</Text></View> : null}
      {Platform.OS === 'android' && <SwitchRow label="Only download on Wi-Fi" value={wifiOnly === true} disabled={wifiOnly === null} onChange={changeWifi} />}
      {error ? <Text style={t.text}>{error}</Text> : null}{smart.capped > 0 && !offline ? <Text style={t.dim}>{capReached(smart.capped)}</Text> : null}<SmartSaves settings={smart.settings} names={names} batches={batchesOf(downloads, 1)} resumableBatches={resumableBatches} offline={offline} onCap={smart.onCap} onStop={smart.onStop} onPause={id => void pauseBatch(base, user, id).catch(fail)} onResume={id => void resumeBatch(base, user, id).catch(fail)} onCancel={cancel} /></View>}
    ListFooterComponent={<View style={{ gap: 26, marginTop: 14 }}>
      {waiting > 0 && <Text accessibilityLiveRegion="polite" style={t.dim}>{subtitleUploadsWaiting(waiting)}</Text>}
      {listed.map(upload => <View key={upload.key} style={{ gap: 8 }}>
        <Text style={t.text} numberOfLines={1}>{upload.fileName || SUBTITLE_UPLOAD_COPY.fallbackName}</Text>
        {upload.error ? <Text style={t.dim}>{plainNotice(upload.error)}</Text> : null}
        <View style={[t.row, { gap: 8 }]}>
          <Pill label={SUBTITLE_UPLOAD_COPY.retry} compact disabled={offline} onPress={() => retryUpload(upload.key)} />
          <Pill label={SUBTITLE_UPLOAD_COPY.discard} compact onPress={() => discardUpload(upload.key)} />
        </View>
      </View>)}
      {shelves.map(shelf => <View key={shelf.kind}>
        <View style={t.sectionHeading}><Text style={t.sectionTitle}>{shelf.title}</Text><Text style={t.dim}>{shelf.groups.length}</Text></View>
        {/* shortcut: every saved poster is mounted (no virtualization), fine for a phone's worth of saves; move to a grid FlatList if saves reach hundreds. */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>{shelf.groups.map(items => <PosterCard key={items[0].groupId || items[0].id} {...art} data={data} items={items} width={cardWidth} onPress={() => onOpenTitle(items)} />)}</View>
      </View>)}
      {!!unavailable.length && <View>
        <View style={t.sectionHeading}><Text style={t.sectionTitle}>Unavailable</Text><Text style={t.dim}>{unavailable.length}</Text></View>
        {unavailable.map(record => {
          const recordSize = size(savedBytes(record) || undefined);
          return <View key={record.id} style={{ gap: 8, paddingVertical: 10 }}>
            <Text style={t.text}>{record.title || data.items.find(item => item.id === record.id)?.title || record.id}</Text>
            {!record.unreadable && recordSize ? <Text style={t.dim}>{recordSize} on this device</Text> : null}
            {record.error ? <Text style={t.dim}>{plainNotice(record.error)}</Text> : null}
            <View style={t.row}><Pill label="Remove" compact onPress={() => record.unreadable ? confirmRemove(record.id, record.title || record.id) : remove(record.id)} /></View>
          </View>;
        })}
      </View>}
      {!shelves.length && !rows.length && !unavailable.length ? <Text style={t.muted}>{SAVED_COPY.empty}</Text> : null}
    </View>}
    renderItem={({ item: { id, record, job } }) => {
      const percent = job?.size ? job.have / job.size : job?.prepared ?? 0;
      const queued = record?.state === 'queued' && !record.paused && !record.error;
      const networkPaused = wifiWaiting && !record?.paused;
      const recordSize = size(record?.size || undefined);
      const status = saveStatus({ job, record, offline, wifiWait: networkPaused ? WIFI_WAIT : undefined });
      const item = data.items.find(entry => entry.id === id), name = job?.title || record?.title || item?.title || '';
      return <View style={{ flexDirection: 'row', gap: 14, paddingVertical: 10 }}>
        <MediaArt {...art} path={item ? metadataFor(data, item).poster : undefined} artKey={item ? titleKey(item) : name} title={name} style={{ width: 56, height: 84, borderRadius: 6 }} />
        <View style={{ flex: 1, gap: 8 }}><Text style={t.text} numberOfLines={2}>{name}</Text>
        <Text style={t.dim}>{status}{!job && record && recordSize ? ` · ${size(savedBytes(record))} of ${recordSize}` : ''}</Text>
        {!job && record?.error && !record.capped ? <Text style={t.dim}>{plainNotice(record.error)}</Text> : null}
        {!!job && (!!job.size || job.prepared !== null) && <ProgressBar value={percent} />}
        <View style={[t.row, { gap: 8 }]}>
          {job || networkPaused ? <Pill label="Pause" compact onPress={() => void pauseOffline(base, user, id).catch(e => setError(failure(e)))} /> : queued ? <Pill label="Cancel" compact onPress={() => cancelDownload(id)} /> : <>
            <Pill label="Resume" compact primary disabled={offline || !canResumeDownload(record)} onPress={() => onResume(id)} />
            {done.has(id) ? <Pill label="Cancel" compact onPress={() => cancelDownload(id)} /> : <IconButton name="trash" label={`Remove ${name}`} onPress={() => confirmRemove(id, name)} />}
          </>}
        </View></View></View>;
    }} />;
}
