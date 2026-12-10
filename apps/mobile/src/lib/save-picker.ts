import type { Info, Item, Track } from '../../../../packages/core/client/server.ts';
import type { OfflineChoice } from './offline.ts';
import { matchOfflineTrack } from '../../../../packages/core/client/offline-rules.js';
import { compareEpisodes, seasonKey, seasonKeys, seasonLabel } from '../../../../packages/core/client/watch-progress.js';
import { estimateSaveBytes } from '../../../../packages/core/client/quality.js';
import { formatBytes } from '../../../../packages/core/client/media-text.js';

export type SaveSeason = { key: number | string; label: string; episodes: Item[]; free: Item[] };

/** The save dialog's episode list: seasons in order, each with its episodes. `free` leaves out those already saved or saving, which cannot be picked again. */
export function saveSeasons(items: Item[], locked: (id: string) => boolean): SaveSeason[] {
  return seasonKeys(items).map(key => {
    const episodes = items.filter(item => seasonKey(item) === key).sort(compareEpisodes);
    return { key, label: seasonLabel(key), episodes, free: episodes.filter(item => !locked(item.id)) };
  });
}

/** `list` ticked or cleared in a copy of the selection; episodes in `list` that are not free are never added. */
export function setPicked(picked: ReadonlySet<string>, list: Item[], on: boolean): Set<string> {
  const next = new Set(picked);
  for (const item of list) on ? next.add(item.id) : next.delete(item.id);
  return next;
}

/** How a season's select-all reads: every free episode picked, some of them, or none. */
export function seasonState(season: SaveSeason, picked: ReadonlySet<string>): { have: number; of: number; mode: 'all' | 'some' | 'none' } {
  const have = season.free.filter(item => picked.has(item.id)).length, of = season.free.length;
  return { have, of, mode: of && have === of ? 'all' : have ? 'some' : 'none' };
}

/** What starts ticked: the wanted episodes that can still be saved. */
export const initialPicked = (wanted: Item[], locked: (id: string) => boolean) => new Set(wanted.filter(item => !locked(item.id)).map(item => item.id));

/** A resolution choice with what the picked titles would take together at it, e.g. "1080p · 2.4 GB"; the same estimate as the web dialog. `dropped`: audio tracks the save leaves out. */
export function tierLabel(tier: { id: string; label: string }, height: number | undefined, picked: Item[], dropped: Pick<Track, 'channels'>[], extraAudio: number): string {
  const bytes = picked.reduce((sum, item) => sum + estimateSaveBytes({ size: item.size, duration: item.duration ?? undefined }, tier.id, dropped, extraAudio), 0);
  const name = tier.id === 'original' ? ['Original', height ? `${height}p` : ''] : [tier.label];
  return [...name, bytes > 0 ? formatBytes(bytes) : ''].filter(Boolean).join(' · ');
}

/** The file the dialog takes its tracks and sizes from: the tallest picture among the picked files that have been read (the first on a tie), so a 4K pick keeps 1440p on offer. */
export function referenceId(picked: Item[], infos: ReadonlyMap<string, Pick<Info, 'video'>>): string | null {
  let best: string | null = null, height = -1;
  for (const item of picked) {
    const info = infos.get(item.id);
    if (info && (info.video?.height ?? 0) > height) { best = item.id; height = info.video?.height ?? 0; }
  }
  return best;
}

type Tracks = Pick<Info, 'audio' | 'embedded'>;
/** The viewer's audio, burned-subtitle and size picks carried over to a new reference file: tracks are matched by language and title, what has no match falls back to `start`, and a size the new picture no longer offers becomes Original. */
export function remapChoice(from: Tracks, to: Tracks, choice: OfflineChoice, start: { audio: number | null; burn: number | null }, tiers: string[]): OfflineChoice {
  const kept = [choice.audio, ...choice.extraAudio ?? []].flatMap(index => from.audio.find(track => track.index === index) ?? []);
  const found = [...new Set(kept.flatMap(track => matchOfflineTrack(to.audio, track)?.index ?? []))];
  const [lead = start.audio, ...extraAudio] = found;
  const burned = from.embedded.find(track => track.bitmap && track.index === choice.burn);
  return { audio: lead, extraAudio, burn: burned ? matchOfflineTrack(to.embedded.filter(track => track.bitmap), burned)?.index ?? null : null, quality: tiers.includes(choice.quality) ? choice.quality : 'original' };
}
