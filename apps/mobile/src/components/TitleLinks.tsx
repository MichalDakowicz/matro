import { useEffect } from 'react';
import { Linking, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Metadata, MnemoStatus, Rating, TitleKey } from '../lib/server';
import { imdbUrl, mnemoTitleUrls, ratedSeasons, safeWebUrl, seasonList, titleKeyFor, tmdbUrl } from '../lib/mnemo';
import { useRatings } from '../lib/useRatings';
import { colors, fonts, radius, themed } from '../theme';
import { FocusPressable as Pressable } from './TvFocus';
import { Glass } from './Glass';
import { MnemoRating, TmdbScore } from './MnemoRating';

export type RateProps = { accountId: number; status?: MnemoStatus; ratings?: Record<string, Rating>; onRating: (key: TitleKey, rating: Rating | null) => void; onStatus: (status: MnemoStatus) => void; notify: (text: string) => void };
const noop = () => {};

/** IMDb, TMDB and Mnemo (linked accounts only) as small glass pills on the cover, in line with the back arrow. Absent for a title with no TMDB id. */
export function TitleLinks({ meta, show, rate, notify, style }: { meta: Metadata; show: boolean; rate?: RateProps; notify: (text: string) => void; style?: StyleProp<ViewStyle> }) {
  const key = titleKeyFor(meta, show), linked = !!rate?.status?.linked && !!key;
  if (!key) return null;
  const imdb = imdbUrl(meta.imdbId), tmdb = tmdbUrl(key);
  const open = (url: string | null) => { const safe = safeWebUrl(url); if (safe) void Promise.resolve().then(() => Linking.openURL(safe)).catch(() => notify('Couldn’t open that link.')); else notify('Couldn’t open that link.'); };
  const mnemo = () => {
    if (!rate?.status) return;
    const urls = mnemoTitleUrls(rate.status.webUrl, key);
    // The app when it is installed (the link has no handler otherwise), the web page when not and the server gave a usable address.
    const web = () => urls.web ? Linking.openURL(urls.web) : Promise.reject(new Error('No Mnemo address.'));
    void Promise.resolve().then(() => urls.app ? Linking.openURL(urls.app) : web()).catch(web).catch(() => notify('Couldn’t open Mnemo.'));
  };
  // The 44dp touch target is the outer Pressable, so the glass behind the label can clip freely.
  const link = (label: string, accessibilityLabel: string, onPress: () => void) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} style={s.hit}><Glass style={s.glass} pointerEvents="none"><Text style={s.label}>{label}</Text></Glass></Pressable>;
  return <View style={[s.links, style]}>
    {imdb ? link('IMDb', 'Open on IMDb', () => open(imdb)) : null}
    {link('TMDB', 'Open on TMDB', () => open(tmdb))}
    {linked && link('Mnemo', 'Open in Mnemo', mnemo)}
  </View>;
}

/** One ratings line: TMDB's score and "Your rating" (Mnemo), which opens in place to every scale. Ratings work without a link. */
export function TitleRating({ base, meta, show, seasons, initialSeason, rate, notify }: { base: string; meta: Metadata; show: boolean; seasons: number[]; initialSeason?: number; rate?: RateProps; notify: (text: string) => void }) {
  const key = titleKeyFor(meta, show), linked = !!rate?.status?.linked && !!key;
  const ratings = useRatings({ base, accountId: rate?.accountId ?? 0, initial: rate?.ratings, linked, onChange: rate?.onRating ?? noop, onStatus: rate?.onStatus ?? noop, notify: rate?.notify ?? notify });
  // The season list as Mnemo has it: TMDB's count, owned seasons and any season with a synced rating.
  const rated = key && show ? ratedSeasons(key, rate?.ratings) : [], all = show ? seasonList((meta as { seasonCount?: unknown }).seasonCount, seasons, rated) : seasons;
  const { refresh } = ratings, first = initialSeason ?? all[0];
  useEffect(() => {
    if (!key || !linked) return;
    void refresh(key);
    if (show && first !== undefined) void refresh(`${key}:s${first}` as TitleKey);
  }, [key, linked, show, first, refresh]);
  const tmdb = meta.rating ? { score: meta.rating, votes: meta.votes } : undefined;
  if (!key) return tmdb ? <View style={{ marginTop: 22 }}><TmdbScore {...tmdb} /></View> : null;
  return rate ? <MnemoRating k={key} show={show} seasons={all} rated={rated} initialSeason={initialSeason} r={ratings} notify={rate.notify} tmdb={tmdb} /> : tmdb ? <View style={{ marginTop: 22 }}><TmdbScore {...tmdb} /></View> : null;
}
const s = themed(() => StyleSheet.create({
  links: { position: 'absolute', left: 66, right: 14, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: 4, zIndex: 20 },
  hit: { minHeight: 44, justifyContent: 'center' },
  glass: { height: 36, paddingHorizontal: 14, justifyContent: 'center', borderRadius: radius.pill, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.hairlineStrong },
  label: { color: colors.text, fontFamily: fonts.medium, fontSize: 13 },
}));
