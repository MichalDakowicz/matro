// Subtitles added on this phone to a saved title. A local track has a negative id, so its caption index
// (100_000_000 + id) never meets a server upload; once the server has the file it takes the server's id.
import type { Info } from '../../../../packages/core/client/server';
import { uploadSubtitleIndex } from '../../../../packages/core/client/subtitle-index.js';

export type UploadedTrack = Info['uploaded'][number];

export const localSubtitleId = (info: Pick<Info, 'uploaded'>, random: () => number = Math.random) => {
  let id: number;
  do id = -(1 + Math.floor(random() * 1_000_000)); while (info.uploaded.some(track => track.id === id));
  return id;
};
export const captionIndex = (id: number) => uploadSubtitleIndex(id);
export const attachSubtitle = (info: Info, track: UploadedTrack): Info => ({ ...info, uploaded: [...info.uploaded.filter(other => other.id !== track.id), track] });
export const detachSubtitle = (info: Info, id: number): Info => ({ ...info, uploaded: info.uploaded.filter(track => track.id !== id) });
/** The server's track replaces the local one, so the subtitles are listed once. */
export const reconcileSubtitle = (info: Info, localId: number, server: UploadedTrack): Info => attachSubtitle(detachSubtitle(info, localId), server);
