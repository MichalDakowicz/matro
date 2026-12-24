// Client-side numeric ranges for subtitle tracks. The server identifies embedded,
// sidecar and uploaded subtitles separately (`e<n>`, `f<id>`, `u<id>`); clients
// combine them into one numeric `index` space for track pickers and offline saves.
//
// - Embedded container streams: 0 .. 10_000 (capped at 10_000 on desktop/SSH)
// - Sidecar files next to the video: 20_000 + id (24-bit sha1 prefix -> 20_000 .. 16_797_215)
// - Uploaded subtitles: 100_000_000 + id (global autoincrement -> 100_000_001 ..)
//
// Earlier builds placed uploads at 10_000 + id, which overlapped the sidecar range
// once upload IDs reached 10_000. LEGACY_UPLOAD_SUBTITLE_OFFSET is kept only so
// existing offline saves continue to read their uploaded captions.
export const LEGACY_UPLOAD_SUBTITLE_OFFSET = 10_000;
export const SIDECAR_SUBTITLE_OFFSET = 20_000;
export const UPLOAD_SUBTITLE_OFFSET = 100_000_000;

/** @param {number} id */
export const uploadSubtitleIndex = id => UPLOAD_SUBTITLE_OFFSET + id;

/** Added by search or upload to the server, or queued offline (a temporary negative index). */
export const isAddedSubtitle = track => track.index < 0 || track.index >= UPLOAD_SUBTITLE_OFFSET;

/** @param {number} id */
export const sidecarSubtitleIndex = id => SIDECAR_SUBTITLE_OFFSET + id;

/**
 * Maps a current uploaded subtitle index back to its legacy `10000 + id` index
 * so older offline saves can still locate their caption files.
 * @param {number} index
 */
export const legacyUploadSubtitleIndex = index =>
  index >= UPLOAD_SUBTITLE_OFFSET ? LEGACY_UPLOAD_SUBTITLE_OFFSET + (index - UPLOAD_SUBTITLE_OFFSET) : null;

/**
 * Converts a combined client subtitle index to the server route key (`e<n>`, `f<id>`, `u<id>`).
 * @param {number} index
 */
export function subtitleRouteKey(index) {
  if (index >= UPLOAD_SUBTITLE_OFFSET) return `u${index - UPLOAD_SUBTITLE_OFFSET}`;
  if (index >= SIDECAR_SUBTITLE_OFFSET) return `f${index - SIDECAR_SUBTITLE_OFFSET}`;
  return `e${index}`;
}

/**
 * Returns the canonical index for a track object, mapping older saved web uploaded
 * tracks (`index: 10000 + uploadId`) onto the non-overlapping upload range.
 * @param {{ index: number, uploaded?: boolean, uploadId?: number }} track
 * @returns {number}
 */
export function canonicalSubtitleIndex(track) {
  if (track.uploaded && Number.isInteger(track.uploadId)) return uploadSubtitleIndex(track.uploadId);
  if (track.uploaded && Number.isInteger(track.index) && track.index >= LEGACY_UPLOAD_SUBTITLE_OFFSET && track.index < SIDECAR_SUBTITLE_OFFSET) {
    return uploadSubtitleIndex(track.index - LEGACY_UPLOAD_SUBTITLE_OFFSET);
  }
  return track.index;
}

/**
 * Normalizes a saved web offline record whose uploaded subtitle tracks were stored
 * under the legacy `10000 + id` index so `savedServes` and caption lookups keep working.
 * @template {{ info?: { subtitles?: Array<{ index: number, uploaded?: boolean, uploadId?: number }> }, subtitles?: Record<string | number, string> }} T
 * @param {T | null | undefined} record
 * @returns {T | null | undefined}
 */
export function normalizeSavedWebSubtitles(record) {
  const list = record?.info?.subtitles;
  if (!Array.isArray(list)) return record;
  let changed = false;
  for (const track of list) {
    if (canonicalSubtitleIndex(track) !== track.index) { changed = true; break; }
  }
  if (!changed) return record;
  const oldSubtitles = record.subtitles;
  const nextSubtitles = oldSubtitles ? { ...oldSubtitles } : oldSubtitles;
  const nextList = list.map(track => {
    const index = canonicalSubtitleIndex(track);
    if (index === track.index) return track;
    if (nextSubtitles && nextSubtitles[index] === undefined && oldSubtitles && oldSubtitles[track.index] !== undefined) {
      const sharedWithNonUpload = list.some(other => !other.uploaded && other.index === track.index);
      if (!sharedWithNonUpload) nextSubtitles[index] = oldSubtitles[track.index];
    }
    return { ...track, index };
  });
  return { ...record, info: { ...record.info, subtitles: nextList }, subtitles: nextSubtitles };
}
