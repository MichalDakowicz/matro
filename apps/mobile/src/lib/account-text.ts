// Wording behind the account page's subtitle list and activity sections.
import { formatBytes } from '../../../../packages/core/client/media-text.js';
import { languageName } from './languages.ts';
type SubtitleKind = 'full' | 'forced' | 'sdh';

export type AddedSubtitle = { id: number; name: string; language: string; kind: SubtitleKind; found?: boolean; groupTitle: string; itemKind: string; season?: number; episode?: number; addedBy?: string };
export type Activity = { playing: { username: string; mode: string; encoder?: string; buffering?: boolean; title: string; groupTitle?: string; season?: number; episode?: number }[]; preparation: { active: number; capacity: number; bytes: number } };

const KIND: Record<string, string> = { full: 'Full', forced: 'Forced only', sdh: 'SDH / captions' };
const two = (n?: number) => String(n ?? 0).padStart(2, '0');

export const subtitleMeta = (s: AddedSubtitle, admin: boolean) =>
  [languageName(s.language), KIND[s.kind] ?? s.kind, s.itemKind === 'show' ? `${s.groupTitle} S${two(s.season)}E${two(s.episode)}` : s.groupTitle, admin && s.addedBy ? `by ${s.addedBy}` : ''].filter(Boolean).join(' · ');
export const activitySummary = ({ active, capacity, bytes }: Activity['preparation']) => `${active}/${capacity} preparing · ${formatBytes(bytes)} playback cache`;
export const streamName = (s: Activity['playing'][number]) => s.groupTitle && s.episode ? `${s.groupTitle} · S${s.season}E${s.episode} · ${s.title}` : s.title;
export const streamMeta = (s: Activity['playing'][number]) => [s.username, s.mode, s.encoder, s.buffering ? 'Buffering' : ''].filter(Boolean).join(' · ');
