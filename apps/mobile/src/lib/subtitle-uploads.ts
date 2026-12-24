// The phone's subtitle upload queue: one per account, files copied into app storage until the server takes them.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { mediaHeaders, type Info, type MatroUser } from '../../../../packages/core/client/server';
import { toVtt } from '../../../../packages/core/client/subtitle-vtt.js';
import { fetchWithDeadline } from '../../../../packages/core/client/offline-rules.js';
import { addedPatch } from '../../../../packages/core/client/track-preferences.js';
import { uploadSubtitle } from './admin';
import { updateWatchOptions } from './server';
import { cachedLibrary, rememberPreferences, stopWaiting, waitForUpload, waitingTitle } from './storage';
import { subtitleFileProblem } from './names';
import { changeSavedSubtitles, savedTitle, savedTitles } from './offline';
import { attachSubtitle, detachSubtitle, dropSubtitles, keepServerSubtitle, reconcileSubtitle, unlisted } from './offline-subtitles';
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
      sent: async ({ itemId, key, local }, server) => {
        if (!server) return;
        // The choice moves to the server's id first: if this is cut off, it runs again and the copy still has what it points at.
        const title = local === undefined ? undefined : await waitingTitle(base, user, itemId, local);
        if (title) {
          // Queued for the server before the file stops waiting, so the choice is never in neither place.
          await rememberPreferences(base, user, { tracks: { [title]: addedPatch(itemId, { uploadId: server.id }) } });
          const cached = await cachedLibrary(base);
          // A failed send stays queued and goes out with the next library.
          if (cached?.user.id === user.id) await updateWatchOptions(base, cached, { preferences: { tracks: {} } }).catch(() => {});
        }
        await changeSavedSubtitles(base, user, itemId, (info, caption) => reconcileSubtitle(info, key, server, caption));
      },
      dropped: async ({ itemId, key, local }) => {
        await changeSavedSubtitles(base, user, itemId, info => detachSubtitle(info, key));
        const title = local === undefined ? undefined : await waitingTitle(base, user, itemId, local);
        if (title) await stopWaiting(base, user, itemId, title);
      },
      forget: uri => { try { new File(uri).delete(); } catch { /* Already gone. */ } },
    });
    queues.set(scope, queue);
  }
  return queue;
}

/** Copies the picked file into app storage, since the picker's copy may not outlive the app, and queues it.
 * An SRT or VTT on a saved title also goes into the saved copy, so the offline player lists and plays it at once.
 * It is chosen for that film or episode at once, under `title` (the show's entry), by the temporary id returned. */
export async function queueSubtitle(base: string, user: MatroUser, itemId: string, picked: File, label: SubtitleLabel, title: string) {
  const problem = subtitleFileProblem(picked.name, picked.size);
  if (problem) throw new Error(problem);
  const vtt = toVtt(await picked.text(), picked.name);
  // Marks the choice, and the track in a saved copy if there is one, until the upload has the server's id.
  const taken = (await savedTitle(base, user, itemId).catch(() => undefined))?.info.uploaded ?? [];
  let local: number;
  do local = -(1 + Math.floor(Math.random() * 1_000_000)); while (taken.some(track => track.id === local));
  await subtitleQueue(base, user).add({ accountId: user.id, itemId, fileName: picked.name, size: picked.size, label, local }, async ({ key, uri }) => {
    await waitForUpload(base, user, itemId, title, local);
    if (vtt) await changeSavedSubtitles(base, user, itemId, info => attachSubtitle(info, key, { id: local, language: label.language, name: label.name, kind: label.kind }, vtt));
    // Last: a whole file is what tells an interrupted add that the steps above were done.
    folder().create({ idempotent: true, intermediates: true });
    await picked.copy(new File(uri));
  });
  return local;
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

/** A subtitle deleted on the server leaves every copy saved on this phone. */
export async function forgetOnPhone(base: string, user: MatroUser, subtitleId: number) {
  for (const { id } of await savedTitles(base, user)) await changeSavedSubtitles(base, user, id, info => dropSubtitles(info, track => track.id === subtitleId));
}
/** A saved copy keeps only the added subtitles its server still lists. Negative ids are files still waiting to be uploaded. */
export async function dropUnlisted(base: string, user: MatroUser, itemId: string, server: Info) {
  await changeSavedSubtitles(base, user, itemId, info => dropSubtitles(info, unlisted(server)));
}

/** Uploads now when the server answers, queues otherwise. Returns what the person should be told. */
export async function addSubtitle(base: string, user: MatroUser, offline: boolean, itemId: string, picked: File, label: SubtitleLabel, title: string): Promise<{ result: 'sent' | 'queued'; id?: number; track?: AddedTrack; local?: number }> {
  if (!offline) {
    const signal = uploadSession.signal();
    try {
      const track: AddedTrack | undefined = (await uploadSubtitle(base, itemId, picked, label, { accountId: user.id, signal }))?.subtitle;
      if (track) await keepOnPhone(base, user, itemId, track);
      return { result: 'sent', id: track?.id, track };
    }
    catch (error) { if ((error as { status?: number }).status || signal.aborted) throw error; }
  }
  const local = await queueSubtitle(base, user, itemId, picked, label, title);
  uploadSession.retry.reset();
  return { result: 'queued', local };
}
