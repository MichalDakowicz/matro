// Rules and copy the Downloads page and the phone Downloads screen share.
import { runtimeText } from './media-text.js';

const episodes = count => `${count} ${count === 1 ? 'episode' : 'episodes'}`;

/** What the person reads after sending a release. `batch` is a season queued episode by episode. */
export function addMessage(result, label, { batch = false } = {}) {
  if (batch) return `${episodes(result.queued.length)} queued on ${label}.${result.duplicates.length ? ` ${result.duplicates.length} already in Downloads.` : ''}`;
  if (result.queued) return `Already queued on ${label}.`;
  if (result.duplicate) return `Already in qBittorrent on ${label}.`;
  return `Sent to qBittorrent on ${label}. Preparing media files before starting.`;
}
export const MAGNET_ADDED = 'Magnet added. Preparing selected media files.';

export const temporaryError = error => /Could not reach the service|qBittorrent (?:returned|login returned) HTTP (?:408|429|5\d\d)\b/.test(error?.message || '');
export const RECONNECTING = 'Connection interrupted. Reconnecting automatically…';
/** 10, 20, 40 then 60 seconds. */
export const reconnectDelay = failures => Math.min(60000, 10000 * 2 ** Math.min(failures - 1, 3));

/** TMDB detail text for a release sheet. `source` is the catalog row it was opened from. */
export function previewFacts(metadata, source = {}) {
  const { genres = [], rating, runtime, seasonCount, originalTitle, aliases = [], cast = [] } = metadata || {};
  const others = [...new Set([originalTitle, ...aliases])].filter(title => title && title !== metadata?.title);
  return {
    facts: [...genres, rating != null && `TMDB ${rating}/10`, runtimeText(runtime), seasonCount && `${seasonCount} ${seasonCount === 1 ? 'season' : 'seasons'}`].filter(Boolean).join(' · '),
    overview: metadata?.overview || source.overview || source.summary || 'No description available.',
    aliases: others.length ? `Also known as ${others.slice(0, 6).join(' · ')}` : '',
    cast: cast.length ? `Cast · ${cast.slice(0, 5).map(person => person.name).join(', ')}` : '',
    credit: metadata ? `Metadata${metadata.poster ? ' and artwork' : ''} from TMDB` : ''
  };
}

export const SEED_COPY = {
  title: 'Seed after downloading?',
  shares: 'Seeding shares the downloaded media with other people.',
  stops: 'Choose No to stop when the download finishes. BitTorrent may still upload while downloading.',
  remember: 'Remember my choice',
  yes: 'Yes, keep seeding',
  no: 'No, stop when complete',
  cancel: 'Cancel'
};
export const SEED_OPTIONS = [['ask', 'Ask each time'], ['yes', 'Keep seeding'], ['no', 'Stop when done']];
/** The saved setting is true, false or unset (ask). */
export const seedValue = saved => saved === true ? 'yes' : saved === false ? 'no' : 'ask';
