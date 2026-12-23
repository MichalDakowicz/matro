// The phone's subtitle upload queue: one per account, files copied into app storage until the server takes them.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { mediaHeaders, type MatroUser } from '../../../../packages/core/client/server';
import { toVtt } from '../../../../packages/core/client/subtitle-vtt.js';
import { fetchWithDeadline } from '../../../../packages/core/client/offline-rules.js';
import { uploadSubtitle } from './admin';
import { subtitleFileProblem } from './names';
import { changeSavedSubtitles, savedTitle } from './offline';
import { attachSubtitle, detachSubtitle, keepServerSubtitle, reconcileSubtitle } from './offline-subtitles';
import type { AddedTrack } from './find-subtitles';
import { recoveryScope } from './offline-storage';
import { createSubtitleQueue, type SubtitleLabel } from './subtitle-queue';
import { uploadSession } from './upload-session';

const queues = new Map<string, ReturnType<typeof createSubtitleQueue>>();
const folder = () => new Directory(Paths.document, 'matro-subtitle-uploads');
const asFile = (uri: string) => { const file = new File(uri); return { name: file.name, size: file.size, arrayBuffer: async () => (await file.bytes()).buffer as ArrayBuffer }; };

export function subtitleQueue(base: string, user: MatroUser) {
  const scope = recoveryScope(base, user);
  let queue = queues.get(scope);
  if (!queue) {
    queue = createSubtitleQueue({
      storage: AsyncStorage, storageKey: `matro:subtitle-uploads:${scope}`, session: uploadSession.signal,
      send: ({ accountId, itemId, uri, fileName, label }, signal) => uploadSubtitle(base, itemId, { ...asFile(uri), name: fileName }, label, { queued: true, accountId, signal }),
      uriFor: (key, fileName) => new File(folder(), `${key}-${fileName}`).uri,
      intact: ({ uri, size }) => { const file = new File(uri); return file.exists && file.size === size; },
      sent: async ({ itemId, key }, server) => { if (server) await changeSavedSubtitles(base, user, itemId, (info, caption) => reconcileSubtitle(info, key, server, caption)); },
      dropped: async ({ itemId, key }) => { await changeSavedSubtitles(base, user, itemId, info => detachSubtitle(info, key)); },
      forget: uri => { try { new File(uri).delete(); } catch { /* Already gone. */ } },
    });
    queues.set(scope, queue);
  }
  return queue;
}

/** Copies the picked file into app storage, since the picker's copy may not outlive the app, and queues it.
 * An SRT or VTT on a saved title also goes into the saved copy, so the offline player lists and plays it at once. */
export async function queueSubtitle(base: string, user: MatroUser, itemId: string, picked: File, label: SubtitleLabel) {
  const problem = subtitleFileProblem(picked.name, picked.size);
  if (problem) throw new Error(problem);
  const vtt = toVtt(await picked.text(), picked.name);
  await subtitleQueue(base, user).add({ accountId: user.id, itemId, fileName: picked.name, size: picked.size, label }, async ({ key, uri }) => {
    folder().create({ idempotent: true, intermediates: true });
    await picked.copy(new File(uri));
    if (vtt) await changeSavedSubtitles(base, user, itemId, info => attachSubtitle(info, key, { language: label.language, name: label.name, kind: label.kind }, vtt));
  });
}

/** Gives a subtitle the server just added to the copy of the title saved on this phone. False only when there is a copy and it did not get it. */
export async function keepOnPhone(base: string, user: MatroUser, itemId: string, track: AddedTrack) {
  try {
    if (!await savedTitle(base, user, itemId)) return true;
    const headers = { 'x-matro': '1', 'x-matro-client': 'native', ...await mediaHeaders(base) };
    const vtt = await fetchWithDeadline(signal => fetch(`${base}/api/items/${encodeURIComponent(itemId)}/subtitles/u${track.id}`, { headers, signal }),
      async response => response.ok ? response.text() : undefined, { requestMs: 35000, bodyMs: 35000 });
    if (vtt === undefined) return false;
    await changeSavedSubtitles(base, user, itemId, info => keepServerSubtitle(info, track, vtt));
    return true;
  } catch { return false; }
}

/** Uploads now when the server answers, queues otherwise. Returns what the person should be told. */
export async function addSubtitle(base: string, user: MatroUser, offline: boolean, itemId: string, picked: File, label: SubtitleLabel): Promise<{ result: 'sent' | 'queued'; id?: number }> {
  if (!offline) {
    const signal = uploadSession.signal();
    try { const uploaded = await uploadSubtitle(base, itemId, picked, label, { accountId: user.id, signal }); return { result: 'sent', id: uploaded?.subtitle?.id }; }
    catch (error) { if ((error as { status?: number }).status || signal.aborted) throw error; }
  }
  await queueSubtitle(base, user, itemId, picked, label);
  uploadSession.retry.reset();
  return { result: 'queued' };
}
