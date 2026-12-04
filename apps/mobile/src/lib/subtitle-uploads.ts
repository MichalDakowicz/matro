// The phone's subtitle upload queue: one per account, files copied into app storage until the server takes them.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import type { MatroUser } from '../../../../packages/core/client/server';
import { toVtt } from '../../../../packages/core/client/subtitle-vtt.js';
import { uploadSubtitle } from './admin';
import { changeSavedSubtitles, savedCaption, savedTitle } from './offline';
import { attachSubtitle, captionIndex, detachSubtitle, localSubtitleId, reconcileSubtitle } from './offline-subtitles';
import { recoveryScope } from './offline-storage';
import { createSubtitleQueue, type SubtitleLabel, type SubtitleUpload } from './subtitle-queue';

const queues = new Map<string, ReturnType<typeof createSubtitleQueue>>();
const asFile = (uri: string) => { const file = new File(uri); return { name: file.name, size: file.size, arrayBuffer: async () => (await file.bytes()).buffer as ArrayBuffer }; };

export function subtitleQueue(base: string, user: MatroUser) {
  const scope = recoveryScope(base, user);
  let queue = queues.get(scope);
  if (!queue) {
    queue = createSubtitleQueue({
      storage: AsyncStorage, storageKey: `matro:subtitle-uploads:${scope}`,
      send: ({ itemId, uri, fileName, label }) => uploadSubtitle(base, itemId, { ...asFile(uri), name: fileName }, label, { queued: true }),
      sent: (upload, result) => reconcileSaved(base, user, upload, (result as { subtitle?: { id: number; language: string; name: string; kind?: string } } | null)?.subtitle),
      dropped: upload => reconcileSaved(base, user, upload),
      forget: uri => { try { new File(uri).delete(); } catch { /* Already gone. */ } },
    });
    queues.set(scope, queue);
  }
  return queue;
}

/** Once the server has an upload (or the person discarded it) the local copy on the saved title is swapped for the server's track or removed. */
async function reconcileSaved(base: string, user: MatroUser, { itemId, localId }: SubtitleUpload, server?: { id: number; language: string; name: string; kind?: string }) {
  if (localId === undefined) return;
  const saved = server && await savedTitle(base, user, itemId), vtt = saved ? await savedCaption(saved, captionIndex(localId)) : '';
  await changeSavedSubtitles(base, user, itemId, server
    ? { edit: info => reconcileSubtitle(info, localId, server), write: vtt ? { [captionIndex(server.id)]: vtt } : {}, remove: [captionIndex(localId)] }
    : { edit: info => detachSubtitle(info, localId), remove: [captionIndex(localId)] });
}

/** An SRT or VTT on a saved title also goes into the saved copy, so the offline player lists and plays it at once. */
async function attachLocal(base: string, user: MatroUser, itemId: string, picked: File, label: SubtitleLabel) {
  const vtt = toVtt(await picked.text(), picked.name), saved = vtt ? await savedTitle(base, user, itemId) : undefined;
  if (!vtt || !saved) return undefined;
  const id = localSubtitleId(saved.info);
  const done = await changeSavedSubtitles(base, user, itemId, { edit: info => attachSubtitle(info, { id, language: label.language, name: label.name, kind: label.kind }), write: { [captionIndex(id)]: vtt } });
  return done ? id : undefined;
}

/** Copies the picked file into app storage, since the picker's copy may not outlive the app, and queues it. */
export async function queueSubtitle(base: string, user: MatroUser, itemId: string, picked: File, label: SubtitleLabel) {
  const dir = new Directory(Paths.document, 'matro-subtitle-uploads');
  dir.create({ idempotent: true, intermediates: true });
  const copy = new File(dir, `${Date.now()}-${picked.name}`);
  picked.copy(copy);
  const localId = await attachLocal(base, user, itemId, picked, label);
  try { await subtitleQueue(base, user).enqueue({ itemId, uri: copy.uri, fileName: picked.name, size: picked.size, label, localId }); }
  catch (error) {
    try { copy.delete(); } catch { /* Nothing to clean up. */ }
    if (localId !== undefined) await reconcileSaved(base, user, { itemId, localId } as SubtitleUpload).catch(() => {});
    throw error;
  }
}

/** Uploads now when the server answers, queues otherwise. Returns what the person should be told. */
export async function addSubtitle(base: string, user: MatroUser, offline: boolean, itemId: string, picked: File, label: SubtitleLabel): Promise<'sent' | 'queued'> {
  if (!offline) {
    try { await uploadSubtitle(base, itemId, picked, label); return 'sent'; }
    catch (error) { if ((error as { status?: number }).status) throw error; }
  }
  await queueSubtitle(base, user, itemId, picked, label);
  return 'queued';
}
