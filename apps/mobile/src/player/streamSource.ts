import { playbackPath, type Info, type Item, type Library, type TrackPreference } from '../../../../packages/core/client/server.ts';
import { choiceFor, initialTracks, subtitleTracks, trackKey } from '../../../../packages/core/client/library.ts';
import { streamQuality } from '../../../../packages/core/client/quality.js';

type StreamChoice = { audio: number | null; subtitle: number | null; delay: number; audioDelay: number; quality: string };

export function streamSource({ base, item, info, position, choice, session, platform, mkv, force = false, preload = false }: {
  base: string; item: Item; info: Info; position: number; choice: StreamChoice; session: string;
  platform: string; mkv: boolean; force?: boolean; preload?: boolean;
}) {
  const compatible = force || (platform === 'ios' && item.format === 'WEBM') ? { ...info, directPlay: false, mkvDirect: false } : info;
  const burn = info.embedded.find(track => track.index === choice.subtitle && track.bitmap)?.index ?? null;
  const quality = streamQuality(choice.quality, info, new URL(base).hostname);
  const source = playbackPath(item.id, compatible, { position, audio: choice.audio, burn, subtitleDelay: choice.delay, session, quality,
    audioDelay: choice.audioDelay, mkv: mkv && platform === 'android', preload });
  return { source, burn, quality, compatible };
}

export const initialTiming = (pref?: TrackPreference) => ({ delay: pref?.delay || 0, audioDelay: pref?.audioDelay || 0 });

export function nextStreamPath(base: string, item: Item, info: Info, data: Library, session: string, platform: string, settings: { mkv: boolean; quality: string }) {
  const pref = choiceFor(data.preferences, trackKey(item), item.id);
  const tracks = initialTracks({ audio: info.audio, subtitles: subtitleTracks(info) }, pref, data.preferences);
  const progress = data.progress[item.id], resume = progress?.completed ? 0 : progress?.position || 0;
  const position = info.duration > 0 ? Math.min(resume, Math.max(0, info.duration - .1)) : resume;
  const { source } = streamSource({ base, item, info, position, session, platform, mkv: settings.mkv, preload: true,
    choice: { ...tracks, ...initialTiming(pref), quality: settings.quality } });
  return source.path.includes('/transcode?') ? source.path : null;
}
