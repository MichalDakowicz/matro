// Subtitles added on this phone to a saved title. A local track has a negative id, so its caption index
// (100_000_000 + id) never meets a server upload, and it remembers which queued upload it came from.
import type { Info } from '../../../../packages/core/client/server';
import { uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';

export type UploadedTrack = Info['uploaded'][number] & { upload?: string };
type Server = Info['uploaded'][number];

const local = (info: Info, key: string) => (info.uploaded as UploadedTrack[]).find(track => track.upload === key);
const without = (info: Info, id: number): Info => ({ ...info, uploaded: info.uploaded.filter(track => track.id !== id) });

export function attachSubtitle(info: Info, key: string, label: Omit<Server, 'id'>, vtt: string, random: () => number = Math.random) {
  let id: number;
  do id = -(1 + Math.floor(random() * 1_000_000)); while (info.uploaded.some(track => track.id === id));
  const track: UploadedTrack = { ...label, id, upload: key };
  return { info: { ...info, uploaded: [...info.uploaded, track] }, write: { [uploadSubtitleIndex(id)]: vtt } };
}
export function detachSubtitle(info: Info, key: string) {
  const track = local(info, key);
  return track ? { info: without(info, track.id), remove: [uploadSubtitleIndex(track.id)] } : null;
}
/** The server's track replaces the local one, so the subtitles are listed once. */
export async function reconcileSubtitle(info: Info, key: string, server: Server, caption: (index: number) => Promise<string>) {
  const track = local(info, key);
  if (!track) return null;
  const vtt = await caption(uploadSubtitleIndex(track.id)), rest = without(without(info, track.id), server.id);
  const write: Record<number, string> = vtt ? { [uploadSubtitleIndex(server.id)]: vtt } : {};
  return { info: { ...rest, uploaded: [...rest.uploaded, server] }, write, remove: [uploadSubtitleIndex(track.id)] };
}
/** A subtitle the server already has, such as one found online, joins the saved copy once. */
export function keepServerSubtitle(info: Info, server: Server, vtt: string) {
  return { info: { ...info, uploaded: [...without(info, server.id).uploaded, server] }, write: { [uploadSubtitleIndex(server.id)]: vtt } };
}
/** Takes subtitles, with their text, out of the saved copy. */
export function dropSubtitles(info: Info, gone: (track: Server) => boolean) {
  const dropped = info.uploaded.filter(gone);
  return dropped.length ? { info: { ...info, uploaded: info.uploaded.filter(track => !gone(track)) }, remove: dropped.map(track => uploadSubtitleIndex(track.id)) } : null;
}
/** Added subtitles the server no longer lists. Negative ids are files on this phone still waiting to be uploaded. */
export const unlisted = (server: Info) => {
  const listed = new Set(server.uploaded.map(track => track.id));
  return (track: Server) => track.id > 0 && !listed.has(track.id);
};
