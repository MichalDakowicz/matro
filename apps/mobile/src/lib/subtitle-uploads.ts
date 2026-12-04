// The phone's subtitle upload queue: one per account, files copied into app storage until the server takes them.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import type { MatroUser } from '../../../../packages/core/client/server';
import { uploadSubtitle } from './admin';
import { recoveryScope } from './offline-storage';
import { createSubtitleQueue, type SubtitleLabel } from './subtitle-queue';

const queues = new Map<string, ReturnType<typeof createSubtitleQueue>>();
const asFile = (uri: string) => { const file = new File(uri); return { name: file.name, size: file.size, arrayBuffer: async () => (await file.bytes()).buffer as ArrayBuffer }; };

export function subtitleQueue(base: string, user: MatroUser) {
  const scope = recoveryScope(base, user);
  let queue = queues.get(scope);
  if (!queue) {
    queue = createSubtitleQueue({
      storage: AsyncStorage, storageKey: `matro:subtitle-uploads:${scope}`,
      send: async ({ itemId, uri, fileName, label }) => { const file = asFile(uri); await uploadSubtitle(base, itemId, { ...file, name: fileName }, label); },
      forget: uri => { try { new File(uri).delete(); } catch { /* Already gone. */ } },
    });
    queues.set(scope, queue);
  }
  return queue;
}

/** Copies the picked file into app storage, since the picker's copy may not outlive the app, and queues it. */
export async function queueSubtitle(base: string, user: MatroUser, itemId: string, picked: File, label: SubtitleLabel) {
  const dir = new Directory(Paths.document, 'matro-subtitle-uploads');
  dir.create({ idempotent: true, intermediates: true });
  const copy = new File(dir, `${Date.now()}-${picked.name}`);
  picked.copy(copy);
  try { await subtitleQueue(base, user).enqueue({ itemId, uri: copy.uri, fileName: picked.name, size: picked.size, label }); }
  catch (error) { try { copy.delete(); } catch { /* Nothing to clean up. */ } throw error; }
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
