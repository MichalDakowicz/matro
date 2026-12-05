// Pure helpers behind the subtitle upload and release discovery requests in admin.ts.
export const SUBTITLE_TYPES = /\.(srt|vtt|ass|ssa)$/i;
/** The name a subtitle file gets on the web form: no extension, separators as spaces, at most 60 characters. */
export const subtitleName = (filename: string) => filename.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' ').trim().slice(0, 60);
/** The names TMDB knows a title by, without the one already searched. */
export const alternateTitles = (metadata: { originalTitle?: string; title?: string; aliases?: string[] } | null | undefined, searched: string) =>
  [...new Set([metadata?.originalTitle, metadata?.title, ...(metadata?.aliases || [])].filter((title): title is string => !!title))].filter(title => title.toLowerCase() !== searched.toLowerCase());
export const SUBTITLE_LIMIT = 5 * 1024 * 1024; // server MAX_UPLOAD
/** Why a picked file cannot be uploaded, or null. The same check runs when uploading and when queueing offline. */
export const subtitleFileProblem = (name: string, size?: number | null) =>
  !SUBTITLE_TYPES.test(name) ? 'Choose an SRT, VTT, ASS or SSA file.' : (size ?? 0) > SUBTITLE_LIMIT ? 'Subtitle files must be smaller than 5 MB.' : null;
